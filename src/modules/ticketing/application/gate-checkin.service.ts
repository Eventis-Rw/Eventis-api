import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import {
  buildBulkGateDefinitions,
  generateGateInviteCode,
  generateScannerSessionToken,
  hashScannerSessionToken,
  normalizeGateInviteCode,
  resolveAssignedGateLabelForTier,
  type EventGate,
  type EventGateInvite,
  type EventGateScannerSession,
  type EventGateStatus,
  type EventGateTelemetry,
  type GateScanMode,
  type SuggestedGateRef,
} from "../domain/gate-checkin.js";
import { parseCheckInInput } from "../domain/qr-signer.js";
import type { TicketPass } from "../domain/ticketing.js";
import { GateCheckInRepository } from "../infrastructure/gate-checkin.repository.js";
import {
  TicketingRepository,
  type TicketingEventSnapshot,
} from "../infrastructure/ticketing.repository.js";

import { assertEventManager, type TicketingActor } from "./event-access.helper.js";

export interface GateScanServiceResult {
  readonly kind:
    | "checked_in"
    | "checked_out"
    | "already_checked_in"
    | "not_checked_in"
    | "wrong_gate"
    | "gate_paused"
    | "cancelled"
    | "wrong_event"
    | "invalid_signature"
    | "expired"
    | "not_found";
  readonly pass?: TicketPass | undefined;
  readonly isReentry?: boolean | undefined;
  readonly gate?: EventGate | null | undefined;
  readonly previousGateName?: string | null | undefined;
  readonly suggestedGates?: readonly SuggestedGateRef[] | undefined;
  readonly scannedEventId?: string | undefined;
  readonly ticketCode?: string | undefined;
  readonly deduped?: boolean | undefined;
}

export interface ScannerSessionContext {
  readonly session: EventGateScannerSession;
  readonly invite: EventGateInvite;
  readonly event: TicketingEventSnapshot;
  readonly allowedGates: readonly EventGate[];
  readonly activeGate: EventGate | null;
  readonly publicKey: {
    readonly algorithm: "Ed25519";
    readonly keyVersion: number;
    readonly publicKeySpkiBase64: string;
  };
}

@Injectable()
export class GateCheckInService {
  constructor(
    private readonly gateRepo: GateCheckInRepository,
    private readonly ticketingRepo: TicketingRepository,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private getSigningPublicKey() {
    return {
      algorithm: "Ed25519" as const,
      keyVersion: this.env.TICKET_SIGNING_KEY_VERSION,
      publicKeySpkiBase64: this.env.TICKET_SIGNING_PUBLIC_KEY,
    };
  }

  // ---------- Entrance Labels for Digital Passes & PDFs ----------

  async resolveGateLabelsForEventIds(
    eventIds: readonly string[],
  ): Promise<Map<string, readonly EventGate[]>> {
    return this.gateRepo.listGatesForEvents(eventIds);
  }

  resolveAssignedGateLabel(
    gates: readonly EventGate[] | undefined,
    tierId: string | null,
  ): string | null {
    if (!gates || gates.length === 0) return null;
    return resolveAssignedGateLabelForTier(gates, tierId);
  }

  // ---------- Organizer Gate Configuration ----------

  async listEventGates(
    actor: TicketingActor,
    eventId: string,
  ): Promise<EventGate[]> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    return this.gateRepo.listGates(eventId);
  }

  async createGate(
    actor: TicketingActor,
    eventId: string,
    input: {
      name: string;
      code?: string | undefined;
      zoneLabel?: string | null | undefined;
      allowedTierIds?: readonly string[] | undefined;
      allowReentry?: boolean | undefined;
      status?: EventGateStatus | undefined;
    },
  ): Promise<EventGate> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const existing = await this.gateRepo.listGates(eventId);
    const existingCodes = new Set(existing.map((g) => g.code.toUpperCase()));

