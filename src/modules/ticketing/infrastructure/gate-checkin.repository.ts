import { Injectable } from "@nestjs/common";
import { ERROR_CODES } from "@eventis/contracts";
import {
  type EventGate as PrismaEventGate,
  type EventGateInvite as PrismaEventGateInvite,
  type EventGateScannerSession as PrismaScannerSession,
  type TicketCheckInLog as PrismaCheckInLog,
  type TicketPass as PrismaPass,
} from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import {
  evaluateGateScanDecision,
  MAX_EVENT_GATES,
  type BulkGateDraft,
  type EventGate,
  type EventGateInvite,
  type EventGateScannerSession,
  type EventGateStatus,
  type EventGateTelemetry,
  type GateCheckInAction,
  type GateScanMode,
  type GateTelemetryItem,
  type SuggestedGateRef,
  type TicketCheckInLogEntry,
} from "../domain/gate-checkin.js";
import type { TicketPass, TicketPassStatus } from "../domain/ticketing.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string | undefined | null): value is string {
  return Boolean(value && UUID_REGEX.test(value));
}

export interface GateScanAttemptResult {
  readonly outcome:
    | "checked_in"
    | "checked_out"
    | "already_checked_in"
    | "not_checked_in"
    | "wrong_gate"
    | "gate_paused"
    | "cancelled"
    | "wrong_event"
    | "not_found";
  readonly pass?: TicketPass | undefined;
  readonly isReentry?: boolean | undefined;
  readonly gate?: EventGate | null | undefined;
  readonly previousGateName?: string | null | undefined;
  readonly suggestedGates?: readonly SuggestedGateRef[] | undefined;
  readonly deduped?: boolean | undefined;
}

