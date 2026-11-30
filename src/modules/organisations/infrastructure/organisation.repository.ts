import { randomUUID } from "node:crypto";

import { ERROR_CODES } from "@eventis/contracts";
import { Injectable } from "@nestjs/common";
import type {
  BusinessVerification,
  BusinessVerificationStatus,
  Organisation,
  OrganisationMember,
  OrganiserPlanInterval,
  OrganisationRole,
  OrganiserPlan,
  OrganiserSubscription,
  PaymentMethod,
  Prisma,
  Promotion,
  PromotionPlacement,
  PromotionStatus,
  PublisherProfile,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";

export interface OrganisationWithRelations extends Organisation {
  members: Array<
    OrganisationMember & {
      user: {
        firstName: string | null;
        lastName: string | null;
        displayName: string | null;
        avatarUrl: string | null;
        phone: string;
      };
    }
  >;
}

@Injectable()
export class OrganisationRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async create(input: {
    ownerId: string;
    name: string;
    description: string;
    activities: string;
    location: string;
    website: string | null;
    businessType: string | null;
    logoKey: string | null;
  }): Promise<Organisation> {
    return this.prisma.$transaction(async (tx) => {
      const organisation = await tx.organisation.create({
        data: {
          ownerId: input.ownerId,
          name: input.name,
          description: input.description,
          activities: input.activities,
          location: input.location,
          website: input.website,
          businessType: input.businessType,
          logoKey: input.logoKey,
        },
      });
      await tx.organisationMember.create({
        data: {
          organisationId: organisation.id,
          userId: input.ownerId,
          role: "OWNER",
        },
      });
      const user = await tx.user.findUnique({
        where: { id: input.ownerId },
        select: { activeOrganisationId: true },
      });
      if (!user?.activeOrganisationId) {
        await tx.user.update({
          where: { id: input.ownerId },
          data: { activeOrganisationId: organisation.id },
        });
      }
      return organisation;
    });
  }

  async findById(id: string): Promise<OrganisationWithRelations | null> {
    return this.prisma.organisation.findFirst({
      where: { id, deletedAt: null },
      include: {
        members: {
          include: {
            user: {
              select: {
                firstName: true,
                lastName: true,
                displayName: true,
                avatarUrl: true,
                phone: true,
              },
            },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    }) as Promise<OrganisationWithRelations | null>;
  }

  async findRawById(id: string): Promise<Organisation | null> {
    return this.prisma.organisation.findFirst({
      where: { id, deletedAt: null },
    });
  }

  async activeOrganisationId(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { activeOrganisationId: true },
    });
    return user?.activeOrganisationId ?? null;
  }

  async listForUser(
    userId: string,
  ): Promise<Array<{ organisation: Organisation; role: OrganisationRole }>> {
    const rows = await this.prisma.organisationMember.findMany({
      where: {
        userId,
        organisation: { deletedAt: null },
      },
      include: { organisation: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => ({
      organisation: row.organisation,
      role: row.role,
    }));
  }

  async findMembership(
    organisationId: string,
    userId: string,
  ): Promise<OrganisationMember | null> {
    return this.prisma.organisationMember.findUnique({
      where: { organisationId_userId: { organisationId, userId } },
    });
  }

  async update(
    id: string,
    data: {
      name?: string | undefined;
      description?: string | undefined;
      activities?: string | undefined;
      location?: string | undefined;
      website?: string | null | undefined;
      businessType?: string | null | undefined;
      logoKey?: string | null | undefined;
    },
  ): Promise<Organisation> {
    return this.prisma.organisation.update({
      where: { id },
      data: definedOnly(data) as Prisma.OrganisationUpdateInput,
    });
  }

  async softDelete(id: string, now: Date): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.organisation.update({
        where: { id },
        data: { deletedAt: now },
      }),
      this.prisma.user.updateMany({
        where: { activeOrganisationId: id },
        data: { activeOrganisationId: null },
      }),
    ]);
  }

  async addMember(input: {
    organisationId: string;
    userId: string;
    role: OrganisationRole;
  }): Promise<OrganisationMember> {
    return this.prisma.organisationMember.upsert({
      where: {
        organisationId_userId: {
          organisationId: input.organisationId,
          userId: input.userId,
        },
      },
      create: input,
      update: { role: input.role },
    });
  }

  async removeMember(organisationId: string, userId: string): Promise<boolean> {
    const result = await this.prisma.organisationMember.deleteMany({
      where: { organisationId, userId, role: { not: "OWNER" } },
    });
    if (result.count > 0) {
      await this.prisma.user.updateMany({
        where: { id: userId, activeOrganisationId: organisationId },
        data: { activeOrganisationId: null },
      });
    }
    return result.count > 0;
  }

  async setActiveOrganisation(
    userId: string,
    organisationId: string | null,
  ): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { activeOrganisationId: organisationId },
    });
  }

  async getPublisherProfile(userId: string) {
    return this.prisma.publisherProfile.findUnique({
      where: { userId },
      include: {
        categories: { select: { categoryId: true } },
      },
    });
  }

  async upsertPublisherProfile(
    userId: string,
    data: {
      contactEmail: string | null;
      contactPhone: string | null;
      website: string | null;
      socialLinks: Prisma.InputJsonValue;
      legalName: string | null;
      registrationNumber: string | null;
      taxIdEncrypted: string | null;
    },
    categoryIds?: string[]  ,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.publisherProfile.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      });
      if (categoryIds !== undefined) {
        await tx.publisherProfileCategory.deleteMany({ where: { userId } });
        if (categoryIds.length) {
          await tx.publisherProfileCategory.createMany({
            data: categoryIds.map((categoryId) => ({ userId, categoryId })),
            skipDuplicates: true,
          });
        }
      }
      return profile;
    });
  }

  async countCategories(ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    return this.prisma.category.count({
      where: { id: { in: ids }, isActive: true },
    });
  }

  async getBusinessVerification(organisationId: string) {
    return this.prisma.businessVerification.findUnique({
      where: { organisationId },
    });
  }

  async upsertBusinessVerification(input: {
    organisationId: string;
    legalName: string;
    registrationNumber: string;
    taxIdEncrypted: string;
    representativeName: string;
    paymentWebsite: string;
    documentKey: string;
  }): Promise<BusinessVerification> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.businessVerification.upsert({
        where: { organisationId: input.organisationId },
        create: { ...input, status: "PENDING" },
        update: {
          legalName: input.legalName,
          registrationNumber: input.registrationNumber,
          taxIdEncrypted: input.taxIdEncrypted,
          representativeName: input.representativeName,
          paymentWebsite: input.paymentWebsite,
          documentKey: input.documentKey,
          status: "PENDING",
          rejectionReason: null,
          reviewedAt: null,
          reviewedBy: null,
          submittedAt: this.clock.now(),
        },
      });
      await tx.organisation.update({
        where: { id: input.organisationId },
        data: { verificationStatus: "PENDING" },
      });
      return row;
    });
  }

  async listBusinessVerifications(params: {
    skip: number;
    take: number;
    status?: BusinessVerificationStatus | undefined;
  }): Promise<{ items: BusinessVerification[]; total: number }> {
    const where: Prisma.BusinessVerificationWhereInput = params.status
      ? { status: params.status }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.businessVerification.findMany({
        where,
        orderBy: { submittedAt: "desc" },
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.businessVerification.count({ where }),
    ]);
    return { items, total };
  }

  async reviewBusinessVerification(input: {
    id: string;
    status: BusinessVerificationStatus;
    reviewerId: string;
    rejectionReason: string | null;
    now: Date;
  }): Promise<BusinessVerification | null> {
    const existing = await this.prisma.businessVerification.findUnique({
      where: { id: input.id },
    });
    if (!existing) return null;
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.businessVerification.updateMany({
        where: { id: input.id, status: "PENDING" },
        data: {
          status: input.status,
          reviewedBy: input.reviewerId,
          reviewedAt: input.now,
          rejectionReason: input.rejectionReason,
        },
      });
      if (!count)
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "Only pending verifications can be reviewed.",
        );
      const row = await tx.businessVerification.findUniqueOrThrow({
        where: { id: input.id },
      });
      await tx.organisation.update({
        where: { id: row.organisationId },
        data: {
          verificationStatus:
            input.status === "VERIFIED"
              ? "VERIFIED"
              : input.status === "REJECTED"
                ? "REJECTED"
                : "PENDING",
        },
      });
      return row;
    });
  }

  async listPlans(): Promise<OrganiserPlan[]> {
    return this.prisma.organiserPlan.findMany({
      where: { active: true },
      orderBy: [{ recommended: "desc" }, { priceMinor: "asc" }],
    });
  }

  async findPlan(
    id: string,
    transaction: Prisma.TransactionClient = this.prisma,
  ): Promise<OrganiserPlan | null> {
    return transaction.organiserPlan.findUnique({ where: { id } });
  }

  async createPlan(input: {
    code: string;
    name: string;
    interval: OrganiserPlanInterval;
    priceMinor: bigint;
    durationDays: number;
    postQuota: number | null;
    features: Prisma.InputJsonValue;
    recommended: boolean;
    badge: string | null;
  }): Promise<OrganiserPlan> {
    return this.prisma.organiserPlan.create({ data: input });
  }

  async updatePlan(
    id: string,
    data: Partial<{
      name: string;
      priceMinor: bigint;
      durationDays: number;
      postQuota: number | null;
      features: Prisma.InputJsonValue;
      recommended: boolean;
      badge: string | null;
      active: boolean;
    }>,
  ): Promise<OrganiserPlan> {
    return this.prisma.organiserPlan.update({ where: { id }, data });
  }

  async createSubscription(input: {
    userId: string;
    planId: string;
    paymentMethod: PaymentMethod;
    phoneNumber: string;
    amountMinor: bigint;
    currency: string;
    provider: string;
    expiresAt: Date;
  }): Promise<{ subscription: OrganiserSubscription; paymentId: string }> {
    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.organiserPlan.findUniqueOrThrow({
        where: { id: input.planId },
      });
      if (
        !plan.active ||
        plan.priceMinor !== input.amountMinor ||
        plan.currency !== input.currency
      )
        throw AppError.validation({
          plan: ["The organiser plan changed. Reload checkout before paying."],
        });
      const settings = await tx.organiserCatalogSettings.findUnique({
        where: { id: "global" },
      });
      const method =
        input.paymentMethod === "MTN_MOMO" ? "mtn_momo" : "airtel_money";
      if (
        settings &&
        (!Array.isArray(settings.paymentMethods) ||
          !settings.paymentMethods.includes(method))
      )
        throw AppError.validation({
          paymentMethod: [
            "This payment method is disabled in the organiser catalog",
          ],
        });
      const subscription = await tx.organiserSubscription.create({
        data: {
          userId: input.userId,
          planId: input.planId,
          status: "PENDING",
          planSnapshot: {
            durationDays: plan.durationDays,
            postQuota: plan.postQuota,
            interval: plan.interval,
            name: plan.name,
            priceMinor: plan.priceMinor.toString(),
            currency: plan.currency,
          },
        },
      });
      const payment = await tx.paymentIntent.create({
        data: {
          reference: nextReference("ORG"),
          userId: input.userId,
          purpose: "ORGANISER_PLAN",
          referenceId: subscription.id,
          amountMinor: input.amountMinor,
          currency: input.currency,
          paymentMethod: input.paymentMethod,
          phoneNumber: input.phoneNumber,
          provider: input.provider,
          expiresAt: input.expiresAt,
        },
      });
      const updated = await tx.organiserSubscription.update({
        where: { id: subscription.id },
        data: { paymentId: payment.id },
      });
      return { subscription: updated, paymentId: payment.id };
    });
  }

  async listSubscriptions(userId: string) {
    return this.prisma.organiserSubscription.findMany({
      where: { userId },
      include: { plan: true, payment: true },
      orderBy: { createdAt: "desc" },
    });
  }

  async listAdminSubscriptions(skip: number, take: number) {
    const [items, total] = await Promise.all([
      this.prisma.organiserSubscription.findMany({
        skip,
        take,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: {
          plan: true,
          payment: true,
          user: {
            select: { organizationName: true, displayName: true, phone: true },
          },
        },
      }),
      this.prisma.organiserSubscription.count(),
    ]);
    return { items, total };
  }

  async findSubscription(id: string) {
    return this.prisma.organiserSubscription.findUnique({
      where: { id },
      include: { plan: true, payment: true },
    });
  }

  async activateSubscription(input: {
    id: string;
    now: Date;
    actorId?: string;
  }): Promise<OrganiserSubscription | null> {
    const existing = await this.prisma.organiserSubscription.findUnique({
      where: { id: input.id },
      include: { plan: true },
    });
    if (!existing) return null;
    const terms = existing.planSnapshot as {
      durationDays?: number;
      postQuota?: number | null;
    };
    const durationDays = terms.durationDays ?? existing.plan.durationDays;
    const postQuota =
      "postQuota" in terms ? terms.postQuota! : existing.plan.postQuota;
    const startsAt = input.now;
    const expiresAt = new Date(
      startsAt.getTime() + durationDays * 24 * 60 * 60 * 1000,
    );
    return this.prisma.$transaction(async (tx) => {
      const owner = await tx.user.findUniqueOrThrow({ where: { id: existing.userId }, select: { accountType: true } });
      if (owner.accountType !== "POSTER") {
        throw AppError.forbidden("Organiser access requires an approved application.");
      }
      const { count } = await tx.organiserSubscription.updateMany({
        where: { id: input.id, status: "PENDING" },
        data: {
          status: "ACTIVE",
          startsAt,
          expiresAt,
          postsRemaining: postQuota,
        },
      });
      if (!count) {
        const current = await tx.organiserSubscription.findUnique({
          where: { id: input.id },
        });
        if (current?.status === "ACTIVE") return current;
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "Only pending subscriptions can be activated.",
        );
      }
      // Activating a new plan supersedes any other plan the same organiser is
      // already on (switch/upgrade/downgrade), rather than leaving both
      // ACTIVE. No proration: remaining time or posts on the old plan are
      // forfeited, same as a manual cancellation.
      await tx.organiserSubscription.updateMany({
        where: { userId: existing.userId, status: "ACTIVE", id: { not: input.id } },
        data: { status: "CANCELLED" },
      });
      if (existing.paymentId) {
        await tx.paymentIntent.updateMany({
          where: { id: existing.paymentId, status: { not: "SUCCEEDED" } },
          data: { status: "SUCCEEDED", paidAt: input.now },
        });
      }
      if (input.actorId) {
        await tx.auditLog.create({
          data: {
            actorId: input.actorId,
            actorRole: "admin",
            action: "organiser.subscription.activate",
            subjectType: "organiser_subscription",
            subjectId: input.id,
            changes: { paymentId: existing.paymentId },
          },
        });
      }
      await tx.user.update({
        where: { id: existing.userId },
        data: { accountType: "POSTER" },
      });
      return tx.organiserSubscription.findUniqueOrThrow({
        where: { id: input.id },
      });
    });
  }

  /**
   * Activates an organiser plan from an approved manual payment: creates and
   * activates the OrganiserSubscription in one step, with no PENDING row and
   * no PaymentIntent (a screenshot-based review never goes through the
   * gateway `createSubscription` above is built for).
   */
  async activateFromManualPayment(
    input: {
      userId: string;
      plan: OrganiserPlan;
      now: Date;
    },
    transaction?: Prisma.TransactionClient,
  ): Promise<OrganiserSubscription> {
    const startsAt = input.now;
    const expiresAt = new Date(
      startsAt.getTime() + input.plan.durationDays * 24 * 60 * 60 * 1000,
    );
    const activate = async (tx: Prisma.TransactionClient) => {
      // Buying a plan while already subscribed is a switch/upgrade, not a
      // second concurrent plan: supersede whatever was ACTIVE before. No
      // proration, matching cancelSubscription's own forfeit-on-cancel rule.
      await tx.organiserSubscription.updateMany({
        where: { userId: input.userId, status: "ACTIVE" },
        data: { status: "CANCELLED" },
      });
      const row = await tx.organiserSubscription.create({
        data: {
          userId: input.userId,
          planId: input.plan.id,
          status: "ACTIVE",
          startsAt,
          expiresAt,
          postsRemaining: input.plan.postQuota,
          planSnapshot: {
            durationDays: input.plan.durationDays,
            postQuota: input.plan.postQuota,
            interval: input.plan.interval,
            name: input.plan.name,
            priceMinor: input.plan.priceMinor.toString(),
            currency: input.plan.currency,
          },
        },
      });
      await tx.user.update({
        where: { id: input.userId },
        data: { accountType: "POSTER" },
      });
      return row;
    };
    return transaction
      ? activate(transaction)
      : this.prisma.$transaction(activate);
  }

  async cancelSubscription(id: string): Promise<OrganiserSubscription> {
    return this.prisma.organiserSubscription.update({
      where: { id },
      data: { status: "CANCELLED" },
    });
  }

  /** Called when permanently deleting an account: cancels any still-active organiser plan. */
  async cancelAllSubscriptionsForUser(
    userId: string,
    transaction: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    await transaction.organiserSubscription.updateMany({
      where: { userId, status: "ACTIVE" },
      data: { status: "CANCELLED" },
    });
  }

  /**
   * The subscription an event post would be charged against right now: the
   * most recently created ACTIVE row whose window covers `now`. Mirrors the
   * mobile app's own `activeOrganiserSubscription()` selection so the server
   * enforces the same plan the client displays.
   */
  async findActivePostableSubscription(
    userId: string,
    now: Date,
  ): Promise<OrganiserSubscription | null> {
    return this.prisma.organiserSubscription.findFirst({
      where: {
        userId,
        status: "ACTIVE",
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        ],
      },
      orderBy: { createdAt: "desc" },
    });
  }

  /** Atomically spends one post credit. Returns false if none was left (race-safe). */
  async decrementPostsRemaining(subscriptionId: string): Promise<boolean> {
    const { count } = await this.prisma.organiserSubscription.updateMany({
      where: { id: subscriptionId, postsRemaining: { gt: 0 } },
      data: { postsRemaining: { decrement: 1 } },
    });
    return count > 0;
  }

  /** Restores a post credit spent for an event that failed to publish. */
  async incrementPostsRemaining(subscriptionId: string): Promise<void> {
    await this.prisma.organiserSubscription.updateMany({
      where: { id: subscriptionId },
      data: { postsRemaining: { increment: 1 } },
    });
  }

  async eventOwnedByUser(eventId: string, userId: string) {
    return this.prisma.event.findFirst({
      where: {
        eventId,
        OR: [
          { posterId: userId },
          { organisation: { members: { some: { userId } } } },
        ],
      },
      select: { eventId: true },
    });
  }

  async createPromotion(input: {
    eventId: string;
    ownerId: string;
    placement: PromotionPlacement;
    durationDays: number;
    priceMinor: bigint | null;
  }): Promise<Promotion> {
    return this.prisma.promotion.create({
      data: { ...input, status: "REQUESTED" },
    });
  }

  async listPromotions(params: {
    userId?: string | undefined;
    skip: number;
    take: number;
    status?: PromotionStatus | undefined;
  }) {
    const where: Prisma.PromotionWhereInput = {
      ...(params.userId ? { ownerId: params.userId } : {}),
      ...(params.status ? { status: params.status } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.promotion.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { event: { select: { title: true } } },
        skip: params.skip,
        take: params.take,
      }),
      this.prisma.promotion.count({ where }),
    ]);
    return { items, total };
  }

  async reviewPromotion(input: {
    id: string;
    status: PromotionStatus;
    reviewerId: string;
    rejectionReason: string | null;
    now: Date;
  }): Promise<Promotion | null> {
    const existing = await this.prisma.promotion.findUnique({
      where: { id: input.id },
    });
    if (!existing) return null;
    const { count } = await this.prisma.promotion.updateMany({
      where: { id: input.id, status: "REQUESTED" },
      data: {
        status: input.status,
        reviewedBy: input.reviewerId,
        reviewedAt: input.now,
        rejectionReason: input.rejectionReason,
      },
    });
    if (!count)
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Only requested promotions can be reviewed.",
      );
    return this.prisma.promotion.findUnique({ where: { id: input.id } });
  }

  async activatePromotion(id: string, now: Date): Promise<Promotion | null> {
    const existing = await this.prisma.promotion.findUnique({
      where: { id },
    });
    if (!existing) return null;
    if (existing.status === "ACTIVE") return existing;
    const { count } = await this.prisma.promotion.updateMany({
      where: { id, status: "APPROVED", event: { status: "published" } },
      data: {
        status: "ACTIVE",
        startsAt: now,
        endsAt: new Date(
          now.getTime() + existing.durationDays * 24 * 60 * 60 * 1000,
        ),
      },
    });
    const current = await this.prisma.promotion.findUnique({ where: { id } });
    if (!count && current?.status !== "ACTIVE") {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Activation requires an approved promotion for a published event.",
      );
    }
    return current;
  }

  async cancelPromotion(id: string): Promise<Promotion> {
    return this.prisma.promotion.update({
      where: { id },
      data: { status: "CANCELLED" },
    });
  }

  async findPromotion(id: string): Promise<Promotion | null> {
    return this.prisma.promotion.findUnique({ where: { id } });
  }
}

function nextReference(prefix: string): string {
  return `${prefix}${randomUUID().replaceAll("-", "").slice(0, 24).toUpperCase()}`;
}

export type { PublisherProfile };

function definedOnly<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as T;
}