    const rawCode =
      input.code?.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "") ||
      `G-${String(existing.length + 1).padStart(2, "0")}`;
    let finalCode = rawCode.slice(0, 24);
    let suffix = 1;
    while (existingCodes.has(finalCode.toUpperCase())) {
      finalCode = `${rawCode.slice(0, 18)}-${suffix}`;
      suffix += 1;
    }

    const created = await this.gateRepo.createGatesBulk(eventId, [
      {
        name: input.name.trim(),
        code: finalCode,
        zoneLabel: input.zoneLabel?.trim() || null,
        allowedTierIds: [...new Set((input.allowedTierIds ?? []).filter(Boolean))],
        allowReentry: Boolean(input.allowReentry),
        status: input.status ?? "OPEN",
        position: existing.length,
      },
    ]);

    const match = created.find((g) => g.code === finalCode);
    if (!match) {
      throw AppError.conflict(ERROR_CODES.VALIDATION_FAILED, "Could not create gate");
    }
    return match;
  }

  async bulkCreateGates(
    actor: TicketingActor,
    eventId: string,
    input: {
      prefix: string;
      startNumber: number;
      count: number;
      zoneLabel?: string | null | undefined;
      allowedTierIds?: readonly string[] | undefined;
      allowReentry?: boolean | undefined;
    },
  ): Promise<EventGate[]> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const existing = await this.gateRepo.listGates(eventId);
    const drafts = buildBulkGateDefinitions({
      prefix: input.prefix,
      startNumber: input.startNumber,
      count: input.count,
      zoneLabel: input.zoneLabel ?? null,
      allowedTierIds: input.allowedTierIds ?? [],
      allowReentry: input.allowReentry ?? false,
      existingCodes: existing.map((g) => g.code),
      startPosition: existing.length,
    });
    return this.gateRepo.createGatesBulk(eventId, drafts);
  }

  async updateGate(
    actor: TicketingActor,
    eventId: string,
    gateId: string,
    patch: {
      name?: string | undefined;
      code?: string | undefined;
      zoneLabel?: string | null | undefined;
      allowedTierIds?: readonly string[] | undefined;
      allowReentry?: boolean | undefined;
      status?: EventGateStatus | undefined;
      position?: number | undefined;
    },
  ): Promise<EventGate> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const updated = await this.gateRepo.updateGate(eventId, gateId, patch);
    if (!updated) throw AppError.notFound("Event gate");
    return updated;
  }

  async deleteGate(
    actor: TicketingActor,
    eventId: string,
    gateId: string,
  ): Promise<void> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const deleted = await this.gateRepo.deleteGate(eventId, gateId);
    if (!deleted) throw AppError.notFound("Event gate");
  }

  // ---------- Organizer Staff Invites & Revocation ----------

  async createInvite(
    actor: TicketingActor,
    eventId: string,
    input: {
      label: string;
      gateId?: string | null | undefined;
      allowedGateIds?: readonly string[] | undefined;
      maxDevices: number;
      expiresInHours?: number | undefined;
    },
  ): Promise<EventGateInvite> {
    const event = await assertEventManager(this.ticketingRepo, eventId, actor);
    const eventGates = await this.gateRepo.listGates(eventId);
    const gateIds = new Set(eventGates.map((g) => g.id));

    let pinnedGateId: string | null = null;
    if (input.gateId) {
      if (!gateIds.has(input.gateId)) {
        throw AppError.validation({
          gate_id: ["Selected gate does not belong to this event."],
        });
      }
      pinnedGateId = input.gateId;
    }

    const allowedGateIds = (input.allowedGateIds ?? []).filter((id) =>
      gateIds.has(id),
    );

    const now = this.clock.now();
    const defaultAnchor = event.endDate ?? event.startDate;
    const defaultExpiryMs = Math.max(
      now.getTime() + 24 * 60 * 60 * 1000,
      defaultAnchor.getTime() + 36 * 60 * 60 * 1000,
    );
    const expiresAt = input.expiresInHours
      ? new Date(now.getTime() + input.expiresInHours * 60 * 60 * 1000)
      : new Date(defaultExpiryMs);

    const inviteCode = generateGateInviteCode();
    return this.gateRepo.createInvite({
      eventId,
      gateId: pinnedGateId,
      allowedGateIds: pinnedGateId ? [] : allowedGateIds,
      label: input.label.trim() || "Door Staff",
      inviteCode,
      maxDevices: input.maxDevices,
      createdBy: actor.userId,
      expiresAt,
    });
  }

  async listEventGateStaff(
    actor: TicketingActor,
    eventId: string,
  ): Promise<{
    readonly invites: readonly EventGateInvite[];
    readonly sessions: readonly EventGateScannerSession[];
    readonly gates: readonly EventGate[];
  }> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const [invites, sessions, gates] = await Promise.all([
      this.gateRepo.listInvites(eventId),
      this.gateRepo.listScannerSessions(eventId),
      this.gateRepo.listGates(eventId),
    ]);
    return { invites, sessions, gates };
  }

  async revokeInvite(
    actor: TicketingActor,
    eventId: string,
    inviteId: string,
  ): Promise<EventGateInvite> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const revoked = await this.gateRepo.revokeInvite(
      eventId,
      inviteId,
      this.clock.now(),
    );
    if (!revoked) throw AppError.notFound("Door scanner invite");
    return revoked;
  }

  async revokeScannerSession(
    actor: TicketingActor,
    eventId: string,
    sessionId: string,
  ): Promise<EventGateScannerSession> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    const revoked = await this.gateRepo.revokeScannerSession(
      eventId,
      sessionId,
      this.clock.now(),
    );
    if (!revoked) throw AppError.notFound("Door scanner session");
    return revoked;
  }

  async getEventGateTelemetry(
    actor: TicketingActor,
    eventId: string,
  ): Promise<EventGateTelemetry> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    return this.gateRepo.getEventGateTelemetry(eventId, this.clock.now());
  }

  // ---------- Zero-Friction Door Staff Join & Session ----------

  async joinAsScanner(
    input: {
      inviteCode: string;
      staffName: string;
      deviceLabel?: string | null | undefined;
      preferredGateId?: string | undefined;
    },
    optionalUserId?: string | null,
  ): Promise<ScannerSessionContext & { readonly scannerToken: string }> {
    const normalizedCode = normalizeGateInviteCode(input.inviteCode);
    if (!normalizedCode) {
      throw AppError.validation({
        invite_code: [
          "Invalid door scanner code. Enter the 8-character code (e.g. GT7K-2M9P) or scan the organiser's Staff QR.",
        ],
      });
    }

    const now = this.clock.now();
    const { rawToken, tokenHash } = generateScannerSessionToken();

    const redeemed = await this.gateRepo.redeemInviteAtomic({
      inviteCode: normalizedCode,
      staffName: input.staffName.trim() || "Door Usher",
      deviceLabel: input.deviceLabel?.trim() || null,
      userId: optionalUserId ?? null,
      preferredGateId: input.preferredGateId,
      tokenHash,
      now,
    });

    const event = await this.ticketingRepo.findEventForTicketing(
      redeemed.invite.eventId,
    );
    if (!event) {
      throw AppError.notFound("Event");
    }

    const activeGate = redeemed.session.gateId
      ? redeemed.allowedGates.find((g) => g.id === redeemed.session.gateId) ?? null
      : null;

    return {
      scannerToken: rawToken,
      session: redeemed.session,
      invite: redeemed.invite,
      event,
      allowedGates: redeemed.allowedGates,
      activeGate,
      publicKey: this.getSigningPublicKey(),
    };
  }

  async getScannerSession(rawToken: string): Promise<ScannerSessionContext> {
    const auth = await this.authenticateScannerToken(rawToken);
    const event = await this.ticketingRepo.findEventForTicketing(
      auth.session.eventId,
    );
    if (!event) throw AppError.notFound("Event");

    const activeGate = auth.session.gateId
      ? auth.allowedGates.find((g) => g.id === auth.session.gateId) ?? null
      : null;

    return {
      session: auth.session,
      invite: auth.invite,
      event,
      allowedGates: auth.allowedGates,
      activeGate,
      publicKey: this.getSigningPublicKey(),
    };
  }

  async switchScannerGate(
    rawToken: string,
    gateId: string | null,
  ): Promise<ScannerSessionContext> {
    const auth = await this.authenticateScannerToken(rawToken);
    if (auth.invite.gateId && gateId !== auth.invite.gateId) {
      throw AppError.forbidden(
        "Your scanner pass is locked to a specific entrance by the organizer.",
      );
    }
    if (gateId && !auth.allowedGates.some((g) => g.id === gateId)) {
      throw AppError.forbidden(
        "You are not assigned to scan at that entrance.",
      );
    }

    const updated = await this.gateRepo.switchSessionGate(
      auth.session.id,
      gateId,
      this.clock.now(),
    );
    if (!updated) throw AppError.notFound("Door scanner session");

    const event = await this.ticketingRepo.findEventForTicketing(
      updated.eventId,
    );
    if (!event) throw AppError.notFound("Event");

    const activeGate = updated.gateId
      ? auth.allowedGates.find((g) => g.id === updated.gateId) ?? null
      : null;

    return {
      session: updated,
      invite: auth.invite,
      event,
      allowedGates: auth.allowedGates,
      activeGate,
      publicKey: this.getSigningPublicKey(),
    };
  }

  // ---------- Multi-Gate Scanning & Offline Batch Sync ----------

  async organiserScanAtGate(
    actor: TicketingActor,
    eventId: string,
    input: {
      rawQrOrCode: string;
      gateId?: string | null | undefined;
      mode: GateScanMode;
      clientScanId?: string | undefined;
      scannedAt?: Date | undefined;
    },
  ): Promise<GateScanServiceResult> {
    await assertEventManager(this.ticketingRepo, eventId, actor);
    return this.executeGateScan({
      eventId,
      rawQrOrCode: input.rawQrOrCode,
      gateId: input.gateId ?? null,
      mode: input.mode,
      actorUserId: actor.userId,
      staffName: "Organizer",
      clientScanId: input.clientScanId,
      scannedAt: input.scannedAt,
      syncedFromOffline: false,
    });
  }

  async scannerScanAtGate(
    rawToken: string,
    input: {
      rawQrOrCode: string;
      gateId?: string | null | undefined;
      mode: GateScanMode;
      clientScanId?: string | undefined;
      scannedAt?: Date | undefined;
      syncedFromOffline?: boolean | undefined;
    },
  ): Promise<GateScanServiceResult> {
    const auth = await this.authenticateScannerToken(rawToken);
    const requestedGateId = input.gateId ?? auth.session.gateId ?? null;

    if (
      requestedGateId &&
      auth.allowedGates.length > 0 &&
      !auth.allowedGates.some((g) => g.id === requestedGateId)
    ) {
      throw AppError.forbidden(
        "This scanner session is not permitted to scan at that entrance.",
      );
    }

    return this.executeGateScan({
      eventId: auth.session.eventId,
      rawQrOrCode: input.rawQrOrCode,
      gateId: requestedGateId,
      mode: input.mode,
      scannerSessionId: auth.session.id,
      actorUserId: auth.session.userId,
      staffName: auth.session.staffName,
      clientScanId: input.clientScanId,
      scannedAt: input.scannedAt,
      syncedFromOffline: Boolean(input.syncedFromOffline),
    });
  }

  async syncOfflineScans(
    rawToken: string,
    scans: readonly {
      rawQrOrCode: string;
      gateId?: string | null | undefined;
      mode: GateScanMode;
      clientScanId?: string | undefined;
      scannedAt?: Date | undefined;
    }[],
  ): Promise<{
    readonly results: ReadonlyArray<{
      readonly clientScanId: string | null;
      readonly result: GateScanServiceResult;
    }>;
    readonly summary: {
      readonly total: number;
      readonly synced: number;
      readonly duplicates: number;
      readonly rejected: number;
    };
  }> {
    const auth = await this.authenticateScannerToken(rawToken);
    const ordered = [...scans].sort((a, b) => {
      const ta = a.scannedAt?.getTime() ?? 0;
      const tb = b.scannedAt?.getTime() ?? 0;
      return ta - tb;
    });

    const results: Array<{
      readonly clientScanId: string | null;
      readonly result: GateScanServiceResult;
    }> = [];
    let synced = 0;
    let duplicates = 0;
    let rejected = 0;

    for (const item of ordered) {
      const targetGateId = item.gateId ?? auth.session.gateId ?? null;
      const safeGateId =
        targetGateId &&
        (auth.allowedGates.length === 0 ||
          auth.allowedGates.some((g) => g.id === targetGateId))
          ? targetGateId
          : auth.session.gateId ?? null;

      const res = await this.executeGateScan({
        eventId: auth.session.eventId,
        rawQrOrCode: item.rawQrOrCode,
        gateId: safeGateId,
        mode: item.mode,
        scannerSessionId: auth.session.id,
        actorUserId: auth.session.userId,
        staffName: auth.session.staffName,
        clientScanId: item.clientScanId,
        scannedAt: item.scannedAt,
        syncedFromOffline: true,
      });

      if (res.kind === "checked_in" || res.kind === "checked_out") {
        synced += 1;
      } else if (res.kind === "already_checked_in") {
        duplicates += 1;
      } else {
        rejected += 1;
      }

      results.push({
        clientScanId: item.clientScanId ?? null,
        result: res,
      });
    }

    return {
      results,
      summary: {
        total: ordered.length,
        synced,
        duplicates,
        rejected,
      },
    };
  }

  // ---------- Internal Helpers ----------

  private async authenticateScannerToken(rawToken: string) {
    const trimmed = rawToken?.trim();
    if (!trimmed) {
      throw AppError.unauthenticated("Door scanner token is missing.");
    }
    const tokenHash = hashScannerSessionToken(trimmed);
    const found = await this.gateRepo.findActiveSessionByTokenHash(
      tokenHash,
      this.clock.now(),
    );
    if (!found) {
      throw new AppError(
        ERROR_CODES.UNAUTHENTICATED,
        "Your door scanner session has expired or been revoked by the organizer.",
        401,
      );
    }
    return found;
  }

  private async executeGateScan(input: {
    eventId: string;
    rawQrOrCode: string;
    gateId: string | null;
    mode: GateScanMode;
    scannerSessionId?: string | null;
    actorUserId?: string | null;
    staffName?: string | null;
    clientScanId?: string | undefined;
    scannedAt?: Date | undefined;
    syncedFromOffline: boolean;
  }): Promise<GateScanServiceResult> {
    const now = this.clock.now();
    const effectiveScannedAt = input.scannedAt ?? now;

    const parsed = parseCheckInInput(
      input.rawQrOrCode,
      this.env.TICKET_SIGNING_PUBLIC_KEY,
      effectiveScannedAt,
    );

    if (parsed.kind === "invalid") {
      if (parsed.reason === "invalid_signature") {
        return { kind: "invalid_signature" };
      }
      if (parsed.reason === "expired") {
        return { kind: "expired" };
      }
      return { kind: "not_found" };
    }

    if (parsed.kind === "signed" && parsed.eventId !== input.eventId) {
      return {
        kind: "wrong_event",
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
        kind: "wrong_event",
        scannedEventId: parsed.eventId,
        ticketCode: parsed.ticketCode,
      };
    }

    const attempt = await this.gateRepo.scanPassAtGateAtomic({
      eventId: input.eventId,
      passId: parsed.kind === "signed" ? parsed.ticketId : undefined,
      ticketCode: parsed.ticketCode,
      gateId: input.gateId,
      mode: input.mode,
      scannerSessionId: input.scannerSessionId ?? null,
      actorUserId: input.actorUserId ?? null,
      staffName: input.staffName ?? null,
      clientScanId: input.clientScanId,
      syncedFromOffline: input.syncedFromOffline,
      scannedAt: effectiveScannedAt,
      now,
    });

    return {
      kind: attempt.outcome,
      pass: attempt.pass,
      isReentry: attempt.isReentry,
      gate: attempt.gate,
      previousGateName: attempt.previousGateName,
      suggestedGates: attempt.suggestedGates,
      deduped: attempt.deduped,
      ...(attempt.outcome === "wrong_event" && attempt.pass
        ? {
            scannedEventId: attempt.pass.eventId,
            ticketCode: attempt.pass.ticketCode,
          }
        : {}),
    };
  }
}
