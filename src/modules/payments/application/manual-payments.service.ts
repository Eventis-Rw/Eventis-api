import { ERROR_CODES } from "@eventis/contracts";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import type { SendEmailInput } from "../../../infrastructure/email/email-provider.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import { OrganisationsService } from "../../organisations/index.js";
import { PaymentModeService } from "../../payment-mode/index.js";
import {
  type ManualPaymentPlanSnapshot,
  type ManualPaymentPlatform,
  type ManualPaymentStatus,
  type ManualPaymentSubmission,
} from "../domain/manual-payment.js";
import { buildOrganiserApplicationInReviewEmail } from "../emails/organiser-application-emails.js";
import {
  buildPaymentApprovedEmail,
  buildPaymentRejectedEmail,
  buildPaymentSubmittedEmail,
} from "../emails/payment-emails.js";
import { ManualPaymentRepository } from "../infrastructure/manual-payment.repository.js";
import { PaymentRepository } from "../infrastructure/payment.repository.js";

import { OrganiserApplicationsService } from "./organiser-applications.service.js";

/**
 * For email copy. Despite the field's name, priceMinor on an InstallmentPlan
 * or OrganiserPlan is the whole RWF amount (e.g. 499 means RWF 499), not
 * cents — same convention as admin-membership.ts's own `money()` helper.
 * No float math on money either way.
 */
function money(amountMinor: bigint, currency: string): string {
  const negative = amountMinor < 0n;
  const abs = negative ? -amountMinor : amountMinor;
  return `${negative ? "-" : ""}${currency} ${abs.toLocaleString("en-US")}`;
}

@Injectable()
export class ManualPaymentsService {
  private readonly logger = new Logger(ManualPaymentsService.name);

  constructor(
    private readonly repo: ManualPaymentRepository,
    private readonly payments: PaymentRepository,
    private readonly organisations: OrganisationsService,
    private readonly emails: EmailService,
    private readonly clock: Clock,
    private readonly applications: OrganiserApplicationsService,
    private readonly paymentModes: PaymentModeService,
  ) {}

  /**
   * Enqueues onto the durable email queue (3 retries + backoff) and never
   * throws into the admin/user action that triggered it. `jobId` makes a
   * retried caller action (e.g. a reconciliation resync) a safe no-op
   * instead of a duplicate email.
   */
  private async notify(input: SendEmailInput, jobId: string): Promise<void> {
    try {
      await this.emails.sendBestEffort(input, jobId);
    } catch (err) {
      this.logger.error({ err, to: input.to, subject: input.subject }, "Failed to send email");
    }
  }

  // ---- User: submit & track ------------------------------------------------

