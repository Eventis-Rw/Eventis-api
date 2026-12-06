import type { HostAccessState } from "../application/live-host-access.service.js";
import type { HostRequestUserRecord, LiveHostRequestRecord } from "../domain/live-host-request.js";
import type { EligibilitySnapshot } from "../infrastructure/live-host-access.repository.js";

/** Local copy of settings/application/settings.service.ts's maskPhone — module boundaries
 * forbid reaching into another module's internals for a one-line helper. */
function maskPhone(phone: string): string {
  if (phone.length <= 4) return "****";
  return `${phone.slice(0, 4)}****${phone.slice(-2)}`;
}

export function toHostAccessMeResponse(state: HostAccessState) {
  return {
    eligible: state.eligible,
    via: state.via,
    request: state.request
      ? {
          id: state.request.id,
          status: state.request.status,
          reason: state.request.reason,
          adminNote: state.request.adminNote,
          createdAt: state.request.createdAt.toISOString(),
          reviewedAt: state.request.reviewedAt?.toISOString() ?? null,
        }
      : null,
    canRequest: state.canRequest,
    cooldownUntil: state.cooldownUntil ? new Date(state.cooldownUntil).toISOString() : null,
  };
}

export function toSubmittedRequestResponse(row: LiveHostRequestRecord) {
  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

function accountAgeDays(createdAt: Date): number {
  return Math.floor((Date.now() - createdAt.getTime()) / 86_400_000);
}

export function toAdminHostRequestResponse(
  request: LiveHostRequestRecord,
  user: HostRequestUserRecord | null,
  snapshot: EligibilitySnapshot | null,
) {
  return {
    id: request.id,
    status: request.status,
    reason: request.reason,
    adminNote: request.adminNote,
    createdAt: request.createdAt.toISOString(),
    reviewedAt: request.reviewedAt?.toISOString() ?? null,
    user: {
      id: request.userId,
      displayName: snapshot?.displayName ?? user?.displayName ?? "Eventis user",
      email: user?.email ?? null,
      phoneMasked: user?.phone ? maskPhone(user.phone) : null,
      accountAgeDays: snapshot ? accountAgeDays(snapshot.accountCreatedAt) : 0,
      phoneVerified: Boolean(snapshot?.phoneVerifiedAt),
      organisationVerified: Boolean(snapshot?.organisationVerified),
      publishedEventsCount: snapshot?.publishedEventsCount ?? 0,
      totalEventViews: snapshot?.totalEventViews ?? 0,
    },
  };
}

export function toAdminHostRequestDetailResponse(
  request: LiveHostRequestRecord,
  user: HostRequestUserRecord | null,
  snapshot: EligibilitySnapshot | null,
  previousRequests: LiveHostRequestRecord[],
) {
  return {
    ...toAdminHostRequestResponse(request, user, snapshot),
    previousRequests: previousRequests.map((p) => ({
      id: p.id,
      status: p.status,
      createdAt: p.createdAt.toISOString(),
      reviewedAt: p.reviewedAt?.toISOString() ?? null,
      adminNote: p.adminNote,
    })),
  };
}
