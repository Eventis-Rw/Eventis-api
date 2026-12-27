import { ERROR_CODES } from "@eventis/contracts";
import { Injectable, Logger } from "@nestjs/common";
import type { PosterKind, Prisma } from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import type { SendEmailInput } from "../../../infrastructure/email/email-provider.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import { OrganisationsService } from "../../organisations/index.js";
import {
  buildOrganiserApplicationDecisionEmail,
  buildOrganiserApplicationSubmittedEmail,
} from "../emails/organiser-application-emails.js";

type ApplicationInput = {
  name: string;
  description: string;
  activities: string;
  location: string;
  website?: string | null | undefined;
  posterKind?: PosterKind | undefined;
};

@Injectable()
export class OrganiserApplicationsService {
  private readonly logger = new Logger(OrganiserApplicationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly organisations: OrganisationsService,
    private readonly emails: EmailService,
    private readonly clock: Clock,
  ) {}

  /**
   * Enqueues onto the durable email queue (3 retries + backoff) and never
   * throws into the admin action that triggered it. `jobId` makes a
   * retried caller action a safe no-op instead of a duplicate email.
   */
  private async notify(input: SendEmailInput, jobId: string): Promise<void> {
    try {
      await this.emails.sendBestEffort(input, jobId);
    } catch (err) {
      this.logger.error({ err, to: input.to, subject: input.subject }, "Failed to send email");
    }
  }