@Injectable()
export class GateCheckInRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- Gates CRUD ----------

  async listGates(eventId: string): Promise<EventGate[]> {
    if (!isUuid(eventId)) return [];
    const rows = await this.prisma.eventGate.findMany({
      where: { eventId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    return rows.map(toGateDomain);
  }

  async listGatesForEvents(
    eventIds: readonly string[],
  ): Promise<Map<string, EventGate[]>> {
    const validIds = [...new Set(eventIds.filter(isUuid))];
    const map = new Map<string, EventGate[]>();
    if (validIds.length === 0) return map;

    const rows = await this.prisma.eventGate.findMany({
      where: { eventId: { in: validIds } },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    for (const row of rows) {
      const gate = toGateDomain(row);
      const list = map.get(gate.eventId);
      if (list) list.push(gate);
      else map.set(gate.eventId, [gate]);
    }
    return map;
  }

  async findGateById(gateId: string): Promise<EventGate | null> {
    if (!isUuid(gateId)) return null;
    const row = await this.prisma.eventGate.findUnique({ where: { id: gateId } });
    return row ? toGateDomain(row) : null;
  }

  async createGatesBulk(
    eventId: string,
    drafts: readonly BulkGateDraft[],
  ): Promise<EventGate[]> {
    if (!isUuid(eventId)) throw AppError.notFound("Event");
    if (drafts.length === 0) return this.listGates(eventId);

    return this.prisma.$transaction(async (tx) => {
      const existingCount = await tx.eventGate.count({ where: { eventId } });
      if (existingCount + drafts.length > MAX_EVENT_GATES) {
        throw AppError.validation({
          count: [
            `An event can have at most ${MAX_EVENT_GATES} entrances (currently ${existingCount}).`,
          ],
        });
      }

      await tx.eventGate.createMany({
        data: drafts.map((d) => ({
          eventId,
          name: d.name,
          code: d.code,
          zoneLabel: d.zoneLabel,
          allowedTierIds: [...d.allowedTierIds],
          allowReentry: d.allowReentry,
          status: d.status,
          position: d.position,
        })),
        skipDuplicates: true,
      });

      const all = await tx.eventGate.findMany({
        where: { eventId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      });
      return all.map(toGateDomain);
    });
  }

  async updateGate(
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
  ): Promise<EventGate | null> {
    if (!isUuid(eventId) || !isUuid(gateId)) return null;
    const existing = await this.prisma.eventGate.findFirst({
      where: { id: gateId, eventId },
    });
    if (!existing) return null;

    const updated = await this.prisma.eventGate.update({
      where: { id: gateId },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.code !== undefined ? { code: patch.code } : {}),
        ...(patch.zoneLabel !== undefined ? { zoneLabel: patch.zoneLabel } : {}),
        ...(patch.allowedTierIds !== undefined
          ? { allowedTierIds: [...patch.allowedTierIds] }
          : {}),
        ...(patch.allowReentry !== undefined
          ? { allowReentry: patch.allowReentry }
          : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.position !== undefined ? { position: patch.position } : {}),
      },
    });
    return toGateDomain(updated);
  }

  async deleteGate(eventId: string, gateId: string): Promise<boolean> {
    if (!isUuid(eventId) || !isUuid(gateId)) return false;
    const deleted = await this.prisma.eventGate.deleteMany({
      where: { id: gateId, eventId },
    });
    return deleted.count > 0;
  }

  // ---------- Scoped Staff Invites & Scanner Sessions ----------

  async createInvite(input: {
    eventId: string;
    gateId: string | null;
    allowedGateIds: readonly string[];
    label: string;
    inviteCode: string;
    maxDevices: number;
    createdBy: string;
    expiresAt: Date;
  }): Promise<EventGateInvite> {
    const row = await this.prisma.eventGateInvite.create({
      data: {
        eventId: input.eventId,
        gateId: input.gateId,
        allowedGateIds: [...input.allowedGateIds],
        label: input.label,
        inviteCode: input.inviteCode,
        maxDevices: input.maxDevices,
        createdBy: input.createdBy,
        expiresAt: input.expiresAt,
      },
    });
    return toInviteDomain(row);
  }

  async listInvites(eventId: string): Promise<EventGateInvite[]> {
    if (!isUuid(eventId)) return [];
    const rows = await this.prisma.eventGateInvite.findMany({
      where: { eventId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(toInviteDomain);
  }

  async revokeInvite(
    eventId: string,
    inviteId: string,
    now: Date,
  ): Promise<EventGateInvite | null> {
    if (!isUuid(eventId) || !isUuid(inviteId)) return null;
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.eventGateInvite.findFirst({
        where: { id: inviteId, eventId },
      });
      if (!existing) return null;

      const updated = await tx.eventGateInvite.update({
        where: { id: inviteId },
        data: { revokedAt: existing.revokedAt ?? now },
      });

      // Immediately revoke all active scanner sessions spawned by this invite.
      await tx.eventGateScannerSession.updateMany({
        where: { inviteId, revokedAt: null },
        data: { revokedAt: now },
      });

      return toInviteDomain(updated);
    });
  }

  async redeemInviteAtomic(input: {
    inviteCode: string;
    staffName: string;
    deviceLabel: string | null;
    userId: string | null;
    preferredGateId?: string | undefined;
    tokenHash: string;
    now: Date;
  }): Promise<{
    readonly invite: EventGateInvite;
    readonly session: EventGateScannerSession;
    readonly allowedGates: readonly EventGate[];
  }> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM event_gate_invites
        WHERE invite_code = ${input.inviteCode}
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw AppError.notFound("Door scanner invite code");
      }

      const inviteRow = await tx.eventGateInvite.findUniqueOrThrow({
        where: { id: locked[0]!.id },
      });

      if (inviteRow.revokedAt) {
        throw AppError.forbidden("This door scanner invite has been revoked by the organizer.");
      }
      if (inviteRow.expiresAt.getTime() <= input.now.getTime()) {
        throw AppError.forbidden("This door scanner invite has expired.");
      }
      if (inviteRow.claimedCount >= inviteRow.maxDevices) {
        throw AppError.conflict(
          ERROR_CODES.FORBIDDEN,
          "All device slots for this door scanner invite are already in use.",
        );
      }

      const eventGates = (
        await tx.eventGate.findMany({
          where: { eventId: inviteRow.eventId },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        })
      ).map(toGateDomain);

      const allowedGates = resolveAllowedGatesForInvite(
        toInviteDomain(inviteRow),
        eventGates,
      );

      let initialGateId: string | null = null;
      if (inviteRow.gateId) {
        initialGateId = inviteRow.gateId;
      } else if (
        input.preferredGateId &&
        allowedGates.some((g) => g.id === input.preferredGateId)
      ) {
        initialGateId = input.preferredGateId;
      } else {
        const firstOpen = allowedGates.find((g) => g.status === "OPEN");
        initialGateId = firstOpen?.id ?? allowedGates[0]?.id ?? null;
      }

      const updatedInvite = await tx.eventGateInvite.update({
        where: { id: inviteRow.id },
        data: { claimedCount: { increment: 1 } },
      });

      const sessionRow = await tx.eventGateScannerSession.create({
        data: {
          eventId: inviteRow.eventId,
          inviteId: inviteRow.id,
          gateId: initialGateId,
          staffName: input.staffName,
          deviceLabel: input.deviceLabel,
          userId: isUuid(input.userId) ? input.userId : null,
          tokenHash: input.tokenHash,
          lastSeenAt: input.now,
          expiresAt: inviteRow.expiresAt,
        },
      });

      return {
        invite: toInviteDomain(updatedInvite),
        session: toScannerSessionDomain(sessionRow),
        allowedGates,
      };
    });
  }

  async findActiveSessionByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<{
    readonly session: EventGateScannerSession;
    readonly invite: EventGateInvite;
    readonly allowedGates: readonly EventGate[];
  } | null> {
    const row = await this.prisma.eventGateScannerSession.findUnique({
      where: { tokenHash },
      include: { invite: true },
    });
    if (!row) return null;
    if (row.revokedAt || row.invite.revokedAt) return null;
    if (row.expiresAt.getTime() <= now.getTime()) return null;

    const eventGates = await this.listGates(row.eventId);
    const invite = toInviteDomain(row.invite);
    return {
      session: toScannerSessionDomain(row),
      invite,
      allowedGates: resolveAllowedGatesForInvite(invite, eventGates),
    };
  }

  async listScannerSessions(eventId: string): Promise<EventGateScannerSession[]> {
    if (!isUuid(eventId)) return [];
    const rows = await this.prisma.eventGateScannerSession.findMany({
      where: { eventId },
      orderBy: [{ revokedAt: "asc" }, { createdAt: "desc" }],
    });
    return rows.map(toScannerSessionDomain);
  }

  async switchSessionGate(
    sessionId: string,
    gateId: string | null,
    now: Date,
  ): Promise<EventGateScannerSession | null> {
    if (!isUuid(sessionId)) return null;
    const updated = await this.prisma.eventGateScannerSession.update({
      where: { id: sessionId },
      data: { gateId, lastSeenAt: now },
    });
    return toScannerSessionDomain(updated);
  }

  async revokeScannerSession(
    eventId: string,
    sessionId: string,
    now: Date,
  ): Promise<EventGateScannerSession | null> {
    if (!isUuid(eventId) || !isUuid(sessionId)) return null;
    const existing = await this.prisma.eventGateScannerSession.findFirst({
      where: { id: sessionId, eventId },
    });
    if (!existing) return null;
    const updated = await this.prisma.eventGateScannerSession.update({
      where: { id: sessionId },
      data: { revokedAt: existing.revokedAt ?? now },
    });
    return toScannerSessionDomain(updated);
  }

  // ---------- Atomic Gate Check-In & Re-Entry ----------

  async scanPassAtGateAtomic(input: {
    eventId: string;
    passId?: string | undefined;
    ticketCode?: string | undefined;
    gateId?: string | null | undefined;
    mode: GateScanMode;
    scannerSessionId?: string | null | undefined;
    actorUserId?: string | null | undefined;
    staffName?: string | null | undefined;
    clientScanId?: string | undefined;
    syncedFromOffline?: boolean | undefined;
    scannedAt: Date;
    now: Date;
  }): Promise<GateScanAttemptResult> {
    return this.prisma.$transaction(async (tx) => {
      // Idempotency for offline batch sync retries
      if (input.clientScanId) {
        const priorLog = await tx.ticketCheckInLog.findFirst({
          where: {
            eventId: input.eventId,
            clientScanId: input.clientScanId,
          },
          orderBy: { createdAt: "desc" },
        });
        if (priorLog && priorLog.passId) {
          const priorPass = await tx.ticketPass.findUnique({
            where: { id: priorLog.passId },
          });
          if (priorPass) {
            return {
              outcome: mapLogActionToOutcome(priorLog.action),
              pass: toPassDomain(priorPass),
              deduped: true,
            };
          }
        }
      }

      const allGateRows = await tx.eventGate.findMany({
        where: { eventId: input.eventId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      });
      const allGates = allGateRows.map(toGateDomain);
      const gate = input.gateId
        ? allGates.find((g) => g.id === input.gateId) ?? null
        : null;

      const passRow =
        input.passId && isUuid(input.passId)
          ? await tx.ticketPass.findUnique({ where: { id: input.passId } })
          : input.ticketCode
            ? await tx.ticketPass.findUnique({
                where: { ticketCode: input.ticketCode.toUpperCase() },
              })
            : null;

      if (!passRow) {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: null,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "REJECTED_INVALID",
            ticketCode: input.ticketCode?.slice(0, 40) ?? null,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });
        return { outcome: "not_found", gate };
      }

      const passDomain = toPassDomain(passRow);
      const decision = evaluateGateScanDecision({
        pass: {
          eventId: passDomain.eventId,
          tierId: passDomain.tierId,
          status: passDomain.status,
          isInside: passRow.isInside,
        },
        eventId: input.eventId,
        gate,
        allGates,
        mode: input.mode,
      });

      const resolvePreviousGateName = (lastGateId: string | null): string | null => {
        if (!lastGateId) return null;
        return allGates.find((g) => g.id === lastGateId)?.name ?? null;
      };

      if (decision.outcome === "wrong_event") {
        return { outcome: "wrong_event", pass: passDomain, gate };
      }

      if (decision.outcome === "cancelled") {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: passRow.id,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "REJECTED_CANCELLED",
            ticketCode: passRow.ticketCode,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });
        return { outcome: "cancelled", pass: passDomain, gate };
      }

      if (decision.outcome === "gate_paused") {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: passRow.id,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "REJECTED_PAUSED_GATE",
            ticketCode: passRow.ticketCode,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });
        return { outcome: "gate_paused", pass: passDomain, gate };
      }

      if (decision.outcome === "wrong_gate") {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: passRow.id,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "REJECTED_WRONG_GATE",
            ticketCode: passRow.ticketCode,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });
        return {
          outcome: "wrong_gate",
          pass: passDomain,
          gate,
          suggestedGates: decision.suggestedGates,
        };
      }

      if (decision.outcome === "not_checked_in") {
        return { outcome: "not_checked_in", pass: passDomain, gate };
      }

      if (decision.outcome === "already_checked_in") {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: passRow.id,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "REJECTED_DUPLICATE",
            ticketCode: passRow.ticketCode,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });
        return {
          outcome: "already_checked_in",
          pass: passDomain,
          gate,
          previousGateName: resolvePreviousGateName(passRow.lastGateId),
        };
      }

      if (decision.outcome === "allow_check_out") {
        const updated = await tx.ticketPass.updateMany({
          where: { id: passRow.id, status: "CHECKED_IN", isInside: true },
          data: {
            isInside: false,
            ...(gate ? { lastGateId: gate.id } : {}),
          },
        });
        const fresh = await tx.ticketPass.findUniqueOrThrow({
          where: { id: passRow.id },
        });
        if (updated.count === 0) {
          return { outcome: "not_checked_in", pass: toPassDomain(fresh), gate };
        }

        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: fresh.id,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "CHECK_OUT",
            ticketCode: fresh.ticketCode,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });

        if (input.scannerSessionId) {
          await tx.eventGateScannerSession.update({
            where: { id: input.scannerSessionId },
            data: { scansCount: { increment: 1 }, lastSeenAt: input.now },
          });
        }

        return { outcome: "checked_out", pass: toPassDomain(fresh), gate };
      }

      // allow_check_in (first-time entry or authorized re-entry)
      const updated = decision.isReentry
        ? await tx.ticketPass.updateMany({
            where: { id: passRow.id, status: "CHECKED_IN", isInside: false },
            data: {
              isInside: true,
              ...(gate ? { lastGateId: gate.id } : {}),
            },
          })
        : await tx.ticketPass.updateMany({
            where: { id: passRow.id, status: "ISSUED" },
            data: {
              status: "CHECKED_IN",
              isInside: true,
              checkedInAt: input.scannedAt,
              checkedInBy: isUuid(input.actorUserId) ? input.actorUserId : null,
              lastGateId: gate?.id ?? null,
              ...(input.clientScanId ? { clientScanId: input.clientScanId } : {}),
            },
          });

      const fresh = await tx.ticketPass.findUniqueOrThrow({
        where: { id: passRow.id },
      });

      if (updated.count === 0) {
        // Two gates scanned the exact same QR within the same millisecond!
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.eventId,
            passId: fresh.id,
            gateId: gate?.id ?? null,
            scannerSessionId: input.scannerSessionId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName ?? null,
            action: "REJECTED_DUPLICATE",
            ticketCode: fresh.ticketCode,
            clientScanId: input.clientScanId ?? null,
            syncedFromOffline: Boolean(input.syncedFromOffline),
            scannedAt: input.scannedAt,
          },
        });
        return {
          outcome: "already_checked_in",
          pass: toPassDomain(fresh),
          gate,
          previousGateName: resolvePreviousGateName(fresh.lastGateId),
        };
      }

      await tx.ticketCheckInLog.create({
        data: {
          eventId: input.eventId,
          passId: fresh.id,
          gateId: gate?.id ?? null,
          scannerSessionId: input.scannerSessionId ?? null,
          actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
          staffName: input.staffName ?? null,
          action: "CHECK_IN",
          ticketCode: fresh.ticketCode,
          clientScanId: input.clientScanId ?? null,
          syncedFromOffline: Boolean(input.syncedFromOffline),
          scannedAt: input.scannedAt,
        },
      });

      if (input.scannerSessionId) {
        await tx.eventGateScannerSession.update({
          where: { id: input.scannerSessionId },
          data: { scansCount: { increment: 1 }, lastSeenAt: input.now },
        });
      }

      await tx.outbox.create({
        data: {
          aggregateType: "ticket_pass",
          aggregateId: fresh.id,
          eventType: "ticketing.pass.checked_in",
          payload: {
            passId: fresh.id,
            eventId: fresh.eventId,
            ticketCode: fresh.ticketCode,
            gateId: gate?.id ?? null,
            gateName: gate?.name ?? null,
            staffName: input.staffName ?? null,
            isReentry: decision.isReentry,
            checkedInAt: input.scannedAt.toISOString(),
          },
        },
      });

      return {
        outcome: "checked_in",
        pass: toPassDomain(fresh),
        isReentry: decision.isReentry,
        gate,
      };
    });
  }

  // ---------- Live Entrances Control Room Telemetry ----------

  async getEventGateTelemetry(
    eventId: string,
    now: Date,
  ): Promise<EventGateTelemetry> {
    if (!isUuid(eventId)) {
      return {
        eventId,
        totalIssued: 0,
        totalCheckedIn: 0,
        totalCurrentlyInside: 0,
        totalDuplicateAttempts: 0,
        totalWrongGateAttempts: 0,
        activeStaffCount: 0,
        gates: [],
        recentAlerts: [],
      };
    }

    const [gates, passes, sessions, logs, recentAlertRows] = await Promise.all([
      this.listGates(eventId),
      this.prisma.ticketPass.findMany({
        where: { eventId, status: { not: "CANCELLED" } },
        select: { status: true, isInside: true, lastGateId: true },
      }),
      this.prisma.eventGateScannerSession.findMany({
        where: {
          eventId,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true, gateId: true },
      }),
      this.prisma.ticketCheckInLog.findMany({
        where: { eventId },
        select: { gateId: true, action: true, scannedAt: true },
      }),
      this.prisma.ticketCheckInLog.findMany({
        where: {
          eventId,
          action: {
            in: [
              "REJECTED_DUPLICATE",
              "REJECTED_WRONG_GATE",
              "REJECTED_PAUSED_GATE",
              "REJECTED_CANCELLED",
            ],
          },
        },
        orderBy: { scannedAt: "desc" },
        take: 20,
      }),
    ]);

    let totalIssued = 0;
    let totalCheckedIn = 0;
    let totalCurrentlyInside = 0;
    const insideByGate = new Map<string, number>();

    for (const p of passes) {
      totalIssued += 1;
      if (p.status === "CHECKED_IN") {
        totalCheckedIn += 1;
        if (p.isInside) {
          totalCurrentlyInside += 1;
          if (p.lastGateId) {
            insideByGate.set(
              p.lastGateId,
              (insideByGate.get(p.lastGateId) ?? 0) + 1,
            );
          }
        }
      }
    }

    const staffByGate = new Map<string, number>();
    for (const s of sessions) {
      if (s.gateId) {
        staffByGate.set(s.gateId, (staffByGate.get(s.gateId) ?? 0) + 1);
      }
    }

    const statsByGate = new Map<
      string,
      {
        checkedIn: number;
        checkedOut: number;
        duplicates: number;
        wrongGate: number;
        lastScanAt: Date | null;
      }
    >();

    let totalDuplicateAttempts = 0;
    let totalWrongGateAttempts = 0;

    for (const log of logs) {
      if (log.action === "REJECTED_DUPLICATE") totalDuplicateAttempts += 1;
      if (log.action === "REJECTED_WRONG_GATE") totalWrongGateAttempts += 1;

      if (!log.gateId) continue;
      let bucket = statsByGate.get(log.gateId);
      if (!bucket) {
        bucket = {
          checkedIn: 0,
          checkedOut: 0,
          duplicates: 0,
          wrongGate: 0,
          lastScanAt: null,
        };
        statsByGate.set(log.gateId, bucket);
      }
      if (log.action === "CHECK_IN") bucket.checkedIn += 1;
      else if (log.action === "CHECK_OUT") bucket.checkedOut += 1;
      else if (log.action === "REJECTED_DUPLICATE") bucket.duplicates += 1;
      else if (log.action === "REJECTED_WRONG_GATE") bucket.wrongGate += 1;

      if (!bucket.lastScanAt || log.scannedAt > bucket.lastScanAt) {
        bucket.lastScanAt = log.scannedAt;
      }
    }

    const gateTelemetry: GateTelemetryItem[] = gates.map((gate) => {
      const s = statsByGate.get(gate.id);
      return {
        gate,
        checkedInCount: s?.checkedIn ?? 0,
        checkedOutCount: s?.checkedOut ?? 0,
        currentlyInsideCount: insideByGate.get(gate.id) ?? 0,
        duplicateAttempts: s?.duplicates ?? 0,
        wrongGateAttempts: s?.wrongGate ?? 0,
        activeStaffCount: staffByGate.get(gate.id) ?? 0,
        lastScanAt: s?.lastScanAt ?? null,
      };
    });

    return {
      eventId,
      totalIssued,
      totalCheckedIn,
      totalCurrentlyInside,
      totalDuplicateAttempts,
      totalWrongGateAttempts,
      activeStaffCount: sessions.length,
      gates: gateTelemetry,
      recentAlerts: recentAlertRows.map(toLogDomain),
    };
  }
}

