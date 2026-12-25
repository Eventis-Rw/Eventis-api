import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { z } from "zod";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import {
  generateOtpCode,
  hashOtp,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
  otpMatches,
} from "../../identity/domain/otp.js";

const PASSCODE_RESET_PURPOSE = "passcode_reset";

function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  if (!name || !domain) return email;
  const visible = name.slice(0, 2);
  return `${visible}${"•".repeat(Math.max(2, name.length - 2))}@${domain}`;
}

function resolveSender(env: Env): { fromEmail?: string; fromName?: string } {
  const configured = env.AUTH_EMAIL_FROM ?? env.BREVO_SENDER_EMAIL;
  if (!configured) return {};
  const match = configured.match(/^\s*([^<>]*)<([^<>]+)>\s*$/);
  const fromEmail = (match?.[2] ?? configured).trim();
  const fromName = match?.[1]?.trim() || env.BREVO_SENDER_NAME || "Eventis";
  if (!z.email().safeParse(fromEmail).success) return {};
  return { fromEmail, fromName };
}

function buildResetEmail(code: string) {
  const subject = `${code} is your FindLove passcode reset code`;
  const text = [
    "Eventis FindLove — Passcode Reset",
    "",
    `Your 6-digit verification code is: ${code}`,
    "",
    "This code expires in 5 minutes. If you didn't request a FindLove passcode reset, you can safely ignore this email.",
  ].join("\n");
  const html = `
    <div style="font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; background:#07070B; color:#FFFFFF; padding:32px 20px;">
      <div style="max-width:460px; margin:0 auto; background:#12131B; border:1px solid rgba(255,255,255,0.1); border-radius:20px; padding:28px;">
        <p style="margin:0 0 8px; font-size:12px; font-weight:700; letter-spacing:1.2px; text-transform:uppercase; color:#FF1F6B;">Eventis FindLove</p>
        <h1 style="margin:0 0 12px; font-size:20px; font-weight:700; color:#FFFFFF;">Reset your passcode</h1>
        <p style="margin:0 0 22px; font-size:14px; line-height:1.6; color:rgba(255,255,255,0.72);">
          Enter this 6-digit verification code in Eventis to reset your FindLove privacy passcode.
        </p>
        <div style="background:rgba(255,31,107,0.12); border:1px solid rgba(255,31,107,0.35); border-radius:14px; padding:16px; text-align:center; letter-spacing:8px; font-size:28px; font-weight:800; color:#FFFFFF;">
          ${code}
        </div>
        <p style="margin:18px 0 0; font-size:12px; line-height:1.5; color:rgba(255,255,255,0.48);">
          This code expires in 5 minutes. If you did not request this reset, ignore this message — your passcode remains unchanged.
        </p>
      </div>
    </div>
  `.trim();
  return { subject, html, text };
}

@Injectable()
export class FindLovePasscodeResetService {
  private readonly logger = new Logger(FindLovePasscodeResetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emails: EmailService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private pepper(): string {
    return `${this.env.JWT_REFRESH_SECRET}:findlove_passcode_reset`;
  }

  async requestReset(userId: string): Promise<{
    destination: string;
    resendAfterSeconds: number;
    expiresInSeconds: number;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, status: true, deletedAt: true },
    });
    if (!user || user.status !== "ACTIVE" || user.deletedAt) {
      throw AppError.forbidden("This account is not active.");
    }
    const email = user.email?.trim().toLowerCase();
    if (!email || !z.email().safeParse(email).success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        "Add a valid email address to your Eventis profile first so we can send your reset code.",
        400,
      );
    }

    const now = this.clock.now();
    const code = generateOtpCode();
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    const record = await this.prisma.$transaction(async (tx) => {
      const recent = await tx.emailSignInCode.findFirst({
        where: {
          email,
          purpose: PASSCODE_RESET_PURPOSE,
          consumedAt: null,
        },
        orderBy: { createdAt: "desc" },
      });
      if (recent) {
        const elapsed = now.getTime() - recent.createdAt.getTime();
        if (elapsed < OTP_RESEND_COOLDOWN_MS) {
          throw AppError.rateLimited(
            Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000),
          );
        }
      }

      const dailyCount = await tx.emailSignInCode.count({
        where: {
          email,
          purpose: PASSCODE_RESET_PURPOSE,
          createdAt: { gte: new Date(now.getTime() - 86_400_000) },
        },
      });
      if (dailyCount >= 10) {
        throw AppError.rateLimited(3600);
      }

      await tx.emailSignInCode.updateMany({
        where: {
          email,
          purpose: PASSCODE_RESET_PURPOSE,
          consumedAt: null,
        },
        data: { consumedAt: now },
      });

      return tx.emailSignInCode.create({
        data: {
          email,
          purpose: PASSCODE_RESET_PURPOSE,
          codeHash: hashOtp(code, this.pepper()),
          expiresAt,
        },
      });
    });

    try {
      const sender = resolveSender(this.env);
      const { subject, html, text } = buildResetEmail(code);
      await this.emails.sendWithRetry(
        {
          to: email,
          subject,
          html,
          text,
          ...(sender.fromEmail ? { fromEmail: sender.fromEmail } : {}),
          ...(sender.fromName ? { fromName: sender.fromName } : {}),
        },
        { attempts: 3, delayMs: 400 },
      );
    } catch (error) {
      this.logger.error(
        { err: error },
        "FindLove passcode reset email delivery failed",
      );
      await this.prisma.emailSignInCode.update({
        where: { id: record.id },
        data: { consumedAt: now },
      });
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "We couldn't send the reset email right now. Please try again.",
        502,
      );
    }

    return {
      destination: maskEmail(email),
      resendAfterSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
      expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
    };
  }

  async verifyReset(
    userId: string,
    rawCode: string,
  ): Promise<{ verified: true }> {
    const code = rawCode.trim();
    if (!/^\d{6}$/.test(code)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        "Enter the 6-digit verification code from your email.",
        400,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, status: true, deletedAt: true },
    });
    if (!user || user.status !== "ACTIVE" || user.deletedAt) {
      throw AppError.forbidden("This account is not active.");
    }
    const email = user.email?.trim().toLowerCase();
    if (!email) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        "No email address is linked to this account.",
        400,
      );
    }

    const now = this.clock.now();
    const record = await this.prisma.emailSignInCode.findFirst({
      where: {
        email,
        purpose: PASSCODE_RESET_PURPOSE,
        consumedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });

    if (!record || now.getTime() >= record.expiresAt.getTime()) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        "That code has expired. Request a new reset code.",
        400,
      );
    }

    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      await this.prisma.emailSignInCode.update({
        where: { id: record.id },
        data: { consumedAt: now },
      });
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        "Too many incorrect attempts. Request a new reset code.",
        400,
      );
    }

    const matched = otpMatches(code, record.codeHash, this.pepper());
    if (!matched) {
      const nextAttempts = record.attempts + 1;
      await this.prisma.emailSignInCode.update({
        where: { id: record.id },
        data: {
          attempts: nextAttempts,
          ...(nextAttempts >= OTP_MAX_ATTEMPTS ? { consumedAt: now } : {}),
        },
      });
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        "That code isn't right. Check your email and try again.",
        400,
      );
    }

    await this.prisma.emailSignInCode.update({
      where: { id: record.id },
      data: { consumedAt: now },
    });

    return { verified: true };
  }
}
