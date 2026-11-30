import { Injectable } from "@nestjs/common";
import type {
  OtpVerification as PrismaOtp,
  Prisma,
  User as PrismaUser,
  RefreshSession as PrismaSession,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import type { OtpPurpose, OtpRecord } from "../domain/otp.js";
import { tryNormalizeRwandaPhone } from "../domain/phone.js";
import type { RefreshSession, User } from "../domain/user.js";

@Injectable()
export class OtpRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: {
    phone: string;
    codeHash: string;
    purpose: OtpPurpose;
    expiresAt: Date;
    firstName?: string;
    accountType?: "POSTER" | "CUSTOMER";
    pinHash?: string;
  }): Promise<OtpRecord> {
    const row = await this.prisma.otpVerification.create({
      data: {
        phone: input.phone,
        codeHash: input.codeHash,
        purpose: input.purpose,
        firstName: input.firstName ?? null,
        accountType: input.accountType ?? null,
        pinHash: input.pinHash ?? null,
        expiresAt: input.expiresAt,
      },
    });
    return toOtpDomain(row);
  }

  async findLatestActive(
    phone: string,
    purpose?: OtpPurpose,
  ): Promise<OtpRecord | null> {
    const row = await this.prisma.otpVerification.findFirst({
      where: { phone, ...(purpose ? { purpose } : {}), verifiedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return row ? toOtpDomain(row) : null;
  }

  async findLatestAny(
    phone: string,
    purpose?: OtpPurpose,
  ): Promise<OtpRecord | null> {
    const row = await this.prisma.otpVerification.findFirst({
      where: { phone, ...(purpose ? { purpose } : {}) },
      orderBy: { createdAt: "desc" },
    });
    return row ? toOtpDomain(row) : null;
  }

  async countSince(where: { phone?: string }, since: Date): Promise<number> {
    return this.prisma.otpVerification.count({
      where: {
        ...(where.phone ? { phone: where.phone } : {}),
        createdAt: { gte: since },
      },
    });
  }

  async incrementAttempts(id: string): Promise<OtpRecord> {
    const row = await this.prisma.otpVerification.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    });
    return toOtpDomain(row);
  }

  async markVerified(id: string, verifiedAt: Date): Promise<void> {
    await this.prisma.otpVerification.update({
      where: { id },
      data: { verifiedAt },
    });
  }
}

