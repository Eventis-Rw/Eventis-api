import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type {
  DeletionChannel,
  NotificationCategory,
  PhoneVerificationPurpose,
  PushPlatform,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import {
  normalizeRwandaPhone,
  PhoneNormalizationError,
  SMS_PROVIDER,
  TokenService,
  type SmsProvider,
} from "../../identity/index.js";
import {
  buildAccountDeletionCodeEmail,
  buildAccountDeletionScheduledEmail,
} from "../emails/deletion-email.js";
import { SettingsRepository } from "../infrastructure/settings.repository.js";
import {
  toNotificationPreferenceResponse,
  toNotificationResponse,
  toPreferenceResponse,
} from "../mappers/settings.mapper.js";

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
export const ACCOUNT_DELETION_RECOVERY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface PreferenceInput {
  preferredLocation?: string | null | undefined;
  latitude?: number | null | undefined;
  longitude?: number | null | undefined;
  language?: string | null | undefined;
  categoryIds?: string[] | undefined;
}

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    private readonly repository: SettingsRepository,
    private readonly tokens: TokenService,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    private readonly emails: EmailService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async getPreferences(userId: string) {
    const { preference, categoryIds } =
      await this.repository.getPreference(userId);
    return toPreferenceResponse(preference, categoryIds);
  }

  async updatePreferences(userId: string, input: PreferenceInput) {
    const preference = await this.repository.upsertPreference(userId, {
      preferredLocation: input.preferredLocation,
      latitude: input.latitude,
      longitude: input.longitude,
      language: input.language,
    });
    if (input.categoryIds !== undefined) {
      await this.repository.replacePreferenceCategories(
        userId,
        input.categoryIds,
      );
    }
    const current = await this.repository.getPreference(userId);
    return toPreferenceResponse(
      preference,
      current.categoryIds,
    );
  }

  async getNotificationPreferences(userId: string) {
    return toNotificationPreferenceResponse(
      await this.repository.getNotificationPreference(userId),
    );
  }

  async updateNotificationPreferences(
    userId: string,
    input: {
      eventRecommendations?: boolean | undefined;
      categoryUpdates?: boolean | undefined;
      eventUpdates?: boolean | undefined;
      savedOrganiserUpdates?: boolean | undefined;
      promotional?: boolean | undefined;
    },
  ) {
    const row = await this.repository.upsertNotificationPreference(
      userId,
      input,
    );
    return toNotificationPreferenceResponse(row);
  }

  async listNotifications(
    userId: string,
    input: {
      page: number;
      limit: number;
      unreadOnly: boolean;
      category?: NotificationCategory | undefined;
    },
  ) {
    const { items, total, unreadCount } = await this.repository.listNotifications({
      userId,
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      unreadOnly: input.unreadOnly,
      category: input.category,
    });
    return {
      items: items.map(toNotificationResponse),
      unreadCount,
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async markNotificationRead(userId: string, id: string) {
    const row = await this.repository.markNotificationRead(
      userId,
      id,
      this.clock.now(),
    );
    if (!row) throw AppError.notFound("That notification");
    return toNotificationResponse(row);
  }

  async markAllNotificationsRead(userId: string) {
    const count = await this.repository.markAllNotificationsRead(
      userId,
      this.clock.now(),
    );
    return { updated: count };
  }

  async registerPushToken(
    userId: string,
    input: { token: string; platform: PushPlatform },
  ) {
    const row = await this.repository.registerPushToken({
      userId,
      token: input.token.trim(),
      platform: input.platform,
      now: this.clock.now(),
    });
    return {
      id: row.id,
      token: row.token,
      platform: row.platform,
      lastSeenAt: row.lastSeenAt.toISOString(),
    };
  }

  async removePushToken(userId: string, token: string) {
    await this.repository.removePushToken(userId, token.trim());
    return { removed: true };
  }

  /** Used by other modules (e.g. chat calls) to push-notify a set of users. */
  async getPushTokensForUsers(
    userIds: string[],
  ): Promise<Array<{ userId: string; token: string }>> {
    return this.repository.findPushTokensForUsers(userIds);
  }

  async requestPhoneVerification(
    userId: string,
    input: { phone: string; purpose: PhoneVerificationPurpose },
  ) {
    const user = await this.repository.getUser(userId);
    if (!user || user.deletedAt) throw AppError.notFound("That account");
    const phone = normalizePhone(input.phone);
    const now = this.clock.now();
    const latest = await this.repository.findLatestPhoneVerification(
      userId,
      input.purpose,
    );
    if (latest) {
      const retryAfter = Math.ceil(
        (latest.createdAt.getTime() + RESEND_COOLDOWN_MS - now.getTime()) /
          1000,
      );
      if (retryAfter > 0) {
        throw new AppError(
          ERROR_CODES.OTP_SEND_THROTTLED,
          "Please wait before requesting another code",
          429,
          { retryAfterSeconds: retryAfter },
        );
      }
    }
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const row = await this.repository.createPhoneVerification({
      userId,
      phone,
      codeHash: this.tokens.hashOtpCode(code),
      purpose: input.purpose,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    });
    try {
      await this.sms.send({
        to: phone,
        message: `Your Eventis verification code is ${code}. It expires in 10 minutes.`,
        otpCode: code,
      });
    } catch (error) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "Unable to send verification code",
        502,
        { cause: error },
      );
    }
    return {
      id: row.id,
      phone: maskPhone(phone),
      expiresAt: row.expiresAt.toISOString(),
      retryAfterSeconds: Math.ceil(RESEND_COOLDOWN_MS / 1000),
    };
  }

  async confirmPhoneVerification(
    userId: string,
    id: string,
    code: string,
  ) {
    const row = await this.repository.findPhoneVerification(userId, id);
    if (!row) throw AppError.notFound("That verification request");
    if (row.verifiedAt) return { verified: true };
    const now = this.clock.now();
    if (now.getTime() >= row.expiresAt.getTime()) {
      throw new AppError(
        ERROR_CODES.OTP_EXPIRED,
        "This verification code has expired",
        422,
      );
    }
    if (row.attempts >= MAX_ATTEMPTS) {
      throw new AppError(
        ERROR_CODES.OTP_TOO_MANY_ATTEMPTS,
        "Too many incorrect attempts. Request a new code.",
        422,
      );
    }
    if (!hashMatches(code, row.codeHash, this.tokens.otpPepperValue())) {
      await this.repository.incrementPhoneVerificationAttempts(row.id);
      throw new AppError(
        ERROR_CODES.OTP_INVALID,
        "That verification code is not correct",
        422,
      );
    }
    await this.repository.verifyPhone(userId, row.id, now);
    return { verified: true, phone: maskPhone(row.phone) };
  }

  async requestAccountDeletion(
    userId: string,
    channel: DeletionChannel,
  ) {
    const user = await this.repository.getUser(userId);
    if (!user || user.deletedAt) throw AppError.notFound("That account");
    if (user.status === "PENDING_DELETION") {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Account deletion is already scheduled",
      );
    }
    if (channel === "SMS" && !user.phone) {
      throw AppError.validation({ channel: ["Verify a phone number first, or use email verification"] });
    }
    if (channel === "EMAIL" && !user.email) {
      throw AppError.validation({
        channel: ["Add an email address before using email verification"],
      });
    }
    const now = this.clock.now();
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const row = await this.repository.createDeletionChallenge({
      userId,
      channel,
      codeHash: this.tokens.hashOtpCode(code),
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    });
    if (channel === "SMS") {
      try {
        await this.sms.send({
          to: user.phone!,
          message: `Your Eventis account deletion code is ${code}. It expires in 10 minutes.`,
          otpCode: code,
        });
      } catch (error) {
        throw new AppError(
          ERROR_CODES.INTERNAL_ERROR,
          "Unable to send verification code",
          502,
          { cause: error },
        );
      }
    } else {
      try {
        const email = buildAccountDeletionCodeEmail(code);
        await this.emails.sendWithRetry(
          { to: user.email!, subject: email.subject, html: email.htmlContent, text: email.textContent },
          { attempts: 2, delayMs: 300 },
        );
      } catch (error) {
        throw new AppError(
          ERROR_CODES.INTERNAL_ERROR,
          "Unable to send verification code",
          502,
          { cause: error },
        );
      }
    }
    return {
      id: row.id,
      channel,
      expiresAt: row.expiresAt.toISOString(),
      message:
        channel === "SMS"
          ? `A deletion code was sent to ${maskPhone(user.phone!)}`
          : `A deletion code was sent to ${maskEmail(user.email!)}`,
    };
  }

  async confirmAccountDeletion(
    userId: string,
    id: string,
    code: string,
  ) {
    const row = await this.repository.findDeletionChallenge(userId, id);
    if (!row) throw AppError.notFound("That deletion request");
    const now = this.clock.now();
    if (row.verifiedAt) return { deleted: true };
    if (now.getTime() >= row.expiresAt.getTime()) {
      throw new AppError(
        ERROR_CODES.OTP_EXPIRED,
        "This deletion code has expired",
        422,
      );
    }
    if (row.attempts >= MAX_ATTEMPTS) {
      throw new AppError(
        ERROR_CODES.OTP_TOO_MANY_ATTEMPTS,
        "Too many incorrect attempts. Request a new code.",
        422,
      );
    }
    if (!hashMatches(code, row.codeHash, this.tokens.otpPepperValue())) {
      await this.repository.incrementDeletionAttempts(row.id);
      throw new AppError(
        ERROR_CODES.OTP_INVALID,
        "That deletion code is not correct",
        422,
      );
    }
    const scheduledPurgeAt = new Date(
      now.getTime() + ACCOUNT_DELETION_RECOVERY_WINDOW_MS,
    );
    await this.repository.scheduleAccountDeletion(
      userId,
      row.id,
      now,
      scheduledPurgeAt,
    );
    void this.sendDeletionScheduledEmail(userId, scheduledPurgeAt);
    return { deleted: true, scheduledPurgeAt: scheduledPurgeAt.toISOString() };
  }

  async adminReactivateAccount(userId: string, adminId: string) {
    const reactivated = await this.repository.adminReactivateAccount(
      userId,
      adminId,
      this.clock.now(),
    );
    if (!reactivated) {
      throw AppError.notFound("An account pending deletion with this id");
    }
    return { reactivated: true };
  }

  async getAccountDeletionStatus(userId: string) {
    const user = await this.repository.getUser(userId);
    if (!user) return { status: "deleted" as const };
    if (user.status === "PENDING_DELETION") {
      return {
        status: "pending_deletion" as const,
        deletionRequestedAt: user.deletionRequestedAt?.toISOString() ?? null,
        scheduledPurgeAt: user.scheduledPurgeAt?.toISOString() ?? null,
      };
    }
    return { status: user.deletedAt ? ("deleted" as const) : ("active" as const) };
  }

  /**
   * Best-effort and never blocks the confirm response: the deletion already
   * happened, this is purely an FYI with a way back in if they can't sign in.
   */
  private async sendDeletionScheduledEmail(
    userId: string,
    scheduledPurgeAt: Date,
  ): Promise<void> {
    try {
      const user = await this.repository.getUser(userId);
      if (!user?.email || !this.env.ADMIN_CONSOLE_URL) return;
      const token = await this.tokens.issueReactivationToken(
        userId,
        scheduledPurgeAt,
      );
      const reactivateUrl = `${this.env.ADMIN_CONSOLE_URL.replace(/\/$/, "")}/reactivate?token=${encodeURIComponent(token)}`;
      const email = buildAccountDeletionScheduledEmail(
        scheduledPurgeAt,
        reactivateUrl,
      );
      await this.emails.sendBestEffort(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `account-deletion-scheduled:${userId}:${scheduledPurgeAt.toISOString()}`,
      );
    } catch (error) {
      this.logger.warn({ err: error, userId }, "Could not send the deletion-scheduled email");
    }
  }
}

function normalizePhone(value: string): string {
  try {
    return normalizeRwandaPhone(value);
  } catch (error) {
    if (error instanceof PhoneNormalizationError) {
      throw AppError.validation({ phone: ["Enter a valid Rwanda mobile number"] });
    }
    throw error;
  }
}

export function maskPhone(phone: string): string {
  if (phone.length <= 4) return "****";
  return `${phone.slice(0, 4)}****${phone.slice(-2)}`;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "****";
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${"*".repeat(Math.max(1, local.length - visible.length))}@${domain}`;
}

function hashMatches(code: string, hash: string, pepper: string): boolean {
  const actual = Buffer.from(
    createHmac("sha256", pepper).update(code).digest("hex"),
    "hex",
  );
  const expected = Buffer.from(hash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
