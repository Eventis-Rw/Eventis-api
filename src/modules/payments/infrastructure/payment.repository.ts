import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type InstallmentPlan as PrismaInstallmentPlan,
  type PaymentIntent as PrismaPaymentIntent,
  type ServiceSubscription as PrismaServiceSubscription,
} from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import {
  FINDLOVE_SERVICE,
  PENDING_PAYMENT_STATUSES,
  subscriptionExpiry,
  type ActiveSubscription,
  type AdminPaymentIntent,
  type FindLoveAccountType,
  type InstallmentInterval,
  type InstallmentPlan,
  type PaymentIntent,
  type PaymentIntentWithPlan,
  type PaymentMethod,
  type PaymentPurposeCode,
  type PaymentStatus,
  type ServiceSubscription,
} from "../domain/payment.js";

type PaymentWithPlan = Prisma.PaymentIntentGetPayload<{
  include: { installmentPlan: true };
}>;

type AdminPaymentRow = Prisma.PaymentIntentGetPayload<{
  include: {
    installmentPlan: true;
    user: {
      select: {
        id: true;
        phone: true;
        displayName: true;
        firstName: true;
        lastName: true;
      };
    };
    organiserSubscription: { include: { plan: true } };
  };
}>;

export interface WebhookEventHistoryRecord {
  readonly id: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly eventType: string;
  readonly signatureValid: boolean;
  readonly processedAt: Date | null;
  readonly processingError: string | null;
  readonly receivedAt: Date;
}

type SubscriptionWithDetails = Prisma.ServiceSubscriptionGetPayload<{
  include: { installmentPlan: true; paymentIntent: true };
}>;

export interface ProviderWebhookEventRecord {
  readonly id: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly paymentIntentId: string | null;
  readonly processedAt: Date | null;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class PaymentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listInstallmentPlans(input: {
    accountType?: FindLoveAccountType | undefined;
    isActive?: boolean | undefined;
  }): Promise<InstallmentPlan[]> {
    const rows = await this.prisma.installmentPlan.findMany({
      where: {
        ...(input.accountType ? { accountType: input.accountType } : {}),
        ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
      },
      orderBy: [{ accountType: "asc" }, { durationDays: "asc" }],
    });
    return rows.map(toInstallmentPlanDomain);
  }

  async findInstallmentPlanById(
    id: string,
    transaction: Prisma.TransactionClient = this.prisma,
  ): Promise<InstallmentPlan | null> {
    const row = await transaction.installmentPlan.findUnique({ where: { id } });
    return row ? toInstallmentPlanDomain(row) : null;
  }

  async createInstallmentPlan(input: {
    accountType: FindLoveAccountType;
    interval: InstallmentInterval;
    durationDays: number;
    priceMinor: bigint;
    isActive: boolean;
  }): Promise<InstallmentPlan> {
    const row = await this.prisma.installmentPlan.create({
      data: {
        accountType: input.accountType,
        interval: input.interval,
        durationDays: input.durationDays,
        priceMinor: input.priceMinor,
        isActive: input.isActive,
      },
    });
    return toInstallmentPlanDomain(row);
  }