  async mine(userId: string) {
    const [app, user] = await Promise.all([
      this.prisma.organiserApplication.findFirst({
        where: { userId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { posterKind: true },
      }),
    ]);
    if (!app) return null;
    return {
      ...app,
      posterKind: user?.posterKind ?? "INDIVIDUAL",
    };
  }

  async create(userId: string, input: ApplicationInput) {
    const app = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { accountType: true, posterKind: true },
      });
      if (user.accountType === "POSTER") throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "You already have organiser access.");
      const nextPosterKind: PosterKind = input.posterKind ?? user.posterKind;
      if (input.posterKind && input.posterKind !== user.posterKind) {
        await tx.user.update({
          where: { id: userId },
          data: { posterKind: input.posterKind },
        });
      }
      const open = await tx.organiserApplication.findFirst({
        where: { userId, status: { in: ["PENDING_PAYMENT", "IN_REVIEW"] } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      if (open?.status === "PENDING_PAYMENT") {
        const updated = await tx.organiserApplication.update({
          where: { id: open.id },
          data: {
            name: input.name,
            description: input.description,
            activities: input.activities,
            location: input.location,
            website: input.website ?? null,
          },
        });
        return { ...updated, posterKind: nextPosterKind };
      }
      if (open) throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "You already have an organiser application in progress.");
      const pendingPayment = await tx.manualPaymentSubmission.findFirst({
        where: { userId, platform: "ORGANISER", status: { in: ["PENDING", "UNDER_REVIEW"] } },
        orderBy: { createdAt: "desc" },
      });
      const created = await tx.organiserApplication.create({
        data: {
          userId,
          name: input.name,
          description: input.description,
          activities: input.activities,
          location: input.location,
          website: input.website ?? null,
          manualPaymentId: pendingPayment?.id ?? null,
        },
      });
      await tx.notification.createMany({
        data: [{
          userId, category: "ORGANIZERS", type: "organiser_application_submitted",
          title: "Organiser application submitted",
          body: "We received your organiser application. We'll let you know once it's been reviewed.",
          dedupeKey: `organiser-application-submitted:${created.id}`,
        }],
        skipDuplicates: true,
      });
      return { ...created, posterKind: nextPosterKind };
    });
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (user?.email) {
      const email = buildOrganiserApplicationSubmittedEmail();
      await this.notify(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `organiser-application-submitted:${app.id}`,
      );
    }
    return app;
  }

  async updatePending(userId: string, input: ApplicationInput) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { posterKind: true },
      });
      const pending = await tx.organiserApplication.findFirst({
        where: { userId, status: "PENDING_PAYMENT" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      if (!pending) {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "Application details can only be edited before payment is verified.",
        );
      }
      const nextPosterKind: PosterKind = input.posterKind ?? user.posterKind;
      if (input.posterKind && input.posterKind !== user.posterKind) {
        await tx.user.update({
          where: { id: userId },
          data: { posterKind: input.posterKind },
        });
      }
      const updated = await tx.organiserApplication.update({
        where: { id: pending.id },
        data: {
          name: input.name,
          description: input.description,
          activities: input.activities,
          location: input.location,
          website: input.website ?? null,
        },
      });
      return { ...updated, posterKind: nextPosterKind };
    });
  }

  async list(page: number, limit: number, posterKind?: PosterKind) {
    const where: Prisma.OrganiserApplicationWhereInput = posterKind
      ? { user: { posterKind } }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.organiserApplication.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.organiserApplication.count({ where }),
    ]);
    const userIds = items.map((item) => item.userId);
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, displayName: true, email: true, phone: true, posterKind: true },
    });
    const payments = await this.prisma.manualPaymentSubmission.findMany({
      where: { id: { in: items.flatMap((item) => item.manualPaymentId ? [item.manualPaymentId] : []) } },
    });
    // The automatic (Paypack) checkout is a separate flow with no FK to
    // OrganiserApplication — without this lookup, an applicant who paid through Paypack
    // always showed "no payment submitted" here, even with a payment attempt in flight
    // or a stuck/expired one an admin could recover with a recheck, because this screen
    // only ever looked at ManualPaymentSubmission.
    const automaticPayments = userIds.length
      ? await this.prisma.paymentIntent.findMany({
          where: { userId: { in: userIds }, purpose: "ORGANISER_PLAN" },
          orderBy: { createdAt: "desc" },
          include: { organiserSubscription: { include: { plan: true } } },
        })
      : [];
    const latestAutomaticByUser = new Map<string, (typeof automaticPayments)[number]>();
    for (const payment of automaticPayments) {
      if (!latestAutomaticByUser.has(payment.userId)) latestAutomaticByUser.set(payment.userId, payment);
    }
    return {
      items: items.map((item) => {
        const matchedUser = users.find((user) => user.id === item.userId) ?? null;
        const payment = payments.find((row) => row.id === item.manualPaymentId);
        const automatic = item.manualPaymentId ? null : latestAutomaticByUser.get(item.userId) ?? null;
        return {
          ...item,
          posterKind: matchedUser?.posterKind ?? "INDIVIDUAL",
          user: matchedUser,
          payment: payment ? {
            id: payment.id, reference: payment.reference, status: payment.status,
            amountMinor: payment.amountMinor.toString(), currency: payment.currency,
            plan: payment.planSnapshot, paymentMethod: payment.paymentMethodSnapshot,
            verifiedTransactionId: payment.verifiedTransactionId,
            receiptUploadId: payment.receiptUploadId, reviewedAt: payment.reviewedAt,
          } : null,
          automaticPayment: automatic ? {
            id: automatic.id, reference: automatic.reference, status: automatic.status,
            amountMinor: automatic.amountMinor.toString(), currency: automatic.currency,
            planName: automatic.organiserSubscription?.plan.name ?? null,
            providerTransactionId: automatic.providerTransactionId,
            failureReason: automatic.failureReason,
            expiresAt: automatic.expiresAt, paidAt: automatic.paidAt,
          } : null,
        };
      }),
      page, limit, total,
    };
  }

  async paymentVerified(paymentId: string, userId: string, tx: Prisma.TransactionClient) {
    const now = this.clock.now();
    const updated = await tx.organiserApplication.updateMany({
      where: { userId, manualPaymentId: paymentId, status: "PENDING_PAYMENT" },
      data: { status: "IN_REVIEW", submittedAt: now },
    });
    if (updated.count !== 1) {
      throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "The applicant must complete the organiser application before payment can be verified.");
    }
    await tx.notification.createMany({
      data: [{
        userId, category: "ORGANIZERS", type: "organiser_application_in_review",
        title: "Organiser application in review",
        body: "Your payment was verified and your organiser application is awaiting administrator review.",
        dedupeKey: `organiser-application-payment:${paymentId}`,
      }],
      skipDuplicates: true,
    });
  }

  async review(id: string, actorId: string, decision: "APPROVED" | "REJECTED", rejectionReason?: string) {
    if (decision === "REJECTED" && !rejectionReason?.trim()) {
      throw AppError.validation({ rejectionReason: ["A rejection reason is required."] });
    }
    const now = this.clock.now();
    const result = await this.prisma.$transaction(async (tx) => {
      const app = await tx.organiserApplication.findUnique({ where: { id } });
      if (!app) throw AppError.notFound("That organiser application");
      // Content review is independent of how (or whether yet) the applicant pays. A
      // manual-payment applicant must first have that payment verified — paymentVerified()
      // moves them to IN_REVIEW, unchanged below. An applicant with no manual payment
      // linked (using, or intending to use, the automatic Paypack checkout) has no such
      // precondition: their content can be decided as soon as it's submitted, since
      // approval and an automatic payment can land in either order.
      const decidableFrom: Array<typeof app.status> = app.manualPaymentId ? ["IN_REVIEW"] : ["PENDING_PAYMENT", "IN_REVIEW"];
      const changed = await tx.organiserApplication.updateMany({
        where: { id, status: { in: decidableFrom } },
        data: { status: decision, reviewedAt: now, reviewedBy: actorId, rejectionReason: decision === "REJECTED" ? rejectionReason ?? null : null },
      });
      if (!changed.count) {
        const current = await tx.organiserApplication.findUniqueOrThrow({ where: { id } });
        if (current.status === decision) return { app: current, changed: false };
        throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "Only an application awaiting a decision can be reviewed.");
      }
      let hasAccess = false;
      if (app.manualPaymentId) {
        // Existing manual flow, unchanged: payment verification and content approval
        // happen together in this one action, since a verified manual payment is the
        // applicant's only proof of payment.
        const payment = await tx.manualPaymentSubmission.findUnique({ where: { id: app.manualPaymentId } });
        if (!payment || payment.status !== "APPROVED" || payment.userId !== app.userId || payment.platform !== "ORGANISER" || !payment.organiserPlanId) {
          throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "The application does not have a verified organiser payment.");
        }
        if (decision === "APPROVED") {
          const snapshot = payment.planSnapshot;
          if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error("Invalid organiser payment plan snapshot");
          const durationDays = snapshot.durationDays;
          const postQuota = snapshot.postQuota ?? null;
          if (typeof durationDays !== "number" || (postQuota !== null && typeof postQuota !== "number")) throw new Error("Invalid organiser payment plan terms");
          await this.organisations.activateFromManualPayment(app.userId, payment.organiserPlanId, now, tx, {
            durationDays, postQuota, priceMinor: payment.amountMinor,
          });
          const applicant = await tx.user.findUnique({
            where: { id: app.userId },
            select: { posterKind: true },
          });
          const org = await tx.organisation.create({
            data: {
              ownerId: app.userId,
              name: app.name,
              description: app.description,
              activities: app.activities,
              location: app.location,
              website: app.website,
              businessType: applicant?.posterKind ?? "INDIVIDUAL",
              verificationStatus: "VERIFIED",
            },
          });
          await tx.organisationMember.create({ data: { organisationId: org.id, userId: app.userId, role: "OWNER" } });
          await tx.user.update({ where: { id: app.userId }, data: { accountType: "POSTER", activeOrganisationId: org.id } });
          hasAccess = true;
        }
        await tx.auditLog.create({
          data: { actorId, actorRole: "admin", action: `organiser.application.${decision.toLowerCase()}`, subjectType: "OrganiserApplication", subjectId: id, changes: { reason: rejectionReason ?? null, paymentId: payment.id } },
        });
      } else {
        // Automatic/Paypack-path applicant (or one with no payment submitted yet):
        // approving the content doesn't by itself grant access — if a payment has
        // already succeeded, this activates it right now; otherwise access activates
        // automatically the moment one later does (OrganisationRepository.activateSubscription).
        if (decision === "APPROVED") {
          hasAccess = await this.organisations.grantAccessIfSubscriptionActive(app.userId, tx);
        }
        await tx.auditLog.create({
          data: { actorId, actorRole: "admin", action: `organiser.application.${decision.toLowerCase()}`, subjectType: "OrganiserApplication", subjectId: id, changes: { reason: rejectionReason ?? null } },
        });
      }
      const approvedBody = hasAccess
        ? "Your organiser account is approved. You can now open your dashboard."
        : "Your organiser application is approved. Your dashboard unlocks as soon as your plan payment is confirmed.";
      await tx.notification.createMany({
        data: [{
          userId: app.userId, category: "ORGANIZERS", type: `organiser_application_${decision.toLowerCase()}`,
          title: decision === "APPROVED" ? "Organiser application approved" : "Organiser application rejected",
          body: decision === "APPROVED" ? approvedBody : `Your organiser application was rejected: ${rejectionReason}`,
          dedupeKey: `organiser-application-decision:${id}`,
        }],
        skipDuplicates: true,
      });
      return { app: await tx.organiserApplication.findUniqueOrThrow({ where: { id } }), changed: true };
    });
    if (result.changed) {
      const user = await this.prisma.user.findUnique({ where: { id: result.app.userId }, select: { email: true } });
      if (user?.email) {
        const email = buildOrganiserApplicationDecisionEmail({
          decision,
          rejectionReason: decision === "REJECTED" ? rejectionReason ?? null : null,
        });
        await this.notify(
          { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
          `organiser-application-decision:${id}`,
        );
      }
    }
    return result.app;
  }
}
