import { createHash, randomUUID } from "node:crypto";

import { ERROR_CODES } from "@eventis/contracts";
import { HttpException, Inject, Injectable, Logger } from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import { generateOtpCode, otpMatches } from "../domain/otp.js";
import { buildOtpEmail } from "../emails/otp-email.js";
import { UserRepository } from "../infrastructure/identity.repository.js";
import { TokenService } from "../infrastructure/token.service.js";
import {
  toAuthRoles,
  toAuthSession,
  toAuthTokens,
} from "../mappers/auth.mapper.js";

const emailAlreadyExists = () =>
  new HttpException(
    {
      error: "EMAIL_ALREADY_EXISTS",
      code: "EMAIL_ALREADY_EXISTS",
      message:
        "An account with this email already exists. Please sign in instead.",
    },
    409,
  );

const googleKeys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
);
const appleKeys = createRemoteJWKSet(
  new URL("https://appleid.apple.com/auth/keys"),
);

@Injectable()
export class AlternativeAuthService {
  private readonly logger = new Logger(AlternativeAuthService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
    private readonly emails: EmailService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async sendEmailCode(input: {
    email: string;
    purpose: "login" | "register";
    username?: string | undefined;
  }) {
    const configuredSender = this.env.AUTH_EMAIL_FROM ?? this.env.BREVO_SENDER_EMAIL;
    if (!this.env.BREVO_API_KEY || !configuredSender) {
      throw AppError.forbidden("Email sign-in is not configured yet.");
    }
    const senderMatch = configuredSender.match(
      /^\s*([^<>]*)<([^<>]+)>\s*$/,
    );
    const senderEmail = (senderMatch?.[2] ?? configuredSender).trim();
    const senderName = senderMatch?.[1]?.trim() || "Eventis";
    if (!z.email().safeParse(senderEmail).success) {
      throw AppError.forbidden(
        "Email sign-in sender is not configured correctly.",
      );
    }
    if (input.purpose === "register" && !input.username) {
      throw AppError.validation({ username: ["Enter your username"] });
    }
    const email = input.email.trim().toLowerCase();
    const now = this.clock.now();
    const code = generateOtpCode();
    const expiresAt = new Date(now.getTime() + 5 * 60_000);
    // Lock the email across API instances, so parallel sends cannot bypass limits.
    const challenge = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))::text`;
      const user = await tx.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
      });
      if (input.purpose === "login" && !user) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "No account found with this email. Please sign up first.", 404);
      }
      if (input.purpose === "register" && user) throw emailAlreadyExists();
      const recent = await tx.emailSignInCode.findFirst({
        // Failed sends are consumed below and should be retryable immediately.
        where: { email, consumedAt: null },
        orderBy: { createdAt: "desc" },
      });
      if (recent && now.getTime() - recent.createdAt.getTime() < 60_000)
        throw AppError.rateLimited(60);
      const count = await tx.emailSignInCode.count({
        where: {
          email,
          createdAt: { gte: new Date(now.getTime() - 86_400_000) },
        },
      });
      if (count >= 10) throw AppError.rateLimited(3600);
      // Never turn an unverified email entered in a phone profile into a login identity.
      const eligible =
        input.purpose === "register"
          ? !user
          : Boolean(
              user?.emailVerifiedAt &&
              // A pending-deletion account may still recover by signing back in.
              (user.status === "ACTIVE" || user.status === "PENDING_DELETION") &&
              user.role !== "ADMIN",
            );
      await tx.emailSignInCode.updateMany({
        where: { email, consumedAt: null },
        data: { consumedAt: now },
      });
      return tx.emailSignInCode.create({
        data: {
          email,
          purpose: eligible ? input.purpose : "unavailable",
          username: input.username ?? null,
          codeHash: this.tokens.hashOtpCode(code),
          expiresAt,
        },
      });
    });
    // Only an eligible email login or registration sends a code.
    if (challenge.purpose !== "unavailable") {
      try {
        const { subject, htmlContent, textContent } = buildOtpEmail(code, input.purpose);
        await this.emails.sendWithRetry(
          {
            to: email,
            subject,
            html: htmlContent,
            text: textContent,
            fromEmail: senderEmail,
            fromName: senderName,
          },
          // 3 short attempts (5s each, see BrevoEmailProvider) fit the same
          // total budget as 2 long ones did, but give a flaky connection
          // more chances to catch a working moment.
          { attempts: 3, delayMs: 400 },
        );
      } catch (error) {
        this.logger.error({ err: error }, "Email sign-in code delivery failed");
        await this.prisma.emailSignInCode.update({
          where: { id: challenge.id },
          data: { consumedAt: now },
        });
        const providerStatus =
          error instanceof AppError
            ? (error.options.internal?.status as number | undefined)
            : undefined;
        if (providerStatus === 403) {
          throw new AppError(
            ERROR_CODES.INTERNAL_ERROR,
            "Email delivery was denied by the provider. Check the Brevo API key’s transactional email permission and the verified sender configuration.",
            502,
          );
        }
        if (providerStatus === 401) {
          throw new AppError(
            ERROR_CODES.INTERNAL_ERROR,
            "Email delivery was rejected by the provider. The server's IP address may need to be added to Brevo's authorised IPs (Security settings).",
            502,
          );
        }
        throw new AppError(
          ERROR_CODES.INTERNAL_ERROR,
          "Unable to send your email code. Please try again later.",
          502,
        );
      }
    }
    return {
      challengeId: challenge.id,
      retryAfterSeconds: 60,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async verifyEmailCode(input: {
    email: string;
    challengeId: string;
    code: string;
  }) {
    const email = input.email.trim().toLowerCase();
    const now = this.clock.now();
    // Invalid attempts must commit, so return an outcome from the transaction before throwing.
    let userId: string | null;
    try {
      userId = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${email}))::text`;
        const challenge = await tx.emailSignInCode.findUnique({
          where: { id: input.challengeId },
        });
        if (
          !challenge ||
          challenge.email !== email ||
          challenge.consumedAt ||
          challenge.expiresAt <= now ||
          challenge.attempts >= 5 ||
          challenge.purpose === "unavailable"
        )
          return null;
        await tx.emailSignInCode.update({
          where: { id: challenge.id },
          data: { attempts: { increment: 1 } },
        });
        if (
          !otpMatches(
            input.code,
            challenge.codeHash,
            this.tokens.otpPepperValue(),
          )
        )
          return null;
        const existing = await tx.user.findFirst({
          where: { email: { equals: email, mode: "insensitive" } },
        });
        if (challenge.purpose === "register" && existing)
          throw emailAlreadyExists();
        if (
          challenge.purpose === "login" &&
          (!existing?.emailVerifiedAt ||
            (existing.status !== "ACTIVE" &&
              existing.status !== "PENDING_DELETION") ||
            existing.role === "ADMIN")
        )
          return null;
        const user =
          existing ??
          (await tx.user.create({
            data: {
              email,
              emailVerifiedAt: now,
              displayName: challenge.username,
              firstName: challenge.username,
              accountType: "CUSTOMER",
            },
          }));
        await tx.emailSignInCode.update({
          where: { id: challenge.id },
          data: { consumedAt: now },
        });
        return user.id;
      });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P2002"
      )
        throw emailAlreadyExists();
      throw error;
    }
    if (!userId)
      throw AppError.unauthenticated(
        "Invalid or expired code. Request a new code and try again.",
      );
    return this.session(userId);
  }

  async social(input: {
    provider: "google" | "apple";
    idToken: string;
    nonce?: string | undefined;
    username?: string | undefined;
  }) {
    const audiences = (
      input.provider === "google"
        ? this.env.GOOGLE_AUTH_CLIENT_IDS
        : this.env.APPLE_AUTH_CLIENT_IDS
    )
      ?.split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (!audiences?.length)
      throw AppError.forbidden(
        `${input.provider === "google" ? "Google" : "Apple"} sign-in is not configured yet.`,
      );
    let identity: { subject: string; email: string | null; name: string };
    try {
      const { payload } = await jwtVerify(
        input.idToken,
        input.provider === "google" ? googleKeys : appleKeys,
        {
          issuer:
            input.provider === "google"
              ? ["https://accounts.google.com", "accounts.google.com"]
              : "https://appleid.apple.com",
          audience: audiences,
          algorithms: ["RS256"],
          maxTokenAge: input.provider === "google" ? "1 hour" : "10 minutes",
        },
      );
      if (!payload.sub) throw new Error("Missing identity");
      if (
        input.provider === "apple" &&
        (!input.nonce ||
          payload.nonce !==
            createHash("sha256").update(input.nonce).digest("hex"))
      )
        throw new Error("Invalid nonce");
      const verified =
        payload.email_verified === true || payload.email_verified === "true";
      identity = {
        subject: payload.sub,
        email:
          verified && typeof payload.email === "string"
            ? payload.email.toLowerCase()
            : null,
        name:
          typeof payload.name === "string"
            ? payload.name.slice(0, 60)
            : (input.username ?? "Eventis Explorer"),
      };
    } catch {
      throw AppError.unauthenticated(
        "Unable to verify your sign-in. Please try again.",
      );
    }
    // Provider subject is the identity. Never silently link accounts by matching email.
    const userId = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`${input.provider}:${identity.subject}`}))::text`;
      const existing = await tx.externalIdentity.findUnique({
        where: {
          provider_subject: {
            provider: input.provider,
            subject: identity.subject,
          },
        },
      });
      if (existing) return existing.userId;
      if (
        identity.email &&
        (await tx.user.findUnique({ where: { email: identity.email } }))
      ) {
        throw AppError.forbidden(
          "An account already uses this email. Sign in using your existing method.",
        );
      }
      const user = await tx.user.create({
        data: {
          email: identity.email,
          emailVerifiedAt: identity.email ? this.clock.now() : null,
          displayName: identity.name,
          firstName: identity.name,
          externalIdentities: {
            create: { provider: input.provider, subject: identity.subject },
          },
        },
      });
      return user.id;
    });
    return this.session(userId);
  }

  private async session(userId: string) {
    let user = await this.users.findById(userId);
    if (!user || user.deletedAt || user.role === "ADMIN")
      throw AppError.unauthenticated();
    if (user.status !== "ACTIVE") {
      const recovered =
        user.status === "PENDING_DELETION" &&
        (await this.users.reactivateIfRecoverable(user.id, this.clock.now()));
      if (!recovered) throw AppError.unauthenticated();
      user = {
        ...user,
        status: "ACTIVE",
        deletionRequestedAt: null,
        scheduledPurgeAt: null,
      };
    }
    const refresh = this.tokens.issueRefreshToken();
    const roles = toAuthRoles(user);
    const access = await this.tokens.issueAccessToken({
      sub: user.id,
      role: roles[0] ?? "customer",
      roles,
    });
    await this.users.createLoginSession({
      userId,
      refresh: {
        tokenHash: refresh.tokenHash,
        expiresAt: refresh.expiresAt,
        familyId: randomUUID(),
      },
    });
    return toAuthSession({
      user,
      tokens: toAuthTokens({
        accessToken: access.token,
        accessTokenExpiresAt: access.expiresAt,
        refreshToken: refresh.token,
        refreshTokenExpiresAt: refresh.expiresAt,
      }),
    });
  }
}