  async updateInstallmentPlan(
    id: string,
    input: {
      interval?: InstallmentInterval | undefined;
      durationDays?: number | undefined;
      priceMinor?: bigint | undefined;
      isActive?: boolean | undefined;
    },
  ): Promise<InstallmentPlan> {
    const data: Prisma.InstallmentPlanUpdateInput = {};
    if (input.interval !== undefined) data.interval = input.interval;
    if (input.durationDays !== undefined)
      data.durationDays = input.durationDays;
    if (input.priceMinor !== undefined) data.priceMinor = input.priceMinor;
    if (input.isActive !== undefined) data.isActive = input.isActive;

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.installmentPlan.update({ where: { id }, data });
      await tx.findLoveAdminSettings.update({
        where: { id: "global" },
        data: { revision: { increment: 1 } },
      });
      return updated;
    });
    return toInstallmentPlanDomain(row);
  }

  async nextPaymentReference(): Promise<string> {
    const rows = await this.prisma.$queryRaw<Array<{ value: string }>>`
      SELECT nextval('payment_reference_seq')::text AS value
    `;
    const value = rows[0]?.value;
    if (!value) throw new Error("Payment reference sequence is unavailable");
    return `PAY-${value}`;
  }

  async createPaymentIntent(input: {
    reference: string;
    userId: string;
    installmentPlanId: string;
    accountType: FindLoveAccountType;
    amountMinor: bigint;
    currency: string;
    paymentMethod: PaymentMethod;
    phoneNumber: string;
    provider: string;
    idempotencyKey: string | null;
    expiresAt: Date;
  }): Promise<PaymentIntentWithPlan> {
    return this.prisma.$transaction(async (tx) => {
      const quotedPlan = await tx.installmentPlan.findUniqueOrThrow({
        where: { id: input.installmentPlanId },
      });
      if (
        !quotedPlan.isActive ||
        quotedPlan.priceMinor !== input.amountMinor ||
        quotedPlan.currency !== input.currency ||
        quotedPlan.accountType !== input.accountType
      )
        throw AppError.validation({
          installment_id: [
            "The membership plan changed. Reload checkout before paying.",
          ],
        });
      if (input.amountMinor <= 0n || input.amountMinor > 1_000_000_000n)
        throw AppError.validation({
          amount: ["Membership amount is outside the supported range"],
        });
      // eslint-disable-next-line no-restricted-syntax -- Exact RWF integer conversion is bounded to 1e9 above.
      const price = Number(input.amountMinor); // money-guard: exact positive RWF integer bounded to 1e9 above
      const settings = await tx.findLoveAdminSettings.findUniqueOrThrow({
        where: { id: "global" },
      });
      const periods = {
        WEEKLY: "week",
        MONTHLY: "month",
        YEARLY: "year",
      } as const;
      const quote = {
        plan: {
          id: `findlove_${quotedPlan.accountType.toLowerCase()}_${periods[quotedPlan.interval]}`,
          tier: quotedPlan.accountType.toLowerCase(),
          period: periods[quotedPlan.interval],
          price,
          days: quotedPlan.durationDays,
          active: true,
        },
        permissions: settings.permissions,
      };
      const row = await tx.paymentIntent.create({
        data: {
          planSnapshot: quote,
          reference: input.reference,
          userId: input.userId,
          purpose: "FINDLOVE",
          installmentPlanId: input.installmentPlanId,
          accountType: input.accountType,
          amountMinor: input.amountMinor,
          currency: input.currency,
          paymentMethod: input.paymentMethod,
          phoneNumber: input.phoneNumber,
          provider: input.provider,
          idempotencyKey: input.idempotencyKey,
          expiresAt: input.expiresAt,
        },
        include: { installmentPlan: true },
      });
      return toPaymentWithPlanDomain(row);
    });
  }

  async findPaymentById(id: string): Promise<PaymentIntentWithPlan | null> {
    const row = await this.prisma.paymentIntent.findUnique({
      where: { id },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  /**
   * Creates a PaymentIntent for a purpose other than FINDLOVE. The intent is
   * not tied to a FindLove installment plan; the owning business module is
   * recorded through `purpose` + `referenceId`.
   */
  async createCollectionIntent(input: {
    reference: string;
    userId: string;
    purpose: PaymentPurposeCode;
    referenceId: string | null;
    amountMinor: bigint;
    currency: string;
    paymentMethod: PaymentMethod;
    phoneNumber: string;
    provider: string;
    idempotencyKey: string | null;
    expiresAt: Date;
  }): Promise<PaymentIntentWithPlan> {
    const row = await this.prisma.paymentIntent.create({
      data: {
        reference: input.reference,
        userId: input.userId,
        purpose: input.purpose,
        referenceId: input.referenceId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        paymentMethod: input.paymentMethod,
        phoneNumber: input.phoneNumber,
        provider: input.provider,
        idempotencyKey: input.idempotencyKey,
        expiresAt: input.expiresAt,
      },
      include: { installmentPlan: true },
    });
    return toPaymentWithPlanDomain(row);
  }

  async findReusablePendingCollection(input: {
    userId: string;
    purpose: PaymentPurposeCode;
    referenceId: string;
    paymentMethod: PaymentMethod;
    since: Date;
    now: Date;
  }): Promise<PaymentIntentWithPlan | null> {
    const row = await this.prisma.paymentIntent.findFirst({
      where: {
        userId: input.userId,
        purpose: input.purpose,
        referenceId: input.referenceId,
        paymentMethod: input.paymentMethod,
        status: { in: [...PENDING_PAYMENT_STATUSES] },
        createdAt: { gte: input.since },
        expiresAt: { gt: input.now },
      },
      orderBy: { createdAt: "desc" },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  async findPaymentByIdentifier(
    identifier: string,
  ): Promise<PaymentIntentWithPlan | null> {
    if (UUID_REGEX.test(identifier)) return this.findPaymentById(identifier);
    const row = await this.prisma.paymentIntent.findUnique({
      where: { reference: identifier },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  async findUserContact(
    userId: string,
  ): Promise<{ email: string | null; displayName: string | null } | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, displayName: true },
    });
  }

  /** In-app notification (the member's notification inbox, GET /me/notifications) —
   * separate from, and in addition to, the email sent alongside it. createMany with
   * skipDuplicates makes this safe against a duplicate webhook delivery or a retried
   * activation calling it again with the same dedupeKey: the unique
   * (userId, dedupeKey) constraint silently drops the repeat instead of throwing. */
  async createNotification(input: {
    userId: string;
    category: "ORGANIZERS" | "FINDLOVE";
    type: string;
    title: string;
    body: string;
    dedupeKey: string;
  }): Promise<void> {
    await this.prisma.notification.createMany({ data: [input], skipDuplicates: true });
  }

  async findPaymentByProviderTransactionId(
    providerTransactionId: string,
  ): Promise<PaymentIntentWithPlan | null> {
    const row = await this.prisma.paymentIntent.findFirst({
      where: { providerTransactionId },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  async findPaymentByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<PaymentIntentWithPlan | null> {
    const row = await this.prisma.paymentIntent.findFirst({
      where: { userId, idempotencyKey },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  async findReusablePendingPayment(input: {
    userId: string;
    installmentPlanId: string;
    paymentMethod: PaymentMethod;
    since: Date;
    now: Date;
  }): Promise<PaymentIntentWithPlan | null> {
    const row = await this.prisma.paymentIntent.findFirst({
      where: {
        userId: input.userId,
        provider: { not: "admin_recorded" },
        installmentPlanId: input.installmentPlanId,
        paymentMethod: input.paymentMethod,
        status: { in: [...PENDING_PAYMENT_STATUSES] },
        createdAt: { gte: input.since },
        expiresAt: { gt: input.now },
      },
      orderBy: { createdAt: "desc" },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  /** The user's own most recent still-in-flight payment for a purpose, regardless of
   * which plan/installment it was for — lets a checkout screen show "you already have
   * a payment pending" instead of silently letting the user start another one. */
  async findPendingPaymentForUser(input: {
    userId: string;
    purpose: PaymentPurposeCode;
    now: Date;
  }): Promise<PaymentIntentWithPlan | null> {
    const row = await this.prisma.paymentIntent.findFirst({
      where: {
        userId: input.userId,
        purpose: input.purpose,
        provider: { not: "admin_recorded" },
        status: { in: [...PENDING_PAYMENT_STATUSES] },
        expiresAt: { gt: input.now },
      },
      orderBy: { createdAt: "desc" },
      include: { installmentPlan: true },
    });
    return row ? toPaymentWithPlanDomain(row) : null;
  }

  async updatePaymentIntent(
    id: string,
    input: {
      status?: PaymentStatus | undefined;
      providerTransactionId?: string | null | undefined;
      failureReason?: string | null | undefined;
      providerRequestedAt?: Date | null | undefined;
      paidAt?: Date | null | undefined;
    },
  ): Promise<PaymentIntentWithPlan> {
    const data: Prisma.PaymentIntentUpdateInput = {};
    if (input.status !== undefined) data.status = input.status;
    if (input.providerTransactionId !== undefined) {
      data.providerTransactionId = input.providerTransactionId;
    }
    if (input.failureReason !== undefined)
      data.failureReason = input.failureReason;
    if (input.providerRequestedAt !== undefined) {
      data.providerRequestedAt = input.providerRequestedAt;
    }
    if (input.paidAt !== undefined) data.paidAt = input.paidAt;

    const row = await this.prisma.paymentIntent.update({
      where: { id },
      data,
      include: { installmentPlan: true },
    });
    return toPaymentWithPlanDomain(row);
  }

  async recordWebhookEvent(input: {
    provider: string;
    providerEventId: string;
    paymentIntentId: string | null;
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<{ event: ProviderWebhookEventRecord; duplicate: boolean }> {
    try {
      const row = await this.prisma.providerWebhookEvent.create({
        data: {
          provider: input.provider,
          providerEventId: input.providerEventId,
          paymentIntentId: input.paymentIntentId,
          eventType: input.eventType,
          payload: input.payload as Prisma.InputJsonValue,
          signatureValid: true,
        },
      });
      return { event: toWebhookEventDomain(row), duplicate: false };
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const row = await this.prisma.providerWebhookEvent.findUnique({
        where: {
          provider_providerEventId: {
            provider: input.provider,
            providerEventId: input.providerEventId,
          },
        },
      });
      if (!row) throw error;
      return { event: toWebhookEventDomain(row), duplicate: true };
    }
  }

  async markWebhookEventProcessed(
    id: string,
    input: {
      paymentIntentId?: string | undefined;
      processedAt: Date | null;
      error?: string | undefined;
    },
  ): Promise<void> {
    await this.prisma.providerWebhookEvent.update({
      where: { id },
      data: {
        ...(input.paymentIntentId
          ? { paymentIntentId: input.paymentIntentId }
          : {}),
        processedAt: input.processedAt,
        processingError: input.error ?? null,
      },
    });
  }

  async activateSubscription(input: {
    userId: string;
    payment: PaymentIntent;
    plan: InstallmentPlan;
    now: Date;
  }): Promise<{ subscription: ServiceSubscription; created: boolean }> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const intent = await tx.paymentIntent.findUniqueOrThrow({
          where: { id: input.payment.id },
        });
        const quote = intent.planSnapshot as {
          plan?: { days: number; tier: string };
          permissions?: Prisma.InputJsonValue;
        } | null;
        const existing = await tx.serviceSubscription.findUnique({
          where: { paymentIntentId: input.payment.id },
        });
        if (existing) {
          await tx.paymentIntent.update({
            where: { id: input.payment.id },
            data: {
              status: "SUCCEEDED",
              paidAt: input.payment.paidAt ?? input.now,
              failureReason: null,
            },
          });
          return { subscription: toSubscriptionDomain(existing), created: false };
        }

        const current = await tx.serviceSubscription.findFirst({
          where: {
            userId: input.userId,
            service: FINDLOVE_SERVICE,
            revokedAt: null,
            startsAt: { lte: input.now },
            expiresAt: { gt: input.now },
          },
          orderBy: { expiresAt: "desc" },
        });
        const expiresAt = subscriptionExpiry(
          input.now,
          quote?.plan?.days ?? input.plan.durationDays,
          current?.expiresAt ?? null,
        );
        const created = await tx.serviceSubscription.create({
          data: {
            userId: input.userId,
            service: FINDLOVE_SERVICE,
            accountType: input.plan.accountType,
            installmentPlanId: input.plan.id,
            paymentIntentId: input.payment.id,
            expiresAt,
            startsAt: input.now,
            priceMinor: intent.amountMinor,
            ...(current?.permissionsSnapshot &&
            current.accountType === input.plan.accountType
              ? { permissionsSnapshot: current.permissionsSnapshot }
              : quote?.permissions
                ? { permissionsSnapshot: quote.permissions }
                : {}),
          },
        });
        await tx.paymentIntent.update({
          where: { id: input.payment.id },
          data: {
            status: "SUCCEEDED",
            paidAt: input.payment.paidAt ?? input.now,
            failureReason: null,
          },
        });
        return { subscription: toSubscriptionDomain(created), created: true };
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      const existing = await this.prisma.serviceSubscription.findUnique({
        where: { paymentIntentId: input.payment.id },
      });
      if (!existing) throw error;
      return { subscription: toSubscriptionDomain(existing), created: false };
    }
  }

  /**
   * Activates FindLove from an approved manual payment: no PaymentIntent row
   * involved (that table models an automated gateway round trip, which a
   * screenshot-based review never goes through), just the same subscription
   * creation `activateSubscription` above would do.
   */
  async activateFindLoveFromManualPayment(
    input: {
      userId: string;
      plan: InstallmentPlan;
      now: Date;
    },
    transaction?: Prisma.TransactionClient,
  ): Promise<ServiceSubscription> {
    const activate = async (tx: Prisma.TransactionClient) => {
      const current = await tx.serviceSubscription.findFirst({
        where: {
          userId: input.userId,
          service: FINDLOVE_SERVICE,
          revokedAt: null,
          startsAt: { lte: input.now },
          expiresAt: { gt: input.now },
        },
        orderBy: { expiresAt: "desc" },
      });
      const expiresAt = subscriptionExpiry(
        input.now,
        input.plan.durationDays,
        current?.expiresAt ?? null,
      );
      const created = await tx.serviceSubscription.create({
        data: {
          userId: input.userId,
          service: FINDLOVE_SERVICE,
          accountType: input.plan.accountType,
          installmentPlanId: input.plan.id,
          expiresAt,
          startsAt: input.now,
          priceMinor: input.plan.priceMinor,
          ...(current?.permissionsSnapshot &&
          current.accountType === input.plan.accountType
            ? { permissionsSnapshot: current.permissionsSnapshot }
            : {}),
        },
      });
      return toSubscriptionDomain(created);
    };
    return transaction
      ? activate(transaction)
      : this.prisma.$transaction(activate);
  }

  async findActiveSubscription(
    userId: string,
    now: Date,
  ): Promise<ActiveSubscription | null> {
    const row = await this.prisma.serviceSubscription.findFirst({
      where: {
        userId,
        service: FINDLOVE_SERVICE,
        revokedAt: null,
        startsAt: { lte: now },
        user: { status: "ACTIVE" },
        expiresAt: { gt: now },
      },
      orderBy: { expiresAt: "desc" },
      include: { installmentPlan: true, paymentIntent: true },
    });
    return row ? toActiveSubscriptionDomain(row) : null;
  }

  /**
   * The member's most recent FindLove subscription that has already ended (not revoked).
   * Lets the membership screen say which plan ran out and when, so renewing it is one tap.
   */
  async findLatestEndedSubscription(
    userId: string,
    now: Date,
  ): Promise<ActiveSubscription | null> {
    const row = await this.prisma.serviceSubscription.findFirst({
      where: {
        userId,
        service: FINDLOVE_SERVICE,
        revokedAt: null,
        expiresAt: { lte: now },
      },
      orderBy: { expiresAt: "desc" },
      include: { installmentPlan: true, paymentIntent: true },
    });
    return row ? toActiveSubscriptionDomain(row) : null;
  }

  async listPayments(input: {
    page: number;
    limit: number;
    statuses?: PaymentStatus[] | undefined;
    accountType?: FindLoveAccountType | undefined;
    paymentMethod?: PaymentMethod | undefined;
    purposes?: PaymentPurposeCode[] | undefined;
  }): Promise<{ items: AdminPaymentIntent[]; total: number }> {
    const where: Prisma.PaymentIntentWhereInput = {
      ...(input.statuses ? { status: { in: input.statuses } } : {}),
      ...(input.accountType ? { accountType: input.accountType } : {}),
      ...(input.paymentMethod ? { paymentMethod: input.paymentMethod } : {}),
      ...(input.purposes ? { purpose: { in: input.purposes } } : {}),
    };
    const skip = (input.page - 1) * input.limit;
    const [rows, total] = await Promise.all([
      this.prisma.paymentIntent.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: input.limit,
        include: {
          installmentPlan: true,
          user: {
            select: {
              id: true,
              phone: true,
              displayName: true,
              firstName: true,
              lastName: true,
            },
          },
          organiserSubscription: { include: { plan: true } },
        },
      }),
      this.prisma.paymentIntent.count({ where }),
    ]);
    return { items: rows.map(toAdminPaymentDomain), total };
  }

  /** Stale, provider-confirmable automatic payments for the reconciliation sweep —
   * scoped to the subscriptions Paypack app only (the feature this sweep owns). */
  async findStalePendingPayments(
    provider: string,
    cutoff: Date,
    limit: number,
  ): Promise<PaymentIntentWithPlan[]> {
    const rows = await this.prisma.paymentIntent.findMany({
      where: {
        provider,
        status: { in: [...PENDING_PAYMENT_STATUSES] },
        providerTransactionId: { not: null },
        createdAt: { lt: cutoff },
      },
      orderBy: { createdAt: "asc" },
      take: limit,
      include: { installmentPlan: true },
    });
    return rows.map(toPaymentWithPlanDomain);
  }

  /**
   * True if any already-processed webhook event on file for this payment reported a
   * successful cash-in — the ground truth our own system already recorded, independent
   * of whether a fresh live call to Paypack's find-by-ref endpoint can still see a
   * usable status for it. That endpoint has been observed to stop returning a `status`
   * field at all for an older/already-settled transaction, which a naive live recheck
   * would otherwise misread as "still pending" and even flip to EXPIRED — clobbering a
   * payment the webhook already confirmed succeeded. Checked first, before any live
   * provider call, so a recheck never contradicts our own recorded webhook history.
   */
  async hasSuccessfulWebhookEvent(paymentIntentId: string): Promise<boolean> {
    const rows = await this.prisma.providerWebhookEvent.findMany({
      where: { paymentIntentId, processedAt: { not: null } },
      select: { payload: true },
    });
    return rows.some((row) => {
      const payload = row.payload as { data?: { status?: string; kind?: string } } | null;
      const status = payload?.data?.status;
      return payload?.data?.kind === "CASHIN" && (status === "successful" || status === "success");
    });
  }

  async findWebhookEventsForPayment(
    paymentIntentId: string,
  ): Promise<WebhookEventHistoryRecord[]> {
    const rows = await this.prisma.providerWebhookEvent.findMany({
      where: { paymentIntentId },
      orderBy: { receivedAt: "desc" },
    });
    return rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      providerEventId: row.providerEventId,
      eventType: row.eventType,
      signatureValid: row.signatureValid,
      processedAt: row.processedAt,
      processingError: row.processingError,
      receivedAt: row.receivedAt,
    }));
  }

  async auditLog(data: {
    actorId: string | null;
    actorRole?: string;
    action: string;
    subjectType: "PaymentIntent";
    subjectId: string;
    changes: Prisma.InputJsonValue;
  }): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: data.actorId,
        actorRole: data.actorRole ?? "system",
        action: data.action,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        changes: data.changes,
      },
    });
  }
}

function toInstallmentPlanDomain(row: PrismaInstallmentPlan): InstallmentPlan {
  return {
    id: row.id,
    accountType: row.accountType,
    interval: row.interval,
    durationDays: row.durationDays,
    priceMinor: row.priceMinor,
    currency: row.currency,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPaymentDomain(row: PrismaPaymentIntent): PaymentIntent {
  return {
    id: row.id,
    reference: row.reference,
    userId: row.userId,
    purpose: row.purpose,
    referenceId: row.referenceId,
    installmentPlanId: row.installmentPlanId,
    accountType: row.accountType,
    amountMinor: row.amountMinor,
    currency: row.currency,
    paymentMethod: row.paymentMethod,
    phoneNumber: row.phoneNumber,
    status: row.status,
    provider: row.provider,
    providerTransactionId: row.providerTransactionId,
    failureReason: row.failureReason,
    idempotencyKey: row.idempotencyKey,
    expiresAt: row.expiresAt,
    providerRequestedAt: row.providerRequestedAt,
    paidAt: row.paidAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPaymentWithPlanDomain(row: PaymentWithPlan): PaymentIntentWithPlan {
  return {
    ...toPaymentDomain(row),
    plan: row.installmentPlan
      ? toInstallmentPlanDomain(row.installmentPlan)
      : null,
  };
}

function toAdminPaymentDomain(row: AdminPaymentRow): AdminPaymentIntent {
  return {
    ...toPaymentDomain(row),
    plan: row.installmentPlan
      ? toInstallmentPlanDomain(row.installmentPlan)
      : null,
    organiserPlanName: row.organiserSubscription?.plan.name ?? null,
    user: {
      id: row.user.id,
      phone: row.user.phone ?? "",
      displayName: row.user.displayName,
      firstName: row.user.firstName,
      lastName: row.user.lastName,
    },
  };
}

function toSubscriptionDomain(
  row: PrismaServiceSubscription,
): ServiceSubscription {
  return {
    id: row.id,
    userId: row.userId,
    service: row.service,
    accountType: row.accountType,
    installmentPlanId: row.installmentPlanId,
    paymentIntentId: row.paymentIntentId,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

function toActiveSubscriptionDomain(
  row: SubscriptionWithDetails,
): ActiveSubscription {
  return {
    ...toSubscriptionDomain(row),
    plan: row.installmentPlan
      ? toInstallmentPlanDomain(row.installmentPlan)
      : null,
    payment: row.paymentIntent ? toPaymentDomain(row.paymentIntent) : null,
  };
}

function toWebhookEventDomain(row: {
  id: string;
  provider: string;
  providerEventId: string;
  paymentIntentId: string | null;
  processedAt: Date | null;
}): ProviderWebhookEventRecord {
  return {
    id: row.id,
    provider: row.provider,
    providerEventId: row.providerEventId,
    paymentIntentId: row.paymentIntentId,
    processedAt: row.processedAt,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}
