import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import type { EventGate, GateScanMode } from "../domain/gate-checkin.js";
import { parseCheckInInput } from "../domain/qr-signer.js";
import {
  generateStaffAuthSessionToken,
  generateStaffInviteToken,
  getDummyScannerPasswordHash,
  hashOpaqueToken,
  hashScannerPassword,
  SlidingWindowRateLimiter,
  validateScannerPassword,
  verifyScannerPassword,
  type EventScannerStaffWithStats,
  type OrganiserCheckInDashboard,
  type ScannerStaffStatus,
} from "../domain/scanner-staff.js";
import { GateCheckInRepository } from "../infrastructure/gate-checkin.repository.js";
import {
  ScannerStaffRepository,
  type AuthoritativeScanAttemptResult,
} from "../infrastructure/scanner-staff.repository.js";
import { TicketingRepository } from "../infrastructure/ticketing.repository.js";

import { assertEventManager, type TicketingActor } from "./event-access.helper.js";
import { TicketEmailService } from "./ticket-email.service.js";

const DEFAULT_WEB_APP_URL = "https://eventis-web.vercel.app";
const INVITE_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface ScannerVerifyOutput {
  readonly result: AuthoritativeScanAttemptResult;
  readonly ticketCode?: string | undefined;
  readonly scannedEventId?: string | undefined;
}

@Injectable()
export class ScannerStaffService {
  // Security requirement #10: rate limiting on login & ticket verification endpoints
  private readonly loginLimiter = new SlidingWindowRateLimiter(12, 5 * 60 * 1000);
  private readonly verifyLimiter = new SlidingWindowRateLimiter(120, 60 * 1000);