@Injectable()
export class UserRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async list(): Promise<User[]> {
    const rows = await this.prisma.user.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        activeOrganisation: {
          select: { name: true, description: true, deletedAt: true },
        },
        ownedOrganisations: {
          where: { deletedAt: null },
          select: { name: true, description: true },
          orderBy: { createdAt: "asc" },
          take: 1,
        },
      },
    });
    return rows.map((row) => {
      const organisation =
        row.activeOrganisation && !row.activeOrganisation.deletedAt
          ? row.activeOrganisation
          : row.ownedOrganisations[0];
      return toUserDomain({
        ...row,
        organizationName: organisation?.name ?? row.organizationName,
        organizationDescription:
          organisation?.description ?? row.organizationDescription,
      });
    });
  }

  /** Recent account-deletion activity (requested / cancelled-by-recovery / permanently purged), newest first. */
  async listDeletionAuditEvents(limit: number): Promise<
    {
      id: string;
      action: string;
      actorId: string | null;
      actorRole: string;
      subjectId: string | null;
      changes: Prisma.JsonValue;
      createdAt: Date;
    }[]
  > {
    const rows = await this.prisma.auditLog.findMany({
      where: { action: { startsWith: "account.deletion." } },
      orderBy: { id: "desc" },
      take: limit,
      select: {
        id: true,
        action: true,
        actorId: true,
        actorRole: true,
        subjectId: true,
        changes: true,
        createdAt: true,
      },
    });
    return rows.map((row) => ({ ...row, id: row.id.toString() }));
  }

  async findByPhone(phone: string): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { phone } });
    return row ? toUserDomain(row) : null;
  }

  async findById(id: string): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row ? toUserDomain(row) : null;
  }

  async findActiveByPhones(phones: string[]): Promise<User[]> {
    if (phones.length === 0) return [];
    const rows = await this.prisma.user.findMany({
      where: { phone: { in: phones }, status: "ACTIVE" },
    });
    return rows.map(toUserDomain);
  }

  async findActiveByIds(ids: string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids }, status: "ACTIVE" },
    });
    return rows.map(toUserDomain);
  }

  async searchDiscoverableByUsername(input: {
    query: string;
    viewerId: string;
    skip: number;
    take: number;
  }) {
    const query = input.query.trim();
    // Name/username match fuzzily; phone and email (more sensitive, and
    // guessable in sequence) only match a full, normalized value so the
    // endpoint can't be used to enumerate users by partial contact info.
    const matchers: Prisma.UserWhereInput[] = query
      ? [
          { username: { contains: query, mode: "insensitive" as const } },
          { displayName: { contains: query, mode: "insensitive" as const } },
          { firstName: { contains: query, mode: "insensitive" as const } },
          { lastName: { contains: query, mode: "insensitive" as const } },
          ...(query.includes("@")
            ? [{ email: { equals: query, mode: "insensitive" as const } }]
            : []),
          ...(tryNormalizeRwandaPhone(query)
            ? [{ phone: tryNormalizeRwandaPhone(query)! }]
            : []),
        ]
      : [];
    return this.prisma.user.findMany({
      where: {
        id: { not: input.viewerId },
        status: "ACTIVE",
        deletedAt: null,
        profileVisibility: "PUBLIC",
        ...(matchers.length ? { OR: matchers } : {}),
        blocksCreated: { none: { blockedId: input.viewerId } },
        blocksReceived: { none: { blockerId: input.viewerId } },
      },
      select: {
        id: true,
        username: true,
        displayName: true,
        firstName: true,
        lastName: true,
        avatarUrl: true,
      },
      orderBy: { username: "asc" },
      skip: input.skip,
      take: input.take,
    });
  }

  async setPinHash(userId: string, pinHash: string): Promise<User> {
    const row = await this.prisma.user.update({
      where: { id: userId },
      data: { pinHash },
    });
    return toUserDomain(row);
  }

  async setFindLoveProfileType(
    userId: string,
    findLoveProfileType: "PRIVATE" | "PUBLIC",
  ): Promise<User> {
    const row = await this.prisma.user.update({
      where: { id: userId },
      data: { findLoveProfileType },
    });
    return toUserDomain(row);
  }

  async setStatus(
    userId: string,
    status: "ACTIVE" | "INACTIVE",
    delegated = false,
  ): Promise<User> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, ...(delegated ? { role: { not: "ADMIN" } } : {}) },
        data: { status },
      });
      if (!count) throw AppError.notFound("That manageable user");
      const row = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      if (status === "INACTIVE") {
        await tx.refreshSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: this.clock.now() },
        });
      }
      return toUserDomain(row);
    });
  }

  async updateProfile(
    userId: string,
    data: Partial<
      Pick<
        User,
        | "firstName"
        | "lastName"
        | "displayName"
        | "email"
        | "avatarUrl"
        | "accountType"
        | "organizationName"
        | "organizationDescription"
        | "dateOfBirth"
        | "gender"
        | "bio"
        | "location"
        | "interestedIn"
        | "username"
        | "posterKind"
        | "termsVersion"
        | "termsAcceptedAt"
        | "profileVisibility"
      >
    >,
  ): Promise<User> {
    const row = await this.prisma.user.update({
      where: { id: userId },
      data: data,
    });
    return toUserDomain(row);
  }

  async createLoginSession(input: {
    userId: string;
    refresh: { tokenHash: string; familyId: string; expiresAt: Date };
  }): Promise<void> {
    await this.prisma.refreshSession.create({
      data: {
        userId: input.userId,
        familyId: input.refresh.familyId,
        tokenHash: input.refresh.tokenHash,
        expiresAt: input.refresh.expiresAt,
      },
    });
  }
  async completeSignIn(input: {
    otpId: string;
    phone: string;
    displayName?: string;
    pinHash?: string;
    refresh: {
      tokenHash: string;
      familyId: string;
      expiresAt: Date;
    };
    now: Date;
  }): Promise<{ user: User; isNewUser: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const otp = await tx.otpVerification.findUnique({
        where: { id: input.otpId },
      });
      if (!otp || otp.verifiedAt !== null) {
        throw new Error("otp already used");
      }
      const claimedOtp = await tx.otpVerification.updateMany({
        where: { id: input.otpId, verifiedAt: null },
        data: { verifiedAt: input.now },
      });
      if (claimedOtp.count !== 1) throw new Error("otp already used");

      let userRow = await tx.user.findUnique({ where: { phone: input.phone } });
      if (userRow?.role === "ADMIN") throw new Error("admin password required");
      if (userRow && otp.purpose === "SIGN_UP") {
        throw new Error("phone already registered");
      }
      const isNewUser = !userRow;
      if (!userRow) {
        if (otp.purpose === "SIGN_UP" && (!otp.firstName || !otp.accountType)) {
          throw new Error("signup information missing");
        }
        userRow = await tx.user.create({
          data: {
            phone: input.phone,
            status: "ACTIVE",
            ...(otp.purpose === "SIGN_UP"
              ? {
                  firstName: otp.firstName,
                  displayName: otp.firstName,
                  accountType: "CUSTOMER",
                }
              : {}),
            ...(otp.purpose !== "SIGN_UP" && input.displayName
              ? { displayName: input.displayName }
              : {}),
            ...(input.pinHash ? { pinHash: input.pinHash } : {}),
          },
        });
      } else if (userRow.status !== "ACTIVE") {
        // Signing back in during the 30-day recovery window is the
        // "identity verification" that cancels a pending deletion.
        const recovered = await this.reactivateIfRecoverable(
          userRow.id,
          input.now,
          tx,
        );
        if (!recovered) throw new Error("user inactive");
        userRow = await tx.user.findUniqueOrThrow({
          where: { id: userRow.id },
        });
      } else if (input.pinHash) {
        userRow = await tx.user.update({
          where: { id: userRow.id },
          data: { pinHash: input.pinHash },
        });
      }

      await tx.refreshSession.create({
        data: {
          userId: userRow.id,
          familyId: input.refresh.familyId,
          tokenHash: input.refresh.tokenHash,
          expiresAt: input.refresh.expiresAt,
        },
      });

      return { user: toUserDomain(userRow), isNewUser };
    });
  }

  /**
   * Cancels a pending account deletion if `userId` is still within its
   * 30-day recovery window — the shared "sign back in to recover" primitive
   * every sign-in path (OTP, PIN, social) calls once its own credential
   * check already succeeded. Returns whether it actually reactivated the
   * account (false for anything else: ACTIVE, INACTIVE, or past the window).
   */
  async reactivateIfRecoverable(
    userId: string,
    now: Date,
    transaction: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    const result = await transaction.user.updateMany({
      where: { id: userId, status: "PENDING_DELETION", scheduledPurgeAt: { gt: now } },
      data: { status: "ACTIVE", deletionRequestedAt: null, scheduledPurgeAt: null },
    });
    if (result.count > 0) {
      await transaction.auditLog.create({
        data: {
          actorId: userId,
          actorRole: "user",
          action: "account.deletion.cancelled",
          subjectType: "user",
          subjectId: userId,
          changes: { reason: "recovered_via_sign_in" },
        },
      });
    }
    return result.count > 0;
  }
}

