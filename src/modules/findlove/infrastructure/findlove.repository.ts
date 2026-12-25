import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type {
  AgeDocumentType,
  AgeVerification,
  AgeVerificationStatus,
  FindLoveAccountType,
  LoveConnection,
  LoveConnectionStatus,
  LoveGender,
  LoveInterestedIn,
  LoveProfile,
  LoveRelationshipGoal,
  ServiceSubscription,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { FINDLOVE_SERVICE } from "../../payments/domain/payment.js";
import { defaultPermissions } from "../domain/admin-membership.js";

const DEV_MEMBERSHIP_PERIOD_MS = 365 * 24 * 60 * 60 * 1000;

export interface LoveProfileWithPhotos extends LoveProfile {
  photos: Array<{
    id: string;
    key: string;
    position: number;
    isPrimary: boolean;
  }>;
  user?: {
    lastSeenAt: Date | null;
  } | null;
}

@Injectable()
export class FindLoveRepository {
  ageVerificationDocument(id: string) {
    return this.prisma.ageVerification.findUnique({
      where: { id },
      select: { frontKey: true, backKey: true },
    });
  }
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async accessFacts(userId: string, now: Date) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const verification = await this.getLatestAgeVerification(userId);
    const subscription = await this.prisma.serviceSubscription.findFirst({
      where: {
        userId,
        service: "FINDLOVE",
        revokedAt: null,
        startsAt: { lte: now },
        expiresAt: { gt: now },
      },
      orderBy: { expiresAt: "desc" },
    });
    return { user, verification, subscription };
  }

  /**
   * DEV ONLY (FINDLOVE_MEMBERSHIP_AUTO_APPROVE): grants a default membership
   * with no payment, the same shape a real one would have, so the rest of the
   * app never needs to special-case a missing subscription.
   */
  async grantDevMembership(
    userId: string,
    accountType: FindLoveAccountType,
    now: Date,
  ): Promise<ServiceSubscription> {
    return this.prisma.serviceSubscription.create({
      data: {
        userId,
        service: FINDLOVE_SERVICE,
        accountType,
        startsAt: now,
        expiresAt: new Date(now.getTime() + DEV_MEMBERSHIP_PERIOD_MS),
        permissionsSnapshot: defaultPermissions(),
      },
    });
  }

  /** Called when permanently deleting an account: ends any still-active FindLove membership. */
  async revokeActiveSubscriptions(
    userId: string,
    now: Date,
    transaction: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    await transaction.serviceSubscription.updateMany({
      where: {
        userId,
        service: "FINDLOVE",
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { revokedAt: now },
    });
  }

  async getLatestAgeVerification(
    userId: string,
  ): Promise<AgeVerification | null> {
    return this.prisma.ageVerification.findFirst({
      where: { userId },
      orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    });
  }

  async createAgeVerification(input: {
    userId: string;
    documentType: AgeDocumentType;
    frontKey: string;
    backKey: string | null;
    dateOfBirth: Date | null;
    adultConfirmedAt: Date;
    termsVersion: string | null;
    termsAcceptedAt: Date | null;
  }): Promise<AgeVerification> {
    return this.prisma.ageVerification.create({ data: input });
  }

  async listAgeVerifications(params: {
    skip: number;
    take: number;
    status?: AgeVerificationStatus | undefined;
  }): Promise<{ items: AgeVerification[]; total: number }> {
    const where: Prisma.AgeVerificationWhereInput = params.status
      ? { status: params.status }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.ageVerification.findMany({
        where,
        orderBy: { submittedAt: "desc" },
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.ageVerification.count({ where }),
    ]);
    return { items, total };
  }

  async reviewAgeVerification(input: {
    id: string;
    status: AgeVerificationStatus;
    reviewerId: string;
    rejectionReason: string | null;
    dateOfBirth: Date | null;
    now: Date;
  }): Promise<AgeVerification | null> {
    const existing = await this.prisma.ageVerification.findUnique({
      where: { id: input.id },
    });
    if (!existing) return null;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.ageVerification.update({
        where: { id: input.id },
        data: {
          status: input.status,
          reviewedBy: input.reviewerId,
          reviewedAt: input.now,
          rejectionReason: input.rejectionReason,
          ...(input.dateOfBirth ? { dateOfBirth: input.dateOfBirth } : {}),
        },
      });
      if (input.status === "VERIFIED" && row.dateOfBirth) {
        await tx.user.update({
          where: { id: row.userId },
          data: { dateOfBirth: row.dateOfBirth },
        });
        await tx.loveProfile.updateMany({
          where: { userId: row.userId },
          data: { dateOfBirth: row.dateOfBirth },
        });
      }
      return row;
    });
  }

  async hasSubmittedMembershipPayment(userId: string) {
    const [subscription, payment] = await Promise.all([
      this.prisma.serviceSubscription.findFirst({
        where: { userId, service: "FINDLOVE", revokedAt: null },
        select: { id: true },
      }),
      this.prisma.manualPaymentSubmission.findFirst({
        where: {
          userId,
          platform: "FINDLOVE",
          status: { in: ["PENDING", "UNDER_REVIEW", "APPROVED"] },
        },
        select: { id: true },
      }),
    ]);
    return !!subscription || !!payment;
  }

  async hasSubmittedPrivatePayment(userId: string) {
    const [subscription, payment] = await Promise.all([
      this.prisma.serviceSubscription.findFirst({
        where: { userId, service: "FINDLOVE", accountType: "PRIVATE" },
        select: { id: true },
      }),
      this.prisma.manualPaymentSubmission.findFirst({
        where: {
          userId,
          platform: "FINDLOVE",
          status: { in: ["PENDING", "UNDER_REVIEW", "APPROVED"] },
          planSnapshot: { path: ["accountType"], equals: "PRIVATE" },
        },
        select: { id: true },
      }),
    ]);
    return !!subscription || !!payment;
  }

  async getProfile(userId: string): Promise<LoveProfileWithPhotos | null> {
    return this.prisma.loveProfile.findUnique({
      where: { userId },
      include: { photos: { orderBy: { position: "asc" } } },
    });
  }

  async findProfileById(id: string): Promise<LoveProfileWithPhotos | null> {
    return this.prisma.loveProfile.findUnique({
      where: { id },
      include: {
        photos: {
          where: { moderationStatus: "approved" },
          orderBy: { position: "asc" },
        },
      },
    });
  }

  async usernameExists(username: string): Promise<boolean> {
    return (await this.prisma.loveProfile.count({ where: { username } })) > 0;
  }

  async createProfile(input: {
    accountType: "PUBLIC" | "PRIVATE";
    userId: string;
    username: string;
    gender: LoveGender;
    interestedIn: LoveInterestedIn;
    dateOfBirth: Date;
    country: string;
    city: string;
    neighborhood: string;
    occupation: string | null;
    bio: string | null;
    interests: string[];
    relationshipGoal: LoveRelationshipGoal | null;
    lookingFor: string | null;
    photoKeys: string[];
  }): Promise<LoveProfileWithPhotos> {
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.loveProfile.create({
        data: {
          userId: input.userId,
          username: input.username,
          gender: input.gender,
          interestedIn: input.interestedIn,
          dateOfBirth: input.dateOfBirth,
          country: input.country,
          city: input.city,
          neighborhood: input.neighborhood,
          occupation: input.occupation,
          bio: input.bio,
          interests: input.interests,
          relationshipGoal: input.relationshipGoal,
          lookingFor: input.lookingFor,
          photos: {
            create: input.photoKeys.map((key, index) => ({
              key,
              position: index,
              isPrimary: index === 0,
            })),
          },
        },
      });
      await tx.user.update({
        where: { id: input.userId },
        data: {
          dateOfBirth: input.dateOfBirth,
          gender: input.gender,
          findLoveProfileType: input.accountType,
        },
      });
      return tx.loveProfile.findUniqueOrThrow({
        where: { id: profile.id },
        include: {
          photos: {
            orderBy: { position: "asc" },
          },
        },
      });
    });
  }

  async updateProfile(
    userId: string,
    data: {
      username?: string | undefined;
      gender?: LoveGender | undefined;
      interestedIn?: LoveInterestedIn | undefined;
      dateOfBirth?: Date | undefined;
      country?: string | undefined;
      city?: string | undefined;
      neighborhood?: string | undefined;
      occupation?: string | null | undefined;
      bio?: string | null | undefined;
      interests?: string[] | undefined;
      relationshipGoal?: LoveRelationshipGoal | null | undefined;
      lookingFor?: string | null | undefined;
      isHidden?: boolean | undefined;
      lastActiveAt?: Date | undefined;
    },
  ): Promise<LoveProfileWithPhotos> {
    await this.prisma.loveProfile.update({
      where: { userId },
      data: definedOnly(data) as Prisma.LoveProfileUpdateInput,
    });
    return this.prisma.loveProfile.findUniqueOrThrow({
      where: { userId },
      include: {
        photos: {
          orderBy: { position: "asc" },
        },
      },
    });
  }

  async replacePhotos(
    userId: string,
    profileId: string,
    keys: string[],
  ): Promise<LoveProfileWithPhotos> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.loveProfilePhoto.findMany({
        where: { profileId },
      });
      const kept: string[] = [];
      for (const [position, key] of keys.entries()) {
        // Keeping a picture must also keep its moderation result when editing or reordering.
        const previous = existing.find(
          (photo) => photo.key === key && !kept.includes(photo.id),
        );
        const photo = previous
          ? await tx.loveProfilePhoto.update({
              where: { id: previous.id },
              data: { position, isPrimary: position === 0 },
            })
          : await tx.loveProfilePhoto.create({
              data: { profileId, key, position, isPrimary: position === 0 },
            });
        kept.push(photo.id);
      }
      await tx.loveProfilePhoto.deleteMany({
        where: { profileId, id: { notIn: kept } },
      });
      await tx.loveProfile.update({
        where: { userId },
        data: { updatedAt: this.clock.now() },
      });
    });
    return this.prisma.loveProfile.findUniqueOrThrow({
      where: { userId },
      include: {
        photos: {
          orderBy: { position: "asc" },
        },
      },
    });
  }

  async discover(input: {
    requesterId: string;
    viewerTier?: "PUBLIC" | "PRIVATE" | undefined;
    skip: number;
    take: number;
    country?: string | undefined;
    city?: string | undefined;
    gender?: LoveGender | undefined;
    minAge?: number | undefined;
    maxAge?: number | undefined;
  }): Promise<{ items: LoveProfileWithPhotos[]; total: number }> {
    const now = this.clock.now();
    const cutoff = dateYearsAgo(now, 18);
    const viewerTier = input.viewerTier ?? "PUBLIC";
    const conditions = [
      Prisma.sql`p.user_id <> ${input.requesterId}::uuid`,
      Prisma.sql`u.status = 'ACTIVE' AND u.deleted_at IS NULL AND p.is_hidden = false`,
      Prisma.sql`v.status = 'VERIFIED' AND v.date_of_birth <= ${cutoff}::date`,
    ];
    // Public members can only discover Public profiles; Private profiles stay invisible to Public viewers.
    if (viewerTier !== "PRIVATE") {
      conditions.push(
        Prisma.sql`COALESCE(s.account_type::text, u.find_love_profile_type::text) <> 'PRIVATE'`,
      );
    }
    if (input.city) conditions.push(Prisma.sql`p.city = ${input.city}`);
    if (input.gender)
      conditions.push(Prisma.sql`p.gender::text = ${input.gender}`);
    if (input.minAge)
      conditions.push(
        Prisma.sql`p.date_of_birth <= ${dateYearsAgo(now, input.minAge)}::date`,
      );
    if (input.maxAge)
      conditions.push(
        Prisma.sql`p.date_of_birth >= ${dateYearsAgo(now, input.maxAge)}::date`,
      );
    const from = Prisma.sql`
      FROM love_profiles p JOIN users u ON u.id = p.user_id
      JOIN LATERAL (
        SELECT status, date_of_birth FROM age_verifications
        WHERE user_id = p.user_id ORDER BY submitted_at DESC, id DESC LIMIT 1
      ) v ON true
      LEFT JOIN LATERAL (
        SELECT account_type FROM service_subscriptions
        WHERE user_id = p.user_id
          AND service = 'FINDLOVE'
          AND revoked_at IS NULL
          AND starts_at <= ${now}
          AND expires_at > ${now}
        ORDER BY expires_at DESC LIMIT 1
      ) s ON true
      WHERE ${Prisma.join(conditions, " AND ")}
    `;
    const orderBy =
      viewerTier === "PRIVATE"
        ? Prisma.sql`ORDER BY CASE WHEN COALESCE(s.account_type::text, u.find_love_profile_type::text) = 'PRIVATE' THEN 0 ELSE 1 END, p.last_active_at DESC NULLS FIRST, p.created_at DESC, p.id`
        : Prisma.sql`ORDER BY p.last_active_at DESC NULLS FIRST, p.created_at DESC, p.id`;
    const [ids, counts] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT p.id ${from} ${orderBy}
        LIMIT ${input.take} OFFSET ${input.skip}
      `),
      this.prisma.$queryRaw<Array<{ total: number }>>(
        Prisma.sql`SELECT count(*)::int AS total ${from}`,
      ),
    ]);
    const rows = ids.length
      ? await this.prisma.loveProfile.findMany({
          where: { id: { in: ids.map((row) => row.id) } },
          include: {
            photos: {
              where: { moderationStatus: "approved" },
              orderBy: { position: "asc" },
            },
            user: { select: { lastSeenAt: true } },
          },
        })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items = ids.flatMap((row) => {
      const profile = byId.get(row.id);
      return profile ? [profile] : [];
    });
    const total = counts[0]?.total ?? 0;
    return { items, total };
  }

  async findLike(fromProfileId: string, toProfileId: string) {
    return this.prisma.loveLike.findUnique({
      where: { fromProfileId_toProfileId: { fromProfileId, toProfileId } },
    });
  }

  async createLike(fromProfileId: string, toProfileId: string) {
    return this.prisma.loveLike.upsert({
      where: { fromProfileId_toProfileId: { fromProfileId, toProfileId } },
      create: { fromProfileId, toProfileId },
      update: {},
    });
  }

  async findConnectionBetween(profileA: string, profileB: string) {
    const pairWhere = {
      OR: [
        { fromProfileId: profileA, toProfileId: profileB },
        { fromProfileId: profileB, toProfileId: profileA },
      ],
    };
    const active = await this.prisma.loveConnection.findFirst({
      where: {
        status: { in: ["PENDING", "ACCEPTED"] },
        ...pairWhere,
      },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
    });
    if (active) return active;
    return this.prisma.loveConnection.findFirst({
      where: pairWhere,
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
    });
  }

  async upsertAcceptedConnection(
    fromProfileId: string,
    toProfileId: string,
  ): Promise<LoveConnection> {
    const existing = await this.findConnectionBetween(
      fromProfileId,
      toProfileId,
    );
    if (existing) {
      if (existing.status === "ACCEPTED") return existing;
      return this.prisma.loveConnection.update({
        where: { id: existing.id },
        data: { status: "ACCEPTED", respondedAt: this.clock.now() },
      });
    }
    return this.prisma.loveConnection.create({
      data: {
        fromProfileId,
        toProfileId,
        status: "ACCEPTED",
        respondedAt: this.clock.now(),
      },
    });
  }

  async createConnection(input: {
    fromProfileId: string;
    toProfileId: string;
    message: string | null;
  }): Promise<LoveConnection> {
    return this.prisma.loveConnection.create({
      data: { ...input, status: "PENDING" },
    });
  }

  async findConnection(id: string) {
    return this.prisma.loveConnection.findUnique({
      where: { id },
      include: {
        fromProfile: true,
        toProfile: true,
      },
    });
  }

  async updateConnectionStatus(
    id: string,
    status: LoveConnectionStatus,
    respondedAt: Date | null,
  ): Promise<LoveConnection> {
    return this.prisma.loveConnection.update({
      where: { id },
      data: { status, respondedAt },
    });
  }

  async listConnections(input: {
    profileId: string;
    direction: "incoming" | "outgoing" | "accepted";
  }) {
    const where: Prisma.LoveConnectionWhereInput =
      input.direction === "incoming"
        ? { toProfileId: input.profileId, status: "PENDING" }
        : input.direction === "outgoing"
          ? {
              fromProfileId: input.profileId,
              status: { in: ["PENDING", "ACCEPTED"] },
            }
          : {
              status: "ACCEPTED",
              OR: [
                { fromProfileId: input.profileId },
                { toProfileId: input.profileId },
              ],
            };
    return this.prisma.loveConnection.findMany({
      where,
      include: {
        fromProfile: {
          include: {
            photos: {
              where: { moderationStatus: "approved" },
              orderBy: { position: "asc" },
            },
            user: { select: { lastSeenAt: true } },
          },
        },
        toProfile: {
          include: {
            photos: {
              where: { moderationStatus: "approved" },
              orderBy: { position: "asc" },
            },
            user: { select: { lastSeenAt: true } },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
  }

  async touchProfile(profileId: string, now: Date): Promise<void> {
    await this.prisma.loveProfile.update({
      where: { id: profileId },
      data: { lastActiveAt: now },
    });
  }
}

export function dateYearsAgo(now: Date, years: number): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()),
  );
}

function definedOnly<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as T;
}