  constructor(
    private readonly staffRepo: ScannerStaffRepository,
    private readonly gateRepo: GateCheckInRepository,
    private readonly ticketingRepo: TicketingRepository,
    private readonly emailService: TicketEmailService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private webBaseUrl(): string {
    return (this.env.WEB_APP_URL ?? DEFAULT_WEB_APP_URL).replace(/\/+$/, "");
  }

  private scannerLoginUrl(): string {
    return `${this.webBaseUrl()}/scanner/login`;
  }

  private scannerAcceptInviteUrl(rawToken: string): string {
    return `${this.webBaseUrl()}/scanner/accept-invite?token=${encodeURIComponent(rawToken)}`;
  }

  private async resolveOrganiserDisplayName(userId: string): Promise<string> {
    const user = await this.staffRepo.findUserDisplayById(userId);
    if (!user) return "Eventis Organizer";
    return (
      user.displayName?.trim() ||
      [user.firstName, user.lastName].filter(Boolean).join(" ").trim() ||
      "Eventis Organizer"
    );
  }

  private async assertOwnsEvents(
    actor: TicketingActor,
    eventIds: readonly string[],
  ): Promise<string[]> {
    const valid: string[] = [];
    for (const eventId of [...new Set(eventIds)]) {
      await assertEventManager(this.ticketingRepo, eventId, actor);
      valid.push(eventId);
    }
    return valid;
  }

  // ---------- Organizer Staff Management ----------

  async listStaffAndEvents(actor: TicketingActor): Promise<{
    readonly staff: readonly EventScannerStaffWithStats[];
    readonly events: ReadonlyArray<{
      readonly eventId: string;
      readonly title: string;
      readonly startDate: Date;
      readonly time: string;
      readonly location: string;
      readonly coverImage: string | null;
    }>;
  }> {
    const [staff, events] = await Promise.all([
      this.staffRepo.listStaffForOrganiser(actor.userId),
      this.staffRepo.listOrganiserEvents(actor.userId),
    ]);
    return { staff, events };
  }

  async addOrInviteStaff(
    actor: TicketingActor,
    input: {
      email: string;
      name?: string | undefined;
      eventIds: readonly string[];
    },
  ): Promise<{
    readonly staff: EventScannerStaffWithStats;
    readonly inviteUrl: string | null;
    readonly loginUrl: string;
  }> {
    const allowedEventIds = await this.assertOwnsEvents(actor, input.eventIds);
    const normalizedEmail = input.email.trim().toLowerCase();
    const existingUser = await this.staffRepo.findExistingUserByEmail(normalizedEmail);

    const derivedName =
      input.name?.trim() ||
      existingUser?.displayName?.trim() ||
      [existingUser?.firstName, existingUser?.lastName].filter(Boolean).join(" ").trim() ||
      normalizedEmail.split("@")[0] ||
      "Scanner Staff";

    const now = this.clock.now();
    const { rawToken, tokenHash } = generateStaffInviteToken();
    const inviteExpiresAt = new Date(now.getTime() + INVITE_TTL_MS);

    const { staff } = await this.staffRepo.upsertScannerStaff({
      organiserId: actor.userId,
      email: normalizedEmail,
      name: derivedName,
      existingUserId: existingUser?.id ?? null,
      inviteTokenHash: tokenHash,
      inviteExpiresAt,
      eventIds: allowedEventIds,
    });

    const needsPasswordSetup = !staff.hasPassword;
    const acceptInviteUrl = needsPasswordSetup
      ? this.scannerAcceptInviteUrl(rawToken)
      : null;
    const loginUrl = this.scannerLoginUrl();

    const organiserName = await this.resolveOrganiserDisplayName(actor.userId);
    await this.emailService.sendScannerStaffInvite({
      to: staff.email,
      staffName: staff.name,
      organiserName,
      eventTitles: staff.assignments.map((a) => a.eventTitle),
      loginUrl,
      acceptInviteUrl,
      isReset: false,
      isExistingEventisAccount: Boolean(existingUser),
    });

    return {
      staff,
      inviteUrl: acceptInviteUrl,
      loginUrl,
    };
  }

  async updateStaff(
    actor: TicketingActor,
    staffId: string,
    input: {
      name?: string | undefined;
      status?: ScannerStaffStatus | undefined;
      eventIds?: readonly string[] | undefined;
    },
  ): Promise<EventScannerStaffWithStats> {
    let validEventIds: string[] | undefined;
    if (input.eventIds !== undefined) {
      validEventIds = await this.assertOwnsEvents(actor, input.eventIds);
    }

    const updated = await this.staffRepo.updateStaff({
      organiserId: actor.userId,
      staffId,
      name: input.name,
      status: input.status,
      eventIds: validEventIds,
      now: this.clock.now(),
    });
    if (!updated) throw AppError.notFound("Ticket scanning staff member");
    return updated;
  }

  async resetStaffAccess(
    actor: TicketingActor,
    staffId: string,
  ): Promise<{
    readonly staff: EventScannerStaffWithStats;
    readonly inviteUrl: string;
    readonly loginUrl: string;
  }> {
    const now = this.clock.now();
    const { rawToken, tokenHash } = generateStaffInviteToken();
    const inviteExpiresAt = new Date(now.getTime() + INVITE_TTL_MS);

    const staff = await this.staffRepo.resetStaffAccess({
      organiserId: actor.userId,
      staffId,
      inviteTokenHash: tokenHash,
      inviteExpiresAt,
      now,
    });
    if (!staff) throw AppError.notFound("Ticket scanning staff member");

    const acceptInviteUrl = this.scannerAcceptInviteUrl(rawToken);
    const loginUrl = this.scannerLoginUrl();
    const organiserName = await this.resolveOrganiserDisplayName(actor.userId);

    await this.emailService.sendScannerStaffInvite({
      to: staff.email,
      staffName: staff.name,
      organiserName,
      eventTitles: staff.assignments.map((a) => a.eventTitle),
      loginUrl,
      acceptInviteUrl,
      isReset: true,
      isExistingEventisAccount: Boolean(staff.userId),
    });

    return {
      staff,
      inviteUrl: acceptInviteUrl,
      loginUrl,
    };
  }

  async removeStaff(actor: TicketingActor, staffId: string): Promise<void> {
    const removed = await this.staffRepo.deleteStaff(actor.userId, staffId);
    if (!removed) throw AppError.notFound("Ticket scanning staff member");
  }

  // ---------- Organizer Check-In Dashboard & Staff Activity ----------

  async getCheckInDashboard(
    actor: TicketingActor,
    eventId: string,
  ): Promise<OrganiserCheckInDashboard> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const dashboard = await this.staffRepo.getOrganiserCheckInDashboard(eventId);
    if (!dashboard) throw AppError.notFound("Event");
    return dashboard;
  }

  // ---------- Website & Mobile Scanner Authentication (TICKET_SCANNER) ----------

