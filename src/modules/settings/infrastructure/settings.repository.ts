import { Injectable } from "@nestjs/common";
import type {
  AccountDeletionChallenge,
  DeletionChannel,
  Notification,
  NotificationCategory,
  PhoneVerification,
  PhoneVerificationPurpose,
  Prisma,
  PushPlatform,
  PushToken,
  UserNotificationPreference,
  UserPreference,
} from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";

@Injectable()
export class SettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getUser(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        phone: true,
        phoneVerifiedAt: true,
        deletedAt: true,
        email: true,
        firstName: true,
        status: true,
        deletionRequestedAt: true,
        scheduledPurgeAt: true,
        reactivationRequestedAt: true,
      },
    });
  }

  async getPreference(userId: string): Promise<{
    preference: UserPreference | null;
    categoryIds: string[];
  }> {
    const [preference, categories] = await Promise.all([
      this.prisma.userPreference.findUnique({ where: { userId } }),
      this.prisma.userPreferenceCategory.findMany({
        where: { userId },
        select: { categoryId: true },
      }),
    ]);
    return {
      preference,
      categoryIds: categories.map((row) => row.categoryId),
    };
  }

  async upsertPreference(
    userId: string,
    data: {
      preferredLocation?: string | null | undefined;
      latitude?: number | null | undefined;
      longitude?: number | null | undefined;
      language?: string | null | undefined;
    },
  ): Promise<UserPreference> {
    const create: Prisma.UserPreferenceCreateInput = {
      user: { connect: { id: userId } },
      ...(data.preferredLocation !== undefined
        ? { preferredLocation: data.preferredLocation }
        : {}),
      ...(data.latitude !== undefined ? { latitude: data.latitude } : {}),
      ...(data.longitude !== undefined ? { longitude: data.longitude } : {}),
      ...(data.language !== undefined ? { language: data.language } : {}),
    };
    const update: Prisma.UserPreferenceUpdateInput = {
      ...(data.preferredLocation !== undefined
        ? { preferredLocation: data.preferredLocation }
        : {}),
      ...(data.latitude !== undefined ? { latitude: data.latitude } : {}),
      ...(data.longitude !== undefined ? { longitude: data.longitude } : {}),
      ...(data.language !== undefined ? { language: data.language } : {}),
    };
    return this.prisma.userPreference.upsert({
      where: { userId },
      create,
      update,
    });
  }

  async replacePreferenceCategories(
    userId: string,
    categoryIds: string[],
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.userPreferenceCategory.deleteMany({ where: { userId } });
      if (categoryIds.length) {
        await tx.userPreferenceCategory.createMany({
          data: categoryIds.map((categoryId) => ({ userId, categoryId })),
          skipDuplicates: true,
        });
      }
    });
  }

  async getNotificationPreference(
    userId: string,
  ): Promise<UserNotificationPreference | null> {
    return this.prisma.userNotificationPreference.findUnique({
      where: { userId },
    });
  }

  async upsertNotificationPreference(
    userId: string,
    data: {
      eventRecommendations?: boolean | undefined;
      categoryUpdates?: boolean | undefined;
      eventUpdates?: boolean | undefined;
      savedOrganiserUpdates?: boolean | undefined;
      promotional?: boolean | undefined;
    },
  ): Promise<UserNotificationPreference> {
    const values = definedOnly(data) as {
      eventRecommendations?: boolean;
      categoryUpdates?: boolean;
      eventUpdates?: boolean;
      savedOrganiserUpdates?: boolean;
      promotional?: boolean;
    };
    return this.prisma.userNotificationPreference.upsert({
      where: { userId },
      create: { userId, ...values },
      update: values,
    });
  }

  async listNotifications(params: {
    userId: string;
    skip: number;
    take: number;
    unreadOnly: boolean;
    category?: NotificationCategory | undefined;
  }): Promise<{ items: Notification[]; total: number; unreadCount: number }> {
    const where: Prisma.NotificationWhereInput = {
      userId: params.userId,
      ...(params.unreadOnly ? { readAt: null } : {}),
      // FindLove activity has its own feed (/findlove/notifications); it only
      // appears here when asked for by category.
      category: params.category ?? { not: "FINDLOVE" },
    };
    const [items, total, unread] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.notification.count({ where }),
      params.unreadOnly ? null : this.prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return { items, total, unreadCount: unread ?? total };
  }

  async markNotificationRead(
    userId: string,
    id: string,
    readAt: Date,
  ): Promise<Notification | null> {
    const existing = await this.prisma.notification.findFirst({
      where: { id, userId },
    });
    if (!existing) return null;
    return this.prisma.notification.update({
      where: { id },
      data: { readAt: existing.readAt ?? readAt },
    });
  }

  async markAllNotificationsRead(
    userId: string,
    readAt: Date,
  ): Promise<number> {
    const result = await this.prisma.notification.updateMany({
      // Matches the general feed: FindLove items are marked read in their own feed.
      where: { userId, readAt: null, category: { not: "FINDLOVE" } },
      data: { readAt },
    });
    return result.count;
  }

  async registerPushToken(input: {
    userId: string;
    token: string;
    platform: PushPlatform;
    now: Date;
  }): Promise<PushToken> {
    return this.prisma.pushToken.upsert({
      where: { token: input.token },
      create: {
        userId: input.userId,
        token: input.token,
        platform: input.platform,
        lastSeenAt: input.now,
      },
      update: {
        userId: input.userId,
        platform: input.platform,
        lastSeenAt: input.now,
      },
    });
  }

  async removePushToken(userId: string, token: string): Promise<void> {
    await this.prisma.pushToken.deleteMany({ where: { userId, token } });
  }

  async findPushTokensForUsers(
    userIds: string[],
  ): Promise<Array<{ userId: string; token: string }>> {
    if (!userIds.length) return [];
    return this.prisma.pushToken.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, token: true },
    });
  }

  async findLatestPhoneVerification(
    userId: string,
    purpose: PhoneVerificationPurpose,
  ): Promise<PhoneVerification | null> {
    return this.prisma.phoneVerification.findFirst({
      where: { userId, purpose },
      orderBy: { createdAt: "desc" },
    });
  }

  async createPhoneVerification(input: {
    userId: string;
    phone: string;
    codeHash: string;
    purpose: PhoneVerificationPurpose;
    expiresAt: Date;
  }): Promise<PhoneVerification> {
    return this.prisma.phoneVerification.create({ data: input });
  }

  async findPhoneVerification(
    userId: string,
    id: string,
  ): Promise<PhoneVerification | null> {
    return this.prisma.phoneVerification.findFirst({
      where: { id, userId },
    });
  }

  async incrementPhoneVerificationAttempts(id: string): Promise<void> {
    await this.prisma.phoneVerification.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    });
  }

  async verifyPhone(
    userId: string,
    id: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.phoneVerification.findFirst({ where: { id, userId } });
      if (!row || row.expiresAt <= now) throw AppError.unauthenticated("This verification has expired");
      const user = await tx.user.findUnique({ where: { id: userId } });
      const owner = await tx.user.findUnique({ where: { phone: row.phone } });
      if (!user || (user.phone && user.phone !== row.phone) || (owner && owner.id !== userId)) {
        throw AppError.validation({ phone: ["This phone number cannot be attached to this account"] });
      }
      await tx.phoneVerification.update({ where: { id }, data: { verifiedAt: now } });
      await tx.user.update({ where: { id: userId }, data: { phone: row.phone, phoneVerifiedAt: now } });
      await tx.userPreference.upsert({ where: { userId }, create: { userId }, update: {} });
    });
  }

  async createDeletionChallenge(input: {
    userId: string;
    channel: DeletionChannel;
    codeHash: string;
    expiresAt: Date;
  }): Promise<AccountDeletionChallenge> {
    return this.prisma.accountDeletionChallenge.create({ data: input });
  }

  async findDeletionChallenge(
    userId: string,
    id: string,
  ): Promise<AccountDeletionChallenge | null> {
    return this.prisma.accountDeletionChallenge.findFirst({
      where: { id, userId },
    });
  }

  async incrementDeletionAttempts(id: string): Promise<void> {
    await this.prisma.accountDeletionChallenge.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    });
  }

  /**
   * Immediately deactivates the account (hidden from discovery/search, can't
   * log in normally, every session revoked) and schedules its permanent purge
   * 30 days out. Reversible until then: nothing identifying (phone, email,
   * username, profile data) is touched yet — see AccountPurgeService for the
   * irreversible step.
   */
  async scheduleAccountDeletion(
    userId: string,
    challengeId: string,
    now: Date,
    scheduledPurgeAt: Date,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.accountDeletionChallenge.update({
        where: { id: challengeId },
        data: { verifiedAt: now },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: {
          status: "PENDING_DELETION",
          deletionRequestedAt: now,
          scheduledPurgeAt,
          activeOrganisationId: null,
        },
      }),
      this.prisma.refreshSession.deleteMany({ where: { userId } }),
      this.prisma.pushToken.deleteMany({ where: { userId } }),
      this.prisma.auditLog.create({
        data: {
          actorId: userId,
          actorRole: "user",
          action: "account.deletion.requested",
          subjectType: "user",
          subjectId: userId,
          changes: { scheduledPurgeAt: scheduledPurgeAt.toISOString() },
        },
      }),
    ]);
  }

  /** The public "request to reopen my account" form submitting its one request. */
  async recordReactivationRequest(
    userId: string,
    now: Date,
    message: string | undefined,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { reactivationRequestedAt: now },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: userId,
          actorRole: "user",
          action: "account.deletion.reactivation_requested",
          subjectType: "user",
          subjectId: userId,
          changes: message ? { message } : {},
        },
      }),
    ]);
  }

  /** An admin approving a "request to reopen my account" submission directly, without the user signing back in. */
  async adminReactivateAccount(
    userId: string,
    adminId: string,
    now: Date,
  ): Promise<boolean> {
    const result = await this.prisma.user.updateMany({
      where: { id: userId, status: "PENDING_DELETION" },
      data: {
        status: "ACTIVE",
        deletionRequestedAt: null,
        scheduledPurgeAt: null,
        reactivationRequestedAt: null,
      },
    });
    if (result.count === 0) return false;
    await this.prisma.auditLog.create({
      data: {
        actorId: adminId,
        actorRole: "admin",
        action: "account.deletion.cancelled",
        subjectType: "user",
        subjectId: userId,
        changes: { reason: "admin_approved_reactivation_request" },
        createdAt: now,
      },
    });
    return true;
  }

  /** Accounts whose 30-day recovery window has elapsed and are still awaiting purge. */
  async findDuePendingDeletions(
    now: Date,
    limit: number,
  ): Promise<{ id: string; avatarUrl: string | null }[]> {
    return this.prisma.user.findMany({
      where: {
        status: "PENDING_DELETION",
        scheduledPurgeAt: { lte: now },
        deletedAt: null,
      },
      select: { id: true, avatarUrl: true },
      take: limit,
    });
  }

  /**
   * The irreversible step: scrubs every piece of personal data a
   * PENDING_DELETION account still carries. Re-running this for an already
   * purged account (deletedAt already set) is a safe no-op since the
   * caller's query only ever selects deletedAt: null rows.
   */
  async purgeAccount(userId: string, now: Date): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          deletedAt: now,
          status: "INACTIVE",
          deletionRequestedAt: null,
          scheduledPurgeAt: null,
          username: null,
          email: null,
          phone: `deleted:${userId.replaceAll("-", "").slice(0, 16)}`,
          firstName: null,
          lastName: null,
          displayName: null,
          avatarUrl: null,
          bio: null,
          location: null,
          dateOfBirth: null,
          gender: null,
          interestedIn: null,
          organizationName: null,
          organizationDescription: null,
          activeOrganisationId: null,
          pinHash: null,
        },
      }),
      this.prisma.externalIdentity.deleteMany({ where: { userId } }),
      this.prisma.refreshSession.deleteMany({ where: { userId } }),
      this.prisma.pushToken.deleteMany({ where: { userId } }),
      this.prisma.auditLog.create({
        data: {
          actorId: null,
          actorRole: "system",
          action: "account.deletion.completed",
          subjectType: "user",
          subjectId: userId,
          changes: { reason: "30_day_window_elapsed" },
        },
      }),
    ]);
  }
}

function definedOnly<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as T;
}
