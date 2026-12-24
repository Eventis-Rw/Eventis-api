export type LiveHostRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "REVOKED";

export interface AutomaticEligibilityInput {
  readonly organisationVerified: boolean;
  readonly hasActiveOrganiserSubscription?: boolean;
  readonly phoneVerifiedAt: Date | null;
  readonly accountCreatedAt: Date;
  readonly publishedEventsCount: number;
  readonly totalEventViews: number;
}

const SEVEN_DAYS_MS = 7 * 86_400_000;

/**
 * Automatic hosting rule: a verified Organisation, any organiser with an active
 * paid subscription, or a phone-verified account at least seven days old with a
 * published event and 500+ cumulative event views.
 */
export function meetsAutomaticEligibility(
  input: AutomaticEligibilityInput,
  nowMs: number,
): boolean {
  if (input.organisationVerified || input.hasActiveOrganiserSubscription) return true;
  return Boolean(
    input.phoneVerifiedAt &&
      input.accountCreatedAt.getTime() + SEVEN_DAYS_MS <= nowMs &&
      input.publishedEventsCount > 0 &&
      input.totalEventViews >= 500,
  );
}

export interface HostAccessState {
  readonly eligible: boolean;
  readonly via: "automatic" | "admin_approved" | null;
}

/**
 * Admin approval is an additional bypass on top of the automatic rule, not a
 * replacement for it. A REVOKED request removes the bypass but never removes
 * eligibility a user independently qualifies for.
 */
export function resolveHostAccess(
  automatic: boolean,
  latestRequestStatus: LiveHostRequestStatus | null,
  openAccess = false,
): HostAccessState {
  if (openAccess) {
    if (latestRequestStatus === "REVOKED") {
      return { eligible: false, via: null };
    }
    return { eligible: true, via: "automatic" };
  }
  if (automatic) return { eligible: true, via: "automatic" };
  if (latestRequestStatus === "APPROVED") {
    return { eligible: true, via: "admin_approved" };
  }
  return { eligible: false, via: null };
}

export interface LatestHostRequestForCooldown {
  readonly status: LiveHostRequestStatus;
  readonly reviewedAt: Date | null;
}

export interface CanRequestResult {
  readonly canRequest: boolean;
  readonly cooldownUntil: number | null;
}

/**
 * Whether the user may submit a new host request right now, and (if blocked by
 * a post-rejection cooldown) when that cooldown ends.
 */
export function canRequestHostAccess(
  automatic: boolean,
  latestRequest: LatestHostRequestForCooldown | null,
  nowMs: number,
  cooldownHours: number,
  openAccess = false,
): CanRequestResult {
  if (openAccess) {
    if (latestRequest?.status === "REVOKED") {
      return { canRequest: true, cooldownUntil: null };
    }
    return { canRequest: false, cooldownUntil: null };
  }
  if (automatic) return { canRequest: false, cooldownUntil: null };
  if (!latestRequest) return { canRequest: true, cooldownUntil: null };
  if (latestRequest.status === "PENDING" || latestRequest.status === "APPROVED") {
    return { canRequest: false, cooldownUntil: null };
  }
  if (latestRequest.status === "REJECTED" && latestRequest.reviewedAt) {
    const cooldownUntil =
      latestRequest.reviewedAt.getTime() + cooldownHours * 3_600_000;
    if (cooldownUntil > nowMs) {
      return { canRequest: false, cooldownUntil };
    }
  }
  // REVOKED, or a REJECTED request whose cooldown has elapsed.
  return { canRequest: true, cooldownUntil: null };
}

export type HostRequestReviewAction = "approve" | "reject" | "revoke";

const VALID_TRANSITIONS: Record<LiveHostRequestStatus, HostRequestReviewAction[]> = {
  PENDING: ["approve", "reject"],
  APPROVED: ["revoke"],
  REJECTED: [],
  REVOKED: [],
};

export function isValidHostRequestTransition(
  from: LiveHostRequestStatus,
  action: HostRequestReviewAction,
): boolean {
  return VALID_TRANSITIONS[from].includes(action);
}

export function nextHostRequestStatus(
  action: HostRequestReviewAction,
): LiveHostRequestStatus {
  if (action === "approve") return "APPROVED";
  if (action === "reject") return "REJECTED";
  return "REVOKED";
}