  async acceptInvite(input: {
    token: string;
    password: string;
    clientKey: string;
  }): Promise<{
    readonly sessionToken: string;
    readonly staff: EventScannerStaffWithStats;
    readonly gatesByEventId: ReadonlyMap<string, readonly EventGate[]>;
  }> {
    const now = this.clock.now();
    const limit = this.loginLimiter.consume(`accept:${input.clientKey}`, now.getTime());
    if (!limit.allowed) {
      throw AppError.rateLimited(limit.retryAfterSeconds);
    }

    const pwdError = validateScannerPassword(input.password);
    if (pwdError) {
      throw AppError.validation({ password: [pwdError] });
    }

    const inviteTokenHash = hashOpaqueToken(input.token);
    const passwordHash = await hashScannerPassword(input.password);
    const { rawToken: sessionToken, tokenHash: sessionTokenHash } =
      generateStaffAuthSessionToken();

    const staff = await this.staffRepo.acceptInviteAndActivate({
      inviteTokenHash,
      passwordHash,
      sessionTokenHash,
      sessionExpiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      now,
    });

    if (!staff) {
      throw AppError.forbidden(
        "This invitation link is invalid or has already been used.",
      );
    }

    const gatesByEventId = await this.gateRepo.listGatesForEvents(
      staff.assignments.map((a) => a.eventId),
    );

    return { sessionToken, staff, gatesByEventId };
  }

  async loginWithEmailPassword(input: {
    email: string;
    password: string;
    clientKey: string;
  }): Promise<{
    readonly sessionToken: string;
    readonly staff: EventScannerStaffWithStats;
    readonly gatesByEventId: ReadonlyMap<string, readonly EventGate[]>;
  }> {
    const now = this.clock.now();
    const email = input.email.trim().toLowerCase();
    const limit = this.loginLimiter.consume(
      `login:${input.clientKey}:${email}`,
      now.getTime(),
    );
    if (!limit.allowed) {
      throw AppError.rateLimited(limit.retryAfterSeconds);
    }

    const candidates = await this.staffRepo.findStaffCandidatesByEmail(email);
    const activeCandidates = candidates.filter((c) => c.status !== "INACTIVE");

    if (candidates.length === 0) {
      await verifyScannerPassword(input.password, await getDummyScannerPasswordHash());
      throw AppError.unauthenticated("Invalid email or password.");
    }

    if (activeCandidates.length === 0) {
      await verifyScannerPassword(input.password, await getDummyScannerPasswordHash());
      throw AppError.forbidden(
        "Your scanner access has been deactivated by the event organizer.",
      );
    }

    let matchedStaffId: string | null = null;
    for (const candidate of activeCandidates) {
      if (!candidate.passwordHash) continue;
      if (await verifyScannerPassword(input.password, candidate.passwordHash)) {
        matchedStaffId = candidate.id;
        break;
      }
    }

    if (!matchedStaffId) {
      const anyNeedsSetup = activeCandidates.some((c) => !c.passwordHash);
      if (anyNeedsSetup && activeCandidates.every((c) => !c.passwordHash)) {
        throw AppError.forbidden(
          "Please set your scanner password first using the invitation link sent to your email.",
        );
      }
      throw AppError.unauthenticated("Invalid email or password.");
    }

    const { rawToken: sessionToken, tokenHash } = generateStaffAuthSessionToken();
    const staff = await this.staffRepo.createAuthSession({
      staffId: matchedStaffId,
      tokenHash,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      now,
    });

    const gatesByEventId = await this.gateRepo.listGatesForEvents(
      staff.assignments.map((a) => a.eventId),
    );

    return { sessionToken, staff, gatesByEventId };
  }

  /**
   * Lets an already signed-in existing Eventis account enter Scanner Mode directly
   * if an organiser granted TICKET_SCANNER permissions to their email (zero credential duplication!).
   */
  async exchangeExistingUserForScannerSession(userId: string): Promise<{
    readonly sessionToken: string;
    readonly staff: EventScannerStaffWithStats;
    readonly gatesByEventId: ReadonlyMap<string, readonly EventGate[]>;
  }> {
    const matches = await this.staffRepo.findStaffByUserId(userId);
    const first = matches[0];
    if (!first) {
      throw AppError.forbidden(
        "Your Eventis account does not have Ticket Scanning Staff access for any event.",
      );
    }
    const now = this.clock.now();
    const { rawToken: sessionToken, tokenHash } = generateStaffAuthSessionToken();
    const staff = await this.staffRepo.createAuthSession({
      staffId: first.id,
      tokenHash,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      now,
    });
    const gatesByEventId = await this.gateRepo.listGatesForEvents(
      staff.assignments.map((a) => a.eventId),
    );
    return { sessionToken, staff, gatesByEventId };
  }