// ---------- Internal Mappers ----------

function resolveAllowedGatesForInvite(
  invite: EventGateInvite,
  allGates: readonly EventGate[],
): EventGate[] {
  if (invite.gateId) {
    const pinned = allGates.find((g) => g.id === invite.gateId);
    return pinned ? [pinned] : [];
  }
  if (invite.allowedGateIds.length > 0) {
    const allowedSet = new Set(invite.allowedGateIds);
    return allGates.filter((g) => allowedSet.has(g.id));
  }
  return [...allGates];
}

function mapLogActionToOutcome(
  action: GateCheckInAction,
): GateScanAttemptResult["outcome"] {
  switch (action) {
    case "CHECK_IN":
      return "checked_in";
    case "CHECK_OUT":
      return "checked_out";
    case "REJECTED_DUPLICATE":
      return "already_checked_in";
    case "REJECTED_WRONG_GATE":
      return "wrong_gate";
    case "REJECTED_PAUSED_GATE":
      return "gate_paused";
    case "REJECTED_CANCELLED":
      return "cancelled";
    default:
      return "not_found";
  }
}

function toGateDomain(row: PrismaEventGate): EventGate {
  return {
    id: row.id,
    eventId: row.eventId,
    name: row.name,
    code: row.code,
    zoneLabel: row.zoneLabel,
    allowedTierIds: row.allowedTierIds,
    allowReentry: row.allowReentry,
    status: row.status as EventGateStatus,
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toInviteDomain(row: PrismaEventGateInvite): EventGateInvite {
  return {
    id: row.id,
    eventId: row.eventId,
    gateId: row.gateId,
    allowedGateIds: row.allowedGateIds,
    label: row.label,
    inviteCode: row.inviteCode,
    maxDevices: row.maxDevices,
    claimedCount: row.claimedCount,
    createdBy: row.createdBy,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toScannerSessionDomain(row: PrismaScannerSession): EventGateScannerSession {
  return {
    id: row.id,
    eventId: row.eventId,
    inviteId: row.inviteId,
    gateId: row.gateId,
    staffName: row.staffName,
    deviceLabel: row.deviceLabel,
    userId: row.userId,
    scansCount: row.scansCount,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

function toLogDomain(row: PrismaCheckInLog): TicketCheckInLogEntry {
  return {
    id: row.id,
    eventId: row.eventId,
    passId: row.passId,
    gateId: row.gateId,
    scannerSessionId: row.scannerSessionId,
    actorUserId: row.actorUserId,
    staffName: row.staffName,
    action: row.action as GateCheckInAction,
    ticketCode: row.ticketCode,
    clientScanId: row.clientScanId,
    syncedFromOffline: row.syncedFromOffline,
    scannedAt: row.scannedAt,
    createdAt: row.createdAt,
  };
}

function toPassDomain(row: PrismaPass): TicketPass {
  return {
    id: row.id,
    orderId: row.orderId,
    eventId: row.eventId,
    userId: row.userId,
    tierId: row.tierId,
    tierName: row.tierName,
    venueItemId: row.venueItemId,
    sectionName: row.sectionName,
    tableLabel: row.tableLabel,
    tableNumber: row.tableNumber,
    seatId: row.seatId,
    seatLabel: row.seatLabel,
    ticketCode: row.ticketCode,
    qrPayload: row.qrPayload,
    keyVersion: row.keyVersion,
    attendeeName: row.attendeeName,
    attendeeEmail: row.attendeeEmail,
    unitPriceMinor: row.unitPriceMinor,
    currency: row.currency.trim(),
    status: row.status as TicketPassStatus,
    checkedInAt: row.checkedInAt,
    checkedInBy: row.checkedInBy,
    clientScanId: row.clientScanId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
