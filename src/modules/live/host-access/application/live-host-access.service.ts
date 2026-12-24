import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../../common/clock.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../../config/env.js";
import { ExpoPushService } from "../../../../infrastructure/push/expo-push.service.js";
import { SettingsService } from "../../../settings/index.js";
import {
  canRequestHostAccess,
  isValidHostRequestTransition,
  meetsAutomaticEligibility,
  nextHostRequestStatus,
  resolveHostAccess,
  type HostRequestReviewAction,
  type LiveHostRequestStatus,
} from "../domain/live-eligibility.js";
import { HostAccessRateLimiter } from "../infrastructure/host-access-rate-limiter.js";
import {
  LiveHostAccessRepository,
  type HostRequestListFilters,
} from "../infrastructure/live-host-access.repository.js";

export interface HostAccessState {
  eligible: boolean;
  via: "automatic" | "admin_approved" | null;
  request: {
    id: string;
    status: LiveHostRequestStatus;
    reason: string;
    adminNote: string | null;
    createdAt: Date;
    reviewedAt: Date | null;
  } | null;
  canRequest: boolean;
  cooldownUntil: number | null;
}

@Injectable()
export class LiveHostAccessService {
  constructor(
    private readonly repo: LiveHostAccessRepository,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    private readonly rateLimiter: HostAccessRateLimiter,
    private readonly push: ExpoPushService,
    private readonly settings: SettingsService,
  ) {}

  private async automaticEligibility(userId: string): Promise<boolean> {
    const snapshot = await this.repo.eligibilitySnapshot(userId);
    if (!snapshot) return false;
    return meetsAutomaticEligibility(
      {
        organisationVerified: snapshot.organisationVerified,
        hasActiveOrganiserSubscription: snapshot.hasActiveOrganiserSubscription,
        phoneVerifiedAt: snapshot.phoneVerifiedAt,
        accountCreatedAt: snapshot.accountCreatedAt,
        publishedEventsCount: snapshot.publishedEventsCount,
        totalEventViews: snapshot.totalEventViews,
      },
      this.clock.nowMs(),
    );
  }

  async state(userId: string): Promise<HostAccessState> {
    const openAccess = this.env.LIVE_OPEN_ACCESS;
    const [automatic, latest] = await Promise.all([
      this.automaticEligibility(userId),
      this.repo.findLatestForUser(userId),
    ]);
    const { eligible, via } = resolveHostAccess(
      automatic,
      (latest?.status) ?? null,
      openAccess,
    );
    const { canRequest, cooldownUntil } = canRequestHostAccess(
      automatic,
      latest
        ? { status: latest.status, reviewedAt: latest.reviewedAt }
        : null,
      this.clock.nowMs(),
      this.env.LIVE_HOST_REQUEST_COOLDOWN_HOURS,
      openAccess,
    );
    return {
      eligible,
      via,
      request: latest
        ? {
            id: latest.id,
            status: latest.status,
            reason: latest.reason,
            adminNote: latest.adminNote,
            createdAt: latest.createdAt,
            reviewedAt: latest.reviewedAt,
          }
        : null,
      canRequest,
      cooldownUntil,
    };
  }

  /** Used by LiveService.start() so the two eligibility checks can never disagree. */
  async assertEligible(userId: string): Promise<void> {
    const { eligible, request } = await this.state(userId);
    if (!eligible) {
      const message =
        this.env.LIVE_OPEN_ACCESS && request?.status === "REVOKED"
          ? "Your Live hosting access was revoked by an administrator."
          : "Hosting requires a verified organisation or a verified account at least seven days old with a published event and 500 event views.";
      throw new AppError(ERROR_CODES.LIVE_NOT_ELIGIBLE, message, 403);
    }
  }

  async submitRequest(userId: string, reason: string) {
    this.rateLimiter.consume(userId, this.clock.now());
    const state = await this.state(userId);
    if (state.eligible) {
      throw AppError.conflict(
        ERROR_CODES.LIVE_ALREADY_ELIGIBLE,
        "You're already able to go live.",
      );
    }
    if (!state.canRequest) {
      if (state.cooldownUntil) {
        throw new AppError(
          ERROR_CODES.LIVE_HOST_REQUEST_COOLDOWN,
          "You can request access again after the cooldown period.",
          429,
          {
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((state.cooldownUntil - this.clock.nowMs()) / 1000),
            ),
          },
        );
      }
      throw AppError.conflict(
        ERROR_CODES.LIVE_HOST_REQUEST_PENDING,
        "You already have a request under review.",
      );
    }
    return this.repo.create(userId, reason);
  }

  async adminList(filters: HostRequestListFilters) {
    const { items, total } = await this.repo.listForAdmin(filters);
    const users = await this.repo.usersById(items.map((item) => item.userId));
    const byId = new Map(users.map((user) => [user.id, user]));
    const snapshots = await Promise.all(
      items.map((item) => this.repo.eligibilitySnapshot(item.userId)),
    );
    return {
      items: items.map((item, index) => ({
        request: item,
        user: byId.get(item.userId) ?? null,
        snapshot: snapshots[index] ?? null,
      })),
      total,
      page: filters.page,
      pageSize: filters.pageSize,
    };
  }

  async adminGet(id: string) {
    const request = await this.repo.findById(id);
    if (!request) throw AppError.notFound("Host request");
    const [user, snapshot, previousRequests] = await Promise.all([
      this.repo.usersById([request.userId]).then((rows) => rows[0] ?? null),
      this.repo.eligibilitySnapshot(request.userId),
      this.repo.listPreviousForUser(request.userId, request.id),
    ]);
    return { request, user, snapshot, previousRequests };
  }

  async review(
    adminId: string,
    id: string,
    action: HostRequestReviewAction,
    adminNote: string | undefined,
  ) {
    const current = await this.repo.findById(id);
    if (!current) throw AppError.notFound("Host request");
    const fromStatus = current.status;
    if (!isValidHostRequestTransition(fromStatus, action)) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        `Cannot ${action} a request that is ${fromStatus.toLowerCase()}.`,
      );
    }
    if (action === "reject" && !adminNote?.trim()) {
      throw AppError.validation({ adminNote: ["A note is required when rejecting a request"] });
    }
    const toStatus = nextHostRequestStatus(action);
    const updated = await this.repo.transitionWithAudit(
      id,
      fromStatus as "PENDING" | "APPROVED",
      {
        status: toStatus,
        adminNote: adminNote?.trim() || current.adminNote,
        reviewedById: adminId,
        reviewedAt: this.clock.now(),
      },
      {
        actorId: adminId,
        action: `live.host_request.${action === "approve" ? "approved" : action === "reject" ? "rejected" : "revoked"}`,
        changes: { from: fromStatus, to: toStatus, adminNote: adminNote ?? null },
      },
    );
    if (action !== "revoke") {
      await this.notify(updated.userId, action);
    }
    return updated;
  }

  private async notify(userId: string, action: "approve" | "reject"): Promise<void> {
    const tokens = await this.settings.getPushTokensForUsers([userId]);
    if (!tokens.length) return;
    const approved = action === "approve";
    await this.push.send(
      tokens.map((t) => ({
        to: t.token,
        title: approved ? "You're approved to go live" : "Your Live request was reviewed",
        body: approved
          ? "An Eventis admin approved your request to go live."
          : "An Eventis admin reviewed your request to go live. Open the app for details.",
        data: { type: "live_host_request", action, userId },
      })),
    );
  }
}