  async getScannerProfile(rawToken: string): Promise<{
    readonly staff: EventScannerStaffWithStats;
    readonly gatesByEventId: ReadonlyMap<string, readonly EventGate[]>;
  }> {
    const auth = await this.authenticateStaffSession(rawToken);
    const gatesByEventId = await this.gateRepo.listGatesForEvents(
      auth.staff.assignments.map((a) => a.eventId),
    );
    return { staff: auth.staff, gatesByEventId };
  }

  async logoutScanner(rawToken: string): Promise<void> {
    if (!rawToken?.trim()) return;
    await this.staffRepo.revokeAuthSessionByTokenHash(
      hashOpaqueToken(rawToken),
      this.clock.now(),
    );
  }

  // ---------- Rate-Limited Authoritative Ticket Verification ----------

  async verifyTicketAsStaff(
    rawToken: string,
    input: {
      eventId: string;
      rawQrOrCode: string;
      gateId?: string | null | undefined;
      mode: GateScanMode;
      clientScanId?: string | undefined;
      clientKey: string;
    },
  ): Promise<ScannerVerifyOutput> {
    const now = this.clock.now();
    const auth = await this.authenticateStaffSession(rawToken);

    const limit = this.verifyLimiter.consume(
      `verify:${auth.staff.id}:${input.clientKey}`,
      now.getTime(),
    );
    if (!limit.allowed) {
      throw AppError.rateLimited(limit.retryAfterSeconds);
    }

    // Strict event-level RBAC: staff may ONLY verify tickets for events assigned to them
    const assignment = auth.staff.assignments.find(
      (a) => a.eventId === input.eventId && a.isActive,
    );
    if (!assignment) {
      throw AppError.forbidden(
        "You are not authorized to scan tickets for this event.",
      );
    }

    const parsed = parseCheckInInput(
      input.rawQrOrCode,
      this.env.TICKET_SIGNING_PUBLIC_KEY,
      now,
    );

    if (parsed.kind === "invalid") {
      return {
        result: {
          outcome: "not_found",
          reason:
            parsed.reason === "invalid_signature"
              ? "QR ticket signature is invalid or tampered."
              : parsed.reason === "expired"
                ? "This QR ticket signature has expired."
                : "Invalid ticket code format.",
          paymentVerified: false,
        },
      };
    }

    if (parsed.kind === "signed" && parsed.eventId !== input.eventId) {
      return {
        result: {
          outcome: "wrong_event",
          reason: "This ticket belongs to a different event.",
          paymentVerified: false,
        },
        scannedEventId: parsed.eventId,
        ticketCode: parsed.ticketCode,
      };
    }

    if (
      parsed.kind === "legacy" &&
      parsed.eventId &&
      parsed.eventId !== input.eventId
    ) {
      return {
        result: {
          outcome: "wrong_event",
          reason: "This ticket belongs to a different event.",
          paymentVerified: false,
        },
        scannedEventId: parsed.eventId,
        ticketCode: parsed.ticketCode,
      };
    }

    const effectiveGateId = assignment.gateId ?? input.gateId ?? null;
    const attempt = await this.staffRepo.verifyAndCheckInPassAtomic({
      selectedEventId: input.eventId,
      passId: parsed.kind === "signed" ? parsed.ticketId : undefined,
      ticketCode: parsed.ticketCode,
      gateId: effectiveGateId,
      mode: input.mode,
      scannerStaffId: auth.staff.id,
      actorUserId: auth.staff.userId,
      staffName: auth.staff.name,
      staffEmail: auth.staff.email,
      clientScanId: input.clientScanId,
      scannedAt: now,
    });

    return {
      result: attempt,
      ticketCode: attempt.pass?.ticketCode ?? parsed.ticketCode,
      scannedEventId:
        attempt.outcome === "wrong_event" ? attempt.pass?.eventId : undefined,
    };
  }

  private async authenticateStaffSession(rawToken: string) {
    const trimmed = rawToken?.trim();
    if (!trimmed) {
      throw AppError.unauthenticated("Scanner authentication token is required.");
    }
    const found = await this.staffRepo.findActiveStaffBySessionTokenHash(
      hashOpaqueToken(trimmed),
      this.clock.now(),
    );
    if (!found) {
      throw AppError.unauthenticated(
        "Your scanner session has expired or your access was deactivated.",
      );
    }
    return found;
  }
}