@Injectable()
export class RefreshSessionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByTokenHash(tokenHash: string): Promise<RefreshSession | null> {
    const row = await this.prisma.refreshSession.findUnique({
      where: { tokenHash },
    });
    return row ? toSessionDomain(row) : null;
  }

  async revokeFamily(familyId: string, now: Date): Promise<void> {
    await this.prisma.refreshSession.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  /**
   * Rotate: mark old session replaced, insert new hash in the same family.
   * If the presented session was already replaced, caller must revoke the family.
   */
  async rotate(input: {
    oldSessionId: string;
    userId: string;
    familyId: string;
    newTokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<RefreshSession> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.refreshSession.create({
        data: {
          userId: input.userId,
          familyId: input.familyId,
          tokenHash: input.newTokenHash,
          expiresAt: input.expiresAt,
        },
      });
      await tx.refreshSession.update({
        where: { id: input.oldSessionId },
        data: {
          replacedById: created.id,
          revokedAt: input.now,
        },
      });
      return toSessionDomain(created);
    });
  }
}

function toOtpDomain(row: PrismaOtp): OtpRecord {
  return {
    id: row.id,
    phone: row.phone,
    codeHash: row.codeHash,
    purpose: row.purpose,
    firstName: row.firstName,
    accountType: row.accountType,
    pinHash: row.pinHash,
    expiresAt: row.expiresAt,
    attempts: row.attempts,
    verifiedAt: row.verifiedAt,
    createdAt: row.createdAt,
  };
}

function toUserDomain(row: PrismaUser): User {
  return {
    id: row.id,
    phone: row.phone ?? "",
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    emailVerifiedAt: row.emailVerifiedAt,
    accountType: row.accountType,
    findLoveProfileType: row.findLoveProfileType,
    role: row.role,
    organizationName: row.organizationName,
    organizationDescription: row.organizationDescription,
    dateOfBirth: row.dateOfBirth,
    gender: row.gender,
    bio: row.bio,
    location: row.location,
    interestedIn: row.interestedIn,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    pinHash: row.pinHash,
    username: row.username,
    posterKind: row.posterKind,
    termsVersion: row.termsVersion,
    termsAcceptedAt: row.termsAcceptedAt,
    profileVisibility: row.profileVisibility,
    lastSeenAt: row.lastSeenAt,
    deletedAt: row.deletedAt,
    deletionRequestedAt: row.deletionRequestedAt,
    scheduledPurgeAt: row.scheduledPurgeAt,
    reactivationRequestedAt: row.reactivationRequestedAt,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSessionDomain(row: PrismaSession): RefreshSession {
  return {
    id: row.id,
    userId: row.userId,
    familyId: row.familyId,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    replacedById: row.replacedById,
    createdAt: row.createdAt,
  };
}