  async submit(
    userId: string,
    input: {
      platform: ManualPaymentPlatform;
      installmentPlanId?: string | undefined;
      organiserPlanId?: string | undefined;
      paymentMethodId: string;
      receiptUploadId: string;
    },
  ): Promise<ManualPaymentSubmission> {
    // A platform is in exactly one mode at a time. Once the admin switches it to
    // Automatic, a screenshot submission would sit in a review queue nobody is
    // expected to work, so refuse it and send the member to the automatic checkout.
    if ((await this.paymentModes.getMode(input.platform)) === "AUTOMATIC") {
      throw AppError.validation({
        platform: [
          "Payments are now automatic. Go back and pay directly with Mobile Money, so you don't need to upload a screenshot.",
        ],
      });
    }

    const open = await this.repo.findOpenSubmissionForUser(
      userId,
      input.platform,
    );
    if (open) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        `You already have a payment (${open.reference}) awaiting review. Wait for it to be reviewed before submitting another.`,
      );
    }

    const receipt = await this.repo.findReceiptUpload(
      input.receiptUploadId,
      userId,
    );
    if (!receipt || receipt.purpose !== "PAYMENT_RECEIPT") {
      throw AppError.validation({
        receiptUploadId: ["Upload your payment screenshot first."],
      });
    }

    const method = await this.repo.findMethodById(input.paymentMethodId);
    if (
      !method ||
      !method.isActive ||
      (method.platform !== input.platform && method.platform !== "BOTH")
    ) {
      throw AppError.validation({
        paymentMethodId: ["That payment method is no longer available."],
      });
    }

    // The amount, currency and plan terms are always read from the plan row
    // itself here, never trusted from the request body.
    let planSnapshot: ManualPaymentPlanSnapshot;
    let amountMinor: bigint;
    let currency: string;
    let installmentPlanId: string | null = null;
    let organiserPlanId: string | null = null;

    if (input.platform === "FINDLOVE") {
      if (!input.installmentPlanId) {
        throw AppError.validation({
          installmentPlanId: ["Choose a membership plan."],
        });
      }
      const plan = await this.payments.findInstallmentPlanById(
        input.installmentPlanId,
      );
      if (!plan || !plan.isActive) {
        throw AppError.validation({
          installmentPlanId: ["That plan is no longer available."],
        });
      }
      installmentPlanId = plan.id;
      amountMinor = plan.priceMinor;
      currency = plan.currency;
      planSnapshot = {
        name: `FindLove ${plan.accountType.toLowerCase()} (${plan.interval.toLowerCase()})`,
        durationDays: plan.durationDays,
        accountType: plan.accountType,
        interval: plan.interval,
      };
    } else {
      if (!input.organiserPlanId) {
        throw AppError.validation({
          organiserPlanId: ["Choose an organiser plan."],
        });
      }
      const plan = await this.organisations.getActivePlan(
        input.organiserPlanId,
      );
      organiserPlanId = plan.id;
      amountMinor = plan.totalMinor;
      currency = plan.currency;
      planSnapshot = {
        name: plan.name,
        durationDays: plan.durationDays,
        interval: plan.interval,
        postQuota: plan.postQuota,
        subtotalMinor: plan.subtotalMinor.toString(),
        vatRatePercent: plan.vatRatePercent,
        vatAmountMinor: plan.vatAmountMinor.toString(),
      };
    }

    const reference = await this.repo.nextManualPaymentReference();
    const submission = await this.repo.createSubmission({
      reference,
      userId,
      platform: input.platform,
      installmentPlanId,
      organiserPlanId,
      planSnapshot,
      amountMinor,
      currency,
      paymentMethodId: method.id,
      paymentMethodSnapshot: {
        provider: method.provider,
        accountName: method.accountName,
        momoCode: method.momoCode,
        phoneNumber: method.phoneNumber,
      },
      receiptUploadId: input.receiptUploadId,
    });

    try {
      await this.payments.createNotification({
        userId,
        category: input.platform === "FINDLOVE" ? "FINDLOVE" : "ORGANIZERS",
        type: "payment_submitted",
        title: "Payment submitted",
        body: `Your payment of ${money(amountMinor, currency)} for ${planSnapshot.name} was submitted and is awaiting review.`,
        dedupeKey: `payment-submitted:${submission.id}`,
      });
    } catch (err) {
      this.logger.error({ err, userId }, "Failed to create payment submitted notification");
    }

    const user = await this.repo.findUserContact(userId);
    if (user?.email) {
      const email = buildPaymentSubmittedEmail({
        displayName: user.displayName,
        planName: planSnapshot.name,
        amountLabel: money(amountMinor, currency),
        reference: submission.reference,
      });
      await this.notify(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `payment-submitted:${submission.id}`,
      );
    }

    return submission;
  }

  async listMine(
    userId: string,
    filter: {
      platform?: ManualPaymentPlatform | undefined;
      status?: ManualPaymentStatus | undefined;
      page: number;
      limit: number;
    },
  ) {
    return this.repo.listForUser(userId, filter);
  }

  async getMine(userId: string, id: string): Promise<ManualPaymentSubmission> {
    const row = await this.repo.findSubmissionById(id);
    if (!row || row.userId !== userId) throw AppError.notFound("That payment");
    return row;
  }

  // ---- Admin: review --------------------------------------------------------

  async listForAdmin(filter: {
    platform?: ManualPaymentPlatform | undefined;
    status?: ManualPaymentStatus | undefined;
    paymentMethodId?: string | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
    q?: string | undefined;
    page: number;
    limit: number;
  }) {
    return this.repo.listForAdmin(filter);
  }

  async getForAdmin(id: string) {
    const row = await this.repo.findSubmissionById(id);
    if (!row) throw AppError.notFound("That payment");
    return row;
  }

  async markUnderReview(id: string) {
    const row = await this.repo.markUnderReview(id);
    if (!row) throw AppError.notFound("That payment");
    return row;
  }

  async approve(
    adminUserId: string,
    id: string,
    verifiedTransactionId?: string,
  ): Promise<ManualPaymentSubmission> {
    const now = this.clock.now();
    const { submission, resolved, changed, appInReview } = await this.repo.transaction(
      async (tx) => {
        let appInReview = false;
        const submission = await this.repo.findSubmissionById(id, tx);
        if (!submission) throw AppError.notFound("That payment");
        const resolved = await this.repo.resolve(
          {
            id,
            status: "APPROVED",
            reviewerId: adminUserId,
            rejectionReason: null,
            now,
          },
          tx,
        );
        if (!resolved)
          return { submission, resolved: submission, changed: false, appInReview: false };
        if (submission.platform === "FINDLOVE") {
          if (!submission.installmentPlanId)
            throw AppError.validation({
              installmentPlanId: ["That membership plan is unavailable."],
            });
          const plan = await this.payments.findInstallmentPlanById(
            submission.installmentPlanId,
            tx,
          );
          if (!plan)
            throw AppError.validation({
              installmentPlanId: ["That membership plan is unavailable."],
            });
          await this.payments.activateFindLoveFromManualPayment(
            {
              userId: submission.userId,
              plan: {
                ...plan,
                priceMinor: submission.amountMinor,
                durationDays: submission.planSnapshot.durationDays,
              },
              now,
            },
            tx,
          );
        } else {
          if (typeof verifiedTransactionId === "string" && verifiedTransactionId.trim().length > 0) {
            if (!/^[A-Za-z0-9-]{4,160}$/.test(verifiedTransactionId.trim())) {
              throw AppError.validation({ verified_transaction_id: ["Enter a valid provider transaction ID."] });
            }
            const transactionId = verifiedTransactionId.trim().toUpperCase();
            const duplicate = await tx.manualPaymentSubmission.findFirst({
              where: {
                verifiedProvider: submission.paymentMethodSnapshot.provider,
                verifiedTransactionId: transactionId,
                id: { not: submission.id },
              },
            });
            if (duplicate) throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "This provider transaction has already been used.");
            await tx.manualPaymentSubmission.update({
              where: { id: submission.id },
              data: { verifiedProvider: submission.paymentMethodSnapshot.provider, verifiedTransactionId: transactionId },
            });
          }
          if (!submission.organiserPlanId)
            throw AppError.validation({
              organiserPlanId: ["That organiser plan is unavailable."],
            });
          const user = await tx.user.findUniqueOrThrow({ where: { id: submission.userId }, select: { accountType: true } });
          if (user.accountType !== "POSTER") {
            await this.applications.paymentVerified(submission.id, submission.userId, tx);
            appInReview = true;
          } else await this.organisations.activateFromManualPayment(
            submission.userId,
            submission.organiserPlanId,
            now,
            tx,
            {
              durationDays: submission.planSnapshot.durationDays,
              priceMinor: submission.amountMinor,
              postQuota:
                typeof submission.planSnapshot.postQuota === "number"
                  ? submission.planSnapshot.postQuota
                  : null,
            },
          );
        }
        return { submission, resolved, changed: true, appInReview };
      },
    ).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = error.meta?.target;
        if (Array.isArray(target) && target.includes("verified_provider") && target.includes("verified_transaction_id")) {
          throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "This provider transaction has already been used.");
        }
      }
      throw error;
    });
    if (!changed) return resolved;

    try {
      const amountLabel = money(resolved.amountMinor, resolved.currency);
      const body = appInReview
        ? `Your payment of ${amountLabel} for ${resolved.planSnapshot.name} was confirmed. Your organiser profile activates as soon as your application is approved.`
        : `Your payment of ${amountLabel} for ${resolved.planSnapshot.name} was confirmed and is now active.`;
      await this.payments.createNotification({
        userId: submission.userId,
        category: submission.platform === "FINDLOVE" ? "FINDLOVE" : "ORGANIZERS",
        type: "payment_succeeded",
        title: "Payment successful",
        body,
        dedupeKey: `payment-approved:${resolved.id}`,
      });
    } catch (err) {
      this.logger.error({ err, userId: submission.userId }, "Failed to create payment success notification");
    }

    if (submission.user.email) {
      const email = buildPaymentApprovedEmail({
        displayName: submission.user.displayName,
        planName: resolved.planSnapshot.name,
        amountLabel: money(resolved.amountMinor, resolved.currency),
        reference: resolved.reference,
        verifiedAtIso: now.toISOString(),
        isOrganiser: submission.platform === "ORGANISER",
      });
      await this.notify(
        { to: submission.user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `payment-approved:${resolved.id}`,
      );
    }

    if (appInReview && submission.user.email) {
      const reviewEmail = buildOrganiserApplicationInReviewEmail();
      await this.notify(
        { to: submission.user.email, subject: reviewEmail.subject, html: reviewEmail.htmlContent, text: reviewEmail.textContent },
        `organiser-application-in-review:${submission.id}`,
      );
    }

    return resolved;
  }

  async reject(
    adminUserId: string,
    id: string,
    rejectionReason: string,
  ): Promise<ManualPaymentSubmission> {
    const submission = await this.repo.findSubmissionById(id);
    if (!submission) throw AppError.notFound("That payment");

    const now = this.clock.now();
    const resolved = await this.repo.transaction(async (tx) => {
      const result = await this.repo.resolve({
      id,
      status: "REJECTED",
      reviewerId: adminUserId,
      rejectionReason,
      now,
      }, tx);
      if (result && submission.platform === "ORGANISER") {
        await tx.organiserApplication.updateMany({
          where: { manualPaymentId: id, status: "PENDING_PAYMENT" },
          data: { manualPaymentId: null },
        });
      }
      return result;
    });
    if (!resolved) return submission;

    try {
      await this.payments.createNotification({
        userId: submission.userId,
        category: submission.platform === "FINDLOVE" ? "FINDLOVE" : "ORGANIZERS",
        type: "payment_failed",
        title: "Payment rejected",
        body: `Your payment for ${resolved.planSnapshot.name} was rejected: ${rejectionReason}`,
        dedupeKey: `payment-rejected:${resolved.id}`,
      });
    } catch (err) {
      this.logger.error({ err, userId: submission.userId }, "Failed to create payment rejected notification");
    }

    if (submission.user.email) {
      const email = buildPaymentRejectedEmail({
        displayName: submission.user.displayName,
        planName: resolved.planSnapshot.name,
        reference: resolved.reference,
        rejectionReason,
      });
      await this.notify(
        { to: submission.user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `payment-rejected:${resolved.id}`,
      );
    }

    return resolved;
  }

  async reopen(
    adminUserId: string,
    id: string,
  ): Promise<ManualPaymentSubmission> {
    const result = await this.repo.reopen({ id, actorId: adminUserId });
    if (!result.ok) {
      if (result.reason === "not_found") {
        throw AppError.notFound("That payment");
      }
      if (result.reason === "open_exists") {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "This user already has another pending payment awaiting review.",
        );
      }
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Only rejected payments can be restored to pending.",
      );
    }
    return result.submission;
  }
}
