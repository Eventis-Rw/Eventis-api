import { Injectable, Logger } from "@nestjs/common";
import type {
  BusinessVerificationStatus,
  OrganisationRole,
  OrganiserPlanInterval,
  PaymentMethod,
  PromotionPlacement,
  PromotionStatus,
  Prisma,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import {
  normalizeRwandaPhone,
  PhoneNormalizationError,
} from "../../identity/domain/phone.js";
import { PaymentModeService } from "../../payment-mode/index.js";
import { PAYMENT_REUSE_WINDOW_MINUTES } from "../../payments/domain/payment.js";
import { buildAutomaticPaymentFailedEmail, buildPaymentApprovedEmail } from "../../payments/emails/payment-emails.js";
import { OrganisationRepository } from "../infrastructure/organisation.repository.js";
import { SensitiveDataCipher } from "../infrastructure/sensitive-data.cipher.js";
import {
  toBusinessVerification,
  toOrganisationDetail,
  toOrganisationSummary,
  toPlanResponse,
  toPromotionResponse,
  toPublisherProfile,
  toSubscriptionResponse,
} from "../mappers/organisation.mapper.js";

export interface OrganisationInput {
  name: string;
  description: string;
  activities: string;
  location: string;
  website?: string | null | undefined;
  businessType?: string | null | undefined;
  logoKey?: string | null | undefined;
}

@Injectable()
export class OrganisationsService {
  private readonly logger = new Logger(OrganisationsService.name);

  constructor(
    private readonly organisations: OrganisationRepository,
    private readonly cipher: SensitiveDataCipher,
    private readonly clock: Clock,
    private readonly paymentModes: PaymentModeService,
    private readonly paypackProvider: PaypackSubscriptionsPaymentProvider,
    private readonly emails: EmailService,
  ) {}

  /** Called when permanently deleting an account. */
  async cancelAllSubscriptionsForUser(userId: string): Promise<void> {
    await this.organisations.cancelAllSubscriptionsForUser(userId);
  }

  async create(ownerId: string, input: OrganisationInput) {
    const organisation = await this.organisations.create({
      ownerId,
      name: input.name.trim(),
      description: input.description.trim(),
      activities: input.activities.trim(),
      location: input.location.trim(),
      website: input.website?.trim() || null,
      businessType: input.businessType?.trim() || null,
      logoKey: input.logoKey?.trim() || null,
    });
    return toOrganisationSummary(organisation);
  }

  async listMine(userId: string) {
    const [rows, activeOrganisationId] = await Promise.all([
      this.organisations.listForUser(userId),
      this.organisations.activeOrganisationId(userId),
    ]);
    return {
      activeOrganisationId,
      items: rows.map((row) => ({
        ...toOrganisationSummary(row.organisation),
        role: row.role,
      })),
    };
  }

  async get(organisationId: string) {
    const row = await this.organisations.findById(organisationId);
    if (!row) throw AppError.notFound("That organisation");
    return toOrganisationDetail(row);
  }

  async update(
    userId: string,
    organisationId: string,
    input: {
      name?: string | undefined;
      description?: string | undefined;
      activities?: string | undefined;
      location?: string | undefined;
      website?: string | null | undefined;
      businessType?: string | null | undefined;
      logoKey?: string | null | undefined;
    },
  ) {
    await this.requireRole(organisationId, userId, ["OWNER", "ADMIN"]);
    const organisation = await this.organisations.update(organisationId, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined
        ? { description: input.description.trim() }
        : {}),
      ...(input.activities !== undefined
        ? { activities: input.activities.trim() }
        : {}),
      ...(input.location !== undefined
        ? { location: input.location.trim() }
        : {}),
      ...(input.website !== undefined
        ? { website: input.website?.trim() || null }
        : {}),
      ...(input.businessType !== undefined
        ? { businessType: input.businessType?.trim() || null }
        : {}),
      ...(input.logoKey !== undefined
        ? { logoKey: input.logoKey?.trim() || null }
        : {}),
    });
    return toOrganisationSummary(organisation);
  }

  async remove(userId: string, organisationId: string) {
    const role = await this.requireRole(organisationId, userId, ["OWNER"]);
    if (role.role !== "OWNER") {
      throw AppError.forbidden("Only the organisation owner can delete it");
    }
    await this.organisations.softDelete(organisationId, this.clock.now());
    return { id: organisationId, deleted: true };
  }

  async addMember(
    userId: string,
    organisationId: string,
    input: { userId: string; role: OrganisationRole },
  ) {
    await this.requireRole(organisationId, userId, ["OWNER", "ADMIN"]);
    if (input.role === "OWNER") {
      throw AppError.validation({
        role: ["Use ownership transfer instead of adding another owner"],
      });
    }
    const member = await this.organisations.addMember({
      organisationId,
      userId: input.userId,
      role: input.role,
    });
    return {
      organisationId,
      userId: member.userId,
      role: member.role,
      joinedAt: member.createdAt.toISOString(),
    };
  }

  async removeMember(
    userId: string,
    organisationId: string,
    memberUserId: string,
  ) {
    const actor = await this.requireRole(organisationId, userId, [
      "OWNER",
      "ADMIN",
    ]);
    if (memberUserId === actor.userId) {
      throw AppError.validation({
        userId: ["You cannot remove your own membership"],
      });
    }
    const removed = await this.organisations.removeMember(
      organisationId,
      memberUserId,
    );
    if (!removed) throw AppError.notFound("That organisation member");
    return { removed: true };
  }

  async setActiveOrganisation(userId: string, organisationId: string | null) {
    if (organisationId) {
      await this.requireMembership(organisationId, userId);
    }
    await this.organisations.setActiveOrganisation(userId, organisationId);
    return { activeOrganisationId: organisationId };
  }

  async getPublisherProfile(userId: string) {
    const profile = await this.organisations.getPublisherProfile(userId);
    return toPublisherProfile(
      profile,
      profile?.taxIdEncrypted
        ? this.cipher.decrypt(profile.taxIdEncrypted).slice(-4)
        : null,
    );
  }

  async updatePublisherProfile(
    userId: string,
    input: {
      contactEmail?: string | null | undefined;
      contactPhone?: string | null | undefined;
      website?: string | null | undefined;
      socialLinks?: Record<string, string> | undefined;
      legalName?: string | null | undefined;
      registrationNumber?: string | null | undefined;
      taxId?: string | null | undefined;
      categoryIds?: string[] | undefined;
    },
  ) {
    if (input.categoryIds !== undefined) {
      if (input.categoryIds.length > 5) {
        throw AppError.validation({
          categoryIds: ["Choose no more than 5 categories"],
        });
      }
      const count = await this.organisations.countCategories(input.categoryIds);
      if (count !== new Set(input.categoryIds).size) {
        throw AppError.validation({
          categoryIds: ["One or more categories do not exist"],
        });
      }
    }
    if (input.taxId != null && !/^\d{9}$/.test(input.taxId)) {
      throw AppError.validation({
        taxId: ["Tax ID must be 9 digits"],
      });
    }
    const current = await this.organisations.getPublisherProfile(userId);
    await this.organisations.upsertPublisherProfile(
      userId,
      {
        contactEmail:
          input.contactEmail === undefined
            ? (current?.contactEmail ?? null)
            : input.contactEmail?.trim() || null,
        contactPhone:
          input.contactPhone === undefined
            ? (current?.contactPhone ?? null)
            : normalizeOptionalPhone(input.contactPhone),
        website:
          input.website === undefined
            ? (current?.website ?? null)
            : input.website?.trim() || null,
        socialLinks:
          input.socialLinks === undefined
            ? ((current?.socialLinks as Prisma.InputJsonValue) ?? {})
            : input.socialLinks,
        legalName:
          input.legalName === undefined
            ? (current?.legalName ?? null)
            : input.legalName?.trim() || null,
        registrationNumber:
          input.registrationNumber === undefined
            ? (current?.registrationNumber ?? null)
            : input.registrationNumber?.trim() || null,
        taxIdEncrypted:
          input.taxId === undefined
            ? (current?.taxIdEncrypted ?? null)
            : input.taxId
              ? this.cipher.encrypt(input.taxId)
              : null,
      },
      input.categoryIds,
    );
    return this.getPublisherProfile(userId);
  }

  async submitBusinessVerification(
    userId: string,
    organisationId: string,
    input: {
      legalName: string;
      registrationNumber: string;
      taxId: string;
      representativeName: string;
      paymentWebsite: string;
      documentKey: string;
    },
  ) {
    await this.requireRole(organisationId, userId, ["OWNER", "ADMIN"]);
    if (!/^\d{9}$/.test(input.taxId)) {
      throw AppError.validation({ taxId: ["Tax ID must be 9 digits"] });
    }
    const row = await this.organisations.upsertBusinessVerification({
      organisationId,
      legalName: input.legalName.trim(),
      registrationNumber: input.registrationNumber.trim(),
      taxIdEncrypted: this.cipher.encrypt(input.taxId),
      representativeName: input.representativeName.trim(),
      paymentWebsite: input.paymentWebsite.trim(),
      documentKey: input.documentKey.trim(),
    });
    return toBusinessVerification(row);
  }

  async getBusinessVerification(userId: string, organisationId: string) {
    await this.requireMembership(organisationId, userId);
    return toBusinessVerification(
      await this.organisations.getBusinessVerification(organisationId),
    );
  }

  async listBusinessVerifications(input: {
    page: number;
    limit: number;
    status?: BusinessVerificationStatus | undefined;
  }) {
    const { items, total } = await this.organisations.listBusinessVerifications(
      {
        skip: (input.page - 1) * input.limit,
        take: input.limit,
        status: input.status,
      },
    );
    return {
      items: items.map(toBusinessVerification),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async reviewBusinessVerification(
    adminUserId: string,
    id: string,
    input: {
      status: BusinessVerificationStatus;
      rejectionReason?: string | null | undefined;
    },
  ) {
    if (input.status === "REJECTED" && !input.rejectionReason?.trim()) {
      throw AppError.validation({
        rejectionReason: ["Explain why the verification was rejected"],
      });
    }
    const row = await this.organisations.reviewBusinessVerification({
      id,
      status: input.status,
      reviewerId: adminUserId,
      rejectionReason:
        input.status === "REJECTED"
          ? (input.rejectionReason?.trim() ?? null)
          : null,
      now: this.clock.now(),
    });
    if (!row) throw AppError.notFound("That business verification");
    return toBusinessVerification(row);
  }

  private resolvePlanVatRate(
    planVatRatePercent: number | null | undefined,
    catalogVat: { enabled: boolean; ratePercent: number },
  ): number {
    if (typeof planVatRatePercent === "number" && planVatRatePercent > 0) {
      return planVatRatePercent;
    }
    return catalogVat.enabled && catalogVat.ratePercent > 0
      ? catalogVat.ratePercent
      : 0;
  }

  private computeVatMinor(subtotalMinor: bigint, vatRatePercent: number): bigint {
    if (vatRatePercent <= 0) return 0n;
    return BigInt(Math.round((Number(subtotalMinor) * vatRatePercent) / 100));
  }

  async listPlans() {
    const [plans, vat] = await Promise.all([
      this.organisations.listPlans(),
      this.organisations.getCatalogVat(),
    ]);
    return {
      vat: { enabled: vat.enabled, ratePercent: vat.ratePercent },
      items: plans.map((plan) => {
        const base = toPlanResponse(plan);
        const rate = this.resolvePlanVatRate(plan.vatRatePercent, vat);
        const vatAmountMinor = this.computeVatMinor(plan.priceMinor, rate);
        const totalMinor = plan.priceMinor + vatAmountMinor;
        return {
          ...base,
          subtotalMinor: plan.priceMinor.toString(),
          vatRatePercent: rate,
          vatAmountMinor: vatAmountMinor.toString(),
          totalMinor: totalMinor.toString(),
        };
      }),
    };
  }

  async createPlan(input: {
    code: string;
    name: string;
    interval: OrganiserPlanInterval;
    priceMinor: bigint;
    durationDays: number;
    postQuota?: number | null | undefined;
    features?: Prisma.InputJsonValue | undefined;
    recommended?: boolean | undefined;
    badge?: string | null | undefined;
  }) {
    const plan = await this.organisations.createPlan({
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      interval: input.interval,
      priceMinor: input.priceMinor,
      durationDays: input.durationDays,
      postQuota: input.postQuota ?? null,
      features: input.features ?? [],
      recommended: input.recommended ?? false,
      badge: input.badge?.trim() || null,
    });
    return toPlanResponse(plan);
  }

  async updatePlan(
    id: string,
    input: {
      name?: string | undefined;
      priceMinor?: bigint | undefined;
      durationDays?: number | undefined;
      postQuota?: number | null | undefined;
      features?: Prisma.InputJsonValue | undefined;
      recommended?: boolean | undefined;
      badge?: string | null | undefined;
      active?: boolean | undefined;
    },
  ) {
    const plan = await this.organisations.updatePlan(id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.priceMinor !== undefined
        ? { priceMinor: input.priceMinor }
        : {}),
      ...(input.durationDays !== undefined
        ? { durationDays: input.durationDays }
        : {}),
      ...(input.postQuota !== undefined ? { postQuota: input.postQuota } : {}),
      ...(input.features !== undefined ? { features: input.features } : {}),
      ...(input.recommended !== undefined
        ? { recommended: input.recommended }
        : {}),
      ...(input.badge !== undefined
        ? { badge: input.badge?.trim() || null }
        : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    });
    return toPlanResponse(plan);
  }

  async listSubscriptions(userId: string) {
    const rows = await this.organisations.listSubscriptions(userId);
    return { items: rows.map(toSubscriptionResponse) };
  }

  async createSubscription(
    userId: string,
    input: {
      planId: string;
      paymentMethod: PaymentMethod;
      phoneNumber: string;
    },
  ) {
    const plan = await this.organisations.findPlan(input.planId);
    if (!plan || !plan.active) {
      throw AppError.notFound("That organiser plan");
    }
    if (plan.priceMinor <= 0n) {
      throw AppError.validation({
        planId: ["Free plans are activated by an administrator"],
      });
    }
    const mode = await this.paymentModes.getMode("ORGANISER");
    const phoneNumber = normalizePhone(input.phoneNumber);
    const now0 = this.clock.now();

    // A double-tap or a retried client request should resume an already in-flight
    // checkout for this exact plan rather than start a second one and (in automatic
    // mode) prompt the user's phone for a second Mobile Money payment.
    const reusable = await this.organisations.findReusablePendingSubscription({
      userId,
      planId: plan.id,
      paymentMethod: input.paymentMethod,
      since: new Date(now0.getTime() - PAYMENT_REUSE_WINDOW_MINUTES * 60 * 1000),
      now: now0,
    });
    if (reusable) {
      const refreshed = await this.organisations.findSubscription(reusable.subscription.id);
      return {
        ...toSubscriptionResponse(refreshed ?? { ...reusable.subscription, plan, payment: null }),
        paymentId: reusable.paymentId,
      };
    }

    const vat = await this.organisations.getCatalogVat();
    const vatRatePercent = this.resolvePlanVatRate(plan.vatRatePercent, vat);
    const vatAmountMinor = this.computeVatMinor(plan.priceMinor, vatRatePercent);
    const totalMinor = plan.priceMinor + vatAmountMinor;

    // Buying a plan while already subscribed is allowed: it's a switch, and
    // activating this one later will supersede the current ACTIVE plan (see
    // OrganisationRepository.activateSubscription/activateFromManualPayment).
    const result = await this.organisations.createSubscription({
      userId,
      planId: plan.id,
      paymentMethod: input.paymentMethod,
      phoneNumber,
      amountMinor: totalMinor,
      currency: plan.currency,
      provider: mode === "AUTOMATIC" ? "paypack_subscriptions" : "manual",
      expiresAt: new Date(
        this.clock.now().getTime() +
          (mode === "AUTOMATIC" ? 10 : 60) * 60 * 1000,
      ),
    });

    if (mode !== "AUTOMATIC") {
      return {
        ...toSubscriptionResponse({
          ...result.subscription,
          plan,
          payment: null,
        }),
        paymentId: result.paymentId,
      };
    }

    // Automatic path: immediately ask Paypack to request the Mobile Money payment. Never
    // trust this call's result alone for activation — only a verified webhook or status
    // poll (checkSubscriptionPaymentStatus) ever flips the subscription to ACTIVE,
    // except for the (unlikely, but interface-permitted) case where the provider itself
    // reports immediate success.
    const now = this.clock.now();
    try {
      const providerResult = await this.paypackProvider.requestPayment({
        reference: result.paymentReference,
        amountMinor: totalMinor,
        currency: plan.currency,
        paymentMethod: input.paymentMethod,
        phoneNumber,
      });
      await this.organisations.updatePaymentIntentStatus(result.paymentId, {
        providerTransactionId: providerResult.providerTransactionId,
        failureReason:
          providerResult.status === "FAILED" ? (providerResult.message ?? null) : null,
      });
      if (providerResult.status === "SUCCEEDED") {
        await this.activateSubscriptionForPayment(result.subscription.id, now);
      }
    } catch (error) {
      await this.organisations.updatePaymentIntentStatus(result.paymentId, {
        status: "UNKNOWN",
        failureReason:
          "The payment provider did not return a confirmed status. Check status before retrying.",
      });
      this.logger.error({ err: error, subscriptionId: result.subscription.id }, "Paypack cashin request failed");
    }

    const refreshed = await this.organisations.findSubscription(result.subscription.id);
    return {
      ...toSubscriptionResponse(refreshed ?? { ...result.subscription, plan, payment: null }),
      paymentId: result.paymentId,
    };
  }

  async cancelSubscription(userId: string, id: string) {
    const row = await this.organisations.findSubscription(id);
    if (!row || row.userId !== userId) {
      throw AppError.notFound("That organiser subscription");
    }
    if (row.status === "CANCELLED") {
      return toSubscriptionResponse(row);
    }
    return toSubscriptionResponse(
      await this.organisations.cancelSubscription(id),
    );
  }

  /**
   * Spends one post credit against the poster's active organiser plan,
   * throwing if they have none or have none left. Returns the subscription
   * id to refund against if event creation ends up failing downstream, or
   * `null` for an unlimited (no post quota) plan, which needs no credit.
   */
  async consumeEventPostCredit(
    userId: string,
    now: Date,
  ): Promise<{ subscriptionId: string } | null> {
    const subscription = await this.organisations.findActivePostableSubscription(
      userId,
      now,
    );
    if (!subscription) {
      throw AppError.forbidden(
        "You need an active organiser plan to publish an event.",
      );
    }
    if (subscription.postsRemaining === null) return null;
    const consumed = await this.organisations.decrementPostsRemaining(
      subscription.id,
    );
    if (!consumed) {
      throw AppError.forbidden(
        "You've used all your posts. Buy more posts to publish another event.",
      );
    }
    return { subscriptionId: subscription.id };
  }

  async refundEventPostCredit(subscriptionId: string): Promise<void> {
    await this.organisations.incrementPostsRemaining(subscriptionId);
  }

  async listAdminSubscriptions(input: { page: number; limit: number }) {
    const { items, total } = await this.organisations.listAdminSubscriptions(
      (input.page - 1) * input.limit,
      input.limit,
    );
    return {
      ...input,
      total,
      items: items.map((row) => ({
        ...toSubscriptionResponse(row),
        organiser:
          row.user.organizationName || row.user.displayName || row.user.phone,
      })),
    };
  }

  async activateSubscription(adminUserId: string, id: string) {
    const result = await this.organisations.activateSubscription({
      id,
      actorId: adminUserId,
      now: this.clock.now(),
    });
    if (!result) throw AppError.notFound("That organiser subscription");
    return toSubscriptionResponse(result.subscription);
  }

  /**
   * For OrganiserApplicationsService.review(): approving an application's content and
   * paying for a plan can happen in either order. If this applicant already has a
   * confirmed, active subscription by the time their application is approved, this
   * grants organiser access immediately instead of leaving it to wait on a payment that
   * already happened. A no-op if there is no active subscription yet — access then
   * activates automatically the moment one later succeeds.
   */
  async grantAccessIfSubscriptionActive(userId: string, tx: Prisma.TransactionClient): Promise<boolean> {
    return this.organisations.grantOrganiserAccessIfEligible(tx, userId);
  }

  /**
   * Completion hook for an automatic (Paypack) organiser-plan payment — called by the
   * PaymentCompletionRegistry's ORGANISER_PLAN handler once a webhook or status poll
   * confirms the payment succeeded. Reuses the same idempotent activation the admin
   * direct-activate endpoint uses; a duplicate webhook delivery or a status-poll race
   * simply finds the subscription already ACTIVE and sends no second email.
   */
  async activateSubscriptionForPayment(
    subscriptionId: string,
    now: Date,
  ): Promise<void> {
    const result = await this.organisations.activateSubscription({
      id: subscriptionId,
      now,
    });
    if (!result) {
      this.logger.warn(
        `ORGANISER_PLAN payment completion: subscription ${subscriptionId} not found`,
      );
      return;
    }
    if (result.applied) {
      await this.notifySubscriptionActivated(result.subscription.userId, result.subscription);
    }
  }

  /** Dispatched by PaymentCompletionRegistry.dispatchFailed for an ORGANISER_PLAN
   * payment confirmed FAILED/CANCELLED/EXPIRED. `subscriptionId` is the payment's
   * own `referenceId` — never activated, so there's no `applied`/idempotency gate
   * to check here, unlike the success path. */
  async notifySubscriptionFailed(subscriptionId: string, failureReason: string | null): Promise<void> {
    const subscription = await this.organisations.findSubscription(subscriptionId);
    if (!subscription) {
      this.logger.warn(`ORGANISER_PLAN payment failure: subscription ${subscriptionId} not found`);
      return;
    }
    const dedupeKey = `organiser-subscription-payment-failed:${subscriptionId}`;
    try {
      await this.organisations.createNotification({
        userId: subscription.userId,
        category: "ORGANIZERS",
        type: "organiser_payment_failed",
        title: "Payment failed",
        body: failureReason
          ? `Your payment for the ${subscription.plan.name} organiser plan did not go through: ${failureReason}`
          : `Your payment for the ${subscription.plan.name} organiser plan did not go through.`,
        dedupeKey,
      });
    } catch (err) {
      this.logger.error({ err, userId: subscription.userId }, "Failed to create organiser payment failed notification");
    }
    try {
      const user = await this.organisations.findUserContact(subscription.userId);
      if (!user?.email) return;
      const email = buildAutomaticPaymentFailedEmail({
        displayName: user.displayName,
        planLabel: `${subscription.plan.name} organiser plan`,
        reference: subscriptionId,
        reason: failureReason,
      });
      await this.emails.sendBestEffort(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        dedupeKey,
      );
    } catch (err) {
      this.logger.error({ err, userId: subscription.userId }, "Failed to send organiser payment failed email");
    }
  }

  private async notifySubscriptionActivated(
    userId: string,
    subscription: { planId: string; id: string },
  ): Promise<void> {
    try {
      const [user, plan] = await Promise.all([
        this.organisations.findUserContact(userId),
        this.organisations.findPlan(subscription.planId),
      ]);
      if (!plan) return;
      const amountLabel = `${plan.currency} ${plan.priceMinor.toLocaleString("en-US")}`;
      // By the time this runs, activateSubscription() has already (in the same
      // transaction) granted full organiser access if — and only if — the applicant's
      // OrganiserApplication was already APPROVED; accountType reflects that outcome
      // now. Don't tell someone they have full access when it's actually still
      // pending a manual application review.
      const hasAccess = user?.accountType === "POSTER";
      const body = hasAccess
        ? `Your payment of ${amountLabel} was confirmed and your ${plan.name} organiser plan is now active.`
        : `Your payment of ${amountLabel} was confirmed and your ${plan.name} organiser plan is now active. Your organiser profile activates as soon as your application is approved.`;
      try {
        // In-app notification — must not depend on having an email on file, unlike the
        // email below. createNotification's dedupeKey keeps a duplicate webhook
        // delivery or a retried activation from ever double-posting it.
        await this.organisations.createNotification({
          userId,
          category: "ORGANIZERS",
          type: "organiser_payment_succeeded",
          title: "Payment successful",
          body,
          dedupeKey: `organiser-subscription-activated:${subscription.id}`,
        });
      } catch (err) {
        this.logger.error({ err, userId }, "Failed to create organiser payment success notification");
      }
      if (!user?.email) return;
      const email = buildPaymentApprovedEmail({
        displayName: user.displayName,
        planName: plan.name,
        amountLabel,
        reference: subscription.id,
        verifiedAtIso: this.clock.now().toISOString(),
        isOrganiser: true,
      });
      // Durable, retried delivery with a deterministic jobId — see
      // PaymentActivationService.notifySuccess for why this beats sendWithRetry here.
      await this.emails.sendBestEffort(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `organiser-subscription-activated:${subscription.id}`,
      );
    } catch (err) {
      this.logger.error({ err, userId }, "Failed to send organiser subscription activation email");
    }
  }

  /**
   * Client-side polling for an automatic (Paypack) organiser subscription payment —
   * mirrors PaymentsService.status(), but scoped to OrganiserSubscription since the
   * generic FindLove `GET /v1/payments/:id/status` endpoint cannot safely serve an
   * Organiser PaymentIntent (OrganisationsModule intentionally has no dependency on
   * PaymentsModule — see createSubscription below for why).
   */
  async checkSubscriptionPaymentStatus(userId: string, subscriptionId: string) {
    const row = await this.organisations.findSubscription(subscriptionId);
    if (!row || row.userId !== userId) {
      throw AppError.notFound("That organiser subscription");
    }
    const payment = row.payment;
    if (
      !payment ||
      payment.provider !== "paypack_subscriptions" ||
      payment.status === "SUCCEEDED" ||
      payment.status === "FAILED" ||
      payment.status === "CANCELLED" ||
      payment.status === "EXPIRED"
    ) {
      return toSubscriptionResponse(row);
    }

    const now = this.clock.now();
    let result;
    try {
      result = await this.paypackProvider.getStatus({
        reference: payment.reference,
        providerTransactionId: payment.providerTransactionId,
      });
    } catch {
      return toSubscriptionResponse(row);
    }

    if (result.status === "SUCCEEDED") {
      await this.organisations.updatePaymentIntentStatus(payment.id, {
        providerTransactionId: result.providerTransactionId ?? payment.providerTransactionId,
      });
      await this.activateSubscriptionForPayment(subscriptionId, now);
      const refreshed = await this.organisations.findSubscription(subscriptionId);
      return toSubscriptionResponse(refreshed ?? row);
    }

    // The live provider call above is a real network round trip — plenty of time for the
    // webhook to land and commit SUCCEEDED while this request was in flight. Writing a
    // "failed"/"expired" verdict below without re-checking would clobber that genuine
    // success with a stale one. Re-read right before writing and bail out if the payment
    // has already settled in the meantime.
    const currentPayment = await this.organisations.findSubscription(subscriptionId);
    if (
      !currentPayment?.payment ||
      currentPayment.payment.status === "SUCCEEDED" ||
      currentPayment.payment.status === "FAILED" ||
      currentPayment.payment.status === "CANCELLED" ||
      currentPayment.payment.status === "EXPIRED"
    ) {
      return toSubscriptionResponse(currentPayment ?? row);
    }

    if (result.status === "FAILED" || result.status === "CANCELLED") {
      await this.organisations.updatePaymentIntentStatus(payment.id, {
        status: result.status,
        providerTransactionId: result.providerTransactionId ?? payment.providerTransactionId,
        failureReason: result.message ?? "The payment provider rejected the payment.",
      });
    } else if (now.getTime() >= payment.expiresAt?.getTime()) {
      await this.organisations.updatePaymentIntentStatus(payment.id, { status: "EXPIRED" });
    }
    const refreshed = await this.organisations.findSubscription(subscriptionId);
    return toSubscriptionResponse(refreshed ?? row);
  }

  /** For a caller (e.g. the manual-payments review flow) that needs an active plan's real terms, never the client's. */
  async getActivePlan(id: string) {
    const [plan, vat] = await Promise.all([
      this.organisations.findPlan(id),
      this.organisations.getCatalogVat(),
    ]);
    if (!plan || !plan.active) throw AppError.notFound("That organiser plan");
    const vatRatePercent = this.resolvePlanVatRate(plan.vatRatePercent, vat);
    const vatAmountMinor = this.computeVatMinor(plan.priceMinor, vatRatePercent);
    const totalMinor = plan.priceMinor + vatAmountMinor;
    return {
      id: plan.id,
      name: plan.name,
      interval: plan.interval,
      durationDays: plan.durationDays,
      priceMinor: plan.priceMinor,
      subtotalMinor: plan.priceMinor,
      vatRatePercent,
      vatAmountMinor,
      totalMinor,
      currency: plan.currency,
      postQuota: plan.postQuota,
    };
  }

  /**
   * Activates an organiser plan directly from an approved manual payment
   * (no PENDING subscription row or PaymentIntent involved). Used by the
   * manual-payments review flow; called only after that flow has already
   * confirmed the submission is eligible to approve.
   */
  async activateFromManualPayment(
    userId: string,
    planId: string,
    now: Date,
    transaction?: Prisma.TransactionClient,
    terms?: {
      durationDays: number;
      postQuota: number | null;
      priceMinor: bigint;
    },
  ) {
    const plan = await this.organisations.findPlan(planId, transaction);
    if (!plan || (!plan.active && !terms)) {
      throw AppError.validation({
        organiserPlanId: ["That organiser plan is no longer available."],
      });
    }
    const row = await this.organisations.activateFromManualPayment(
      {
        userId,
        plan: terms ? { ...plan, ...terms } : plan,
        now,
      },
      transaction,
    );
    return toSubscriptionResponse(row);
  }

  async createPromotion(
    userId: string,
    input: {
      eventId: string;
      placement: PromotionPlacement;
      durationDays: number;
      priceMinor?: bigint | undefined;
    },
  ) {
    const owned = await this.organisations.eventOwnedByUser(
      input.eventId,
      userId,
    );
    if (!owned) {
      throw AppError.forbidden("You can only promote your own events");
    }
    const row = await this.organisations.createPromotion({
      eventId: input.eventId,
      ownerId: userId,
      placement: input.placement,
      durationDays: input.durationDays,
      priceMinor: input.priceMinor ?? null,
    });
    return toPromotionResponse(row);
  }

  async listPromotions(
    userId: string,
    input: {
      page: number;
      limit: number;
      status?: PromotionStatus | undefined;
    },
  ) {
    const { items, total } = await this.organisations.listPromotions({
      userId,
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      status: input.status,
    });
    return {
      items: items.map(toPromotionResponse),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async listAllPromotions(input: {
    page: number;
    limit: number;
    status?: PromotionStatus | undefined;
  }) {
    const { items, total } = await this.organisations.listPromotions({
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      status: input.status,
    });
    return {
      items: items.map((row) => ({
        ...toPromotionResponse(row),
        eventTitle: row.event.title,
      })),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async reviewPromotion(
    adminUserId: string,
    id: string,
    input: {
      status: PromotionStatus;
      rejectionReason?: string | null | undefined;
    },
  ) {
    if (input.status === "REJECTED" && !input.rejectionReason?.trim()) {
      throw AppError.validation({
        rejectionReason: ["Explain why the promotion was rejected"],
      });
    }
    const row = await this.organisations.reviewPromotion({
      id,
      status: input.status,
      reviewerId: adminUserId,
      rejectionReason:
        input.status === "REJECTED"
          ? (input.rejectionReason?.trim() ?? null)
          : null,
      now: this.clock.now(),
    });
    if (!row) throw AppError.notFound("That promotion");
    return toPromotionResponse(row);
  }

  async activatePromotion(id: string) {
    const row = await this.organisations.activatePromotion(
      id,
      this.clock.now(),
    );
    if (!row) throw AppError.notFound("That promotion");
    return toPromotionResponse(row);
  }

  async cancelPromotion(userId: string, id: string) {
    const row = await this.organisations.findPromotion(id);
    if (!row || row.ownerId !== userId) {
      throw AppError.notFound("That promotion");
    }
    return toPromotionResponse(await this.organisations.cancelPromotion(id));
  }

  private async requireMembership(organisationId: string, userId: string) {
    const member = await this.organisations.findMembership(
      organisationId,
      userId,
    );
    if (!member) throw AppError.forbidden();
    return member;
  }

  private async requireRole(
    organisationId: string,
    userId: string,
    roles: OrganisationRole[],
  ) {
    const member = await this.requireMembership(organisationId, userId);
    if (!roles.includes(member.role)) {
      throw AppError.forbidden();
    }
    return member;
  }
}

function normalizePhone(value: string): string {
  try {
    return normalizeRwandaPhone(value);
  } catch (error) {
    if (error instanceof PhoneNormalizationError) {
      throw AppError.validation({
        phoneNumber: ["Enter a valid Rwanda mobile number"],
      });
    }
    throw error;
  }
}

function normalizeOptionalPhone(value: string | null): string | null {
  if (!value?.trim()) return null;
  return normalizePhone(value);
}
