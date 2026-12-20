import { Injectable } from "@nestjs/common";
import {
  type EventGate as PrismaEventGate,
  type EventScannerAssignment as PrismaAssignment,
  type EventScannerStaff as PrismaScannerStaff,
  type TicketPass as PrismaPass,
} from "@prisma/client";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import type {
  EventGate,
  EventGateStatus,
  GateCheckInAction,
  GateScanMode,
  SuggestedGateRef,
} from "../domain/gate-checkin.js";
import {
  deriveOrderPaymentStatus,
  evaluateAuthoritativeTicketVerification,
  type EventScannerAssignment,
  type EventScannerStaff,
  type EventScannerStaffWithStats,
  type OrganiserCheckInActivityRow,
  type OrganiserCheckInAttendeeRow,
  type OrganiserCheckInDashboard,
  type OrganiserStaffPerformanceRow,
  type ScannerStaffStatus,
} from "../domain/scanner-staff.js";
import type {
  TicketOrderStatus,
  TicketPass,
  TicketPassStatus,
  TicketPaymentMethod,
} from "../domain/ticketing.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string | undefined | null): value is string {
  return Boolean(value && UUID_REGEX.test(value));
}

export interface AuthoritativeScanAttemptResult {
  readonly outcome:
    | "checked_in"
    | "checked_out"
    | "already_checked_in"
    | "not_checked_in"
    | "wrong_gate"
    | "gate_paused"
    | "pending_payment"
    | "failed_payment"
    | "refunded"
    | "cancelled"
    | "wrong_event"
    | "not_found";
  readonly reason: string;
  readonly paymentVerified: boolean;
  readonly isReentry?: boolean | undefined;
  readonly eventTitle?: string | undefined;
  readonly pass?: TicketPass | undefined;
  readonly gate?: EventGate | null | undefined;
  readonly previousGateName?: string | null | undefined;
  readonly previousCheckedInAt?: Date | null | undefined;
  readonly suggestedGates?: readonly SuggestedGateRef[] | undefined;
  readonly deduped?: boolean | undefined;
}

@Injectable()
export class ScannerStaffRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- Organizer Staff CRUD & Assignments ----------

  async findUserDisplayById(userId: string): Promise<{
    readonly displayName: string | null;
    readonly firstName: string | null;
    readonly lastName: string | null;
  } | null> {
    if (!isUuid(userId)) return null;
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { displayName: true, firstName: true, lastName: true },
    });
  }

  async findExistingUserByEmail(email: string): Promise<{
    readonly id: string;
    readonly email: string | null;
    readonly displayName: string | null;
    readonly firstName: string | null;
    readonly lastName: string | null;
  } | null> {
    return this.prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: {
        id: true,
        email: true,
        displayName: true,
        firstName: true,
        lastName: true,
      },
    });
  }

  async listOrganiserEvents(organiserId: string): Promise<
    Array<{
      readonly eventId: string;
      readonly title: string;
      readonly startDate: Date;
      readonly time: string;
      readonly location: string;
      readonly coverImage: string | null;
    }>
  > {
    if (!isUuid(organiserId)) return [];
    const orgMemberships = await this.prisma.organisationMember.findMany({
      where: { userId: organiserId },
      select: { organisationId: true },
    });
    const orgIds = orgMemberships.map((m) => m.organisationId);

    return this.prisma.event.findMany({
      where: {
        OR: [
          { posterId: organiserId },
          ...(orgIds.length > 0 ? [{ organisationId: { in: orgIds } }] : []),
        ],
      },
      select: {
        eventId: true,
        title: true,
        startDate: true,
        time: true,
        location: true,
        coverImage: true,
      },
      orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    });
  }

  async upsertScannerStaff(input: {
    organiserId: string;
    email: string;
    name: string;
    existingUserId: string | null;
    inviteTokenHash: string;
    inviteExpiresAt: Date;
    eventIds: readonly string[];
  }): Promise<{
    readonly staff: EventScannerStaffWithStats;
    readonly isExistingRecord: boolean;
  }> {
    const normalizedEmail = input.email.trim().toLowerCase();
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.eventScannerStaff.findUnique({
        where: {
          organiserId_email: {
            organiserId: input.organiserId,
            email: normalizedEmail,
          },
        },
      });

      const staffRow = existing
        ? await tx.eventScannerStaff.update({
            where: { id: existing.id },
            data: {
              name: input.name.trim() || existing.name,
              userId: existing.userId ?? input.existingUserId,
              status: existing.passwordHash ? "ACTIVE" : "INVITED",
              inviteTokenHash: existing.passwordHash
                ? existing.inviteTokenHash
                : input.inviteTokenHash,
              inviteExpiresAt: existing.passwordHash
                ? existing.inviteExpiresAt
                : input.inviteExpiresAt,
            },
          })
        : await tx.eventScannerStaff.create({
            data: {
              organiserId: input.organiserId,
              userId: input.existingUserId,
              email: normalizedEmail,
              name: input.name.trim() || normalizedEmail.split("@")[0] || "Scanner Staff",
              role: "TICKET_SCANNER",
              status: "INVITED",
              inviteTokenHash: input.inviteTokenHash,
              inviteExpiresAt: input.inviteExpiresAt,
            },
          });

      if (input.eventIds.length > 0) {
        const uniqueIds = [...new Set(input.eventIds.filter(isUuid))];
        for (const eventId of uniqueIds) {
          await tx.eventScannerAssignment.upsert({
            where: {
              staffId_eventId: { staffId: staffRow.id, eventId },
            },
            create: {
              staffId: staffRow.id,
              eventId,
              isActive: true,
            },
            update: {
              isActive: true,
            },
          });
        }
      }

      const full = await this.loadStaffWithStatsInTx(tx, staffRow.id);
      return {
        staff: full!,
        isExistingRecord: Boolean(existing),
      };
    });
  }

  async listStaffForOrganiser(
    organiserId: string,
  ): Promise<EventScannerStaffWithStats[]> {
    if (!isUuid(organiserId)) return [];
    const rows = await this.prisma.eventScannerStaff.findMany({
      where: { organiserId },
      include: {
        assignments: {
          where: { isActive: true },
          include: {
            event: {
              select: {
                eventId: true,
                title: true,
                startDate: true,
                time: true,
                location: true,
                coverImage: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
        _count: {
          select: {
            checkInLogs: {
              where: { action: "CHECK_IN" },
            },
          },
        },
      },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    });

    return rows.map((row) => ({
      ...toStaffDomain(row),
      assignments: row.assignments.map((a) => toAssignmentDomain(a, a.event)),
      totalScansCount: row._count.checkInLogs,
    }));
  }

  async findStaffOwnedByOrganiser(
    organiserId: string,
    staffId: string,
  ): Promise<EventScannerStaffWithStats | null> {
    if (!isUuid(organiserId) || !isUuid(staffId)) return null;
    const row = await this.prisma.eventScannerStaff.findFirst({
      where: { id: staffId, organiserId },
    });
    if (!row) return null;
    return this.loadStaffWithStatsInTx(this.prisma, row.id);
  }

  async updateStaff(input: {
    organiserId: string;
    staffId: string;
    name?: string | undefined;
    status?: ScannerStaffStatus | undefined;
    eventIds?: readonly string[] | undefined;
    now: Date;
  }): Promise<EventScannerStaffWithStats | null> {
    if (!isUuid(input.organiserId) || !isUuid(input.staffId)) return null;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.eventScannerStaff.findFirst({
        where: { id: input.staffId, organiserId: input.organiserId },
      });
      if (!existing) return null;

      await tx.eventScannerStaff.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
      });

      // Immediately revoke active sessions whenever deactivated
      if (input.status === "INACTIVE") {
        await tx.eventScannerAuthSession.updateMany({
          where: { staffId: existing.id, revokedAt: null },
          data: { revokedAt: input.now },
        });
      }

      if (input.eventIds !== undefined) {
        const nextIds = new Set(input.eventIds.filter(isUuid));
        const current = await tx.eventScannerAssignment.findMany({
          where: { staffId: existing.id },
          select: { id: true, eventId: true },
        });

        for (const row of current) {
          if (!nextIds.has(row.eventId)) {
            await tx.eventScannerAssignment.delete({ where: { id: row.id } });
          }
        }
        for (const eventId of nextIds) {
          await tx.eventScannerAssignment.upsert({
            where: { staffId_eventId: { staffId: existing.id, eventId } },
            create: { staffId: existing.id, eventId, isActive: true },
            update: { isActive: true },
          });
        }
      }

      return this.loadStaffWithStatsInTx(tx, existing.id);
    });
  }

  async resetStaffAccess(input: {
    organiserId: string;
    staffId: string;
    inviteTokenHash: string;
    inviteExpiresAt: Date;
    now: Date;
  }): Promise<EventScannerStaffWithStats | null> {
    if (!isUuid(input.organiserId) || !isUuid(input.staffId)) return null;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.eventScannerStaff.findFirst({
        where: { id: input.staffId, organiserId: input.organiserId },
      });
      if (!existing) return null;

      await tx.eventScannerAuthSession.updateMany({
        where: { staffId: existing.id, revokedAt: null },
        data: { revokedAt: input.now },
      });

      await tx.eventScannerStaff.update({
        where: { id: existing.id },
        data: {
          passwordHash: null,
          status: "INVITED",
          inviteTokenHash: input.inviteTokenHash,
          inviteExpiresAt: input.inviteExpiresAt,
        },
      });

      return this.loadStaffWithStatsInTx(tx, existing.id);
    });
  }

  async deleteStaff(organiserId: string, staffId: string): Promise<boolean> {
    if (!isUuid(organiserId) || !isUuid(staffId)) return false;
    const deleted = await this.prisma.eventScannerStaff.deleteMany({
      where: { id: staffId, organiserId },
    });
    return deleted.count > 0;
  }

  // ---------- Scanner Staff Auth & Sessions ----------

  async acceptInviteAndActivate(input: {
    inviteTokenHash: string;
    passwordHash: string;
    sessionTokenHash: string;
    sessionExpiresAt: Date;
    now: Date;
  }): Promise<EventScannerStaffWithStats | null> {
    return this.prisma.$transaction(async (tx) => {
      const staffRow = await tx.eventScannerStaff.findUnique({
        where: { inviteTokenHash: input.inviteTokenHash },
      });
      if (!staffRow) return null;
      if (staffRow.status === "INACTIVE") {
        throw AppError.forbidden("This scanner staff account has been deactivated by the organizer.");
      }
      if (
        staffRow.inviteExpiresAt &&
        staffRow.inviteExpiresAt.getTime() <= input.now.getTime()
      ) {
        throw AppError.forbidden("This invitation link has expired. Ask the organizer to reset your access.");
      }

      await tx.eventScannerStaff.update({
        where: { id: staffRow.id },
        data: {
          passwordHash: input.passwordHash,
          status: "ACTIVE",
          inviteTokenHash: null,
          inviteExpiresAt: null,
          lastLoginAt: input.now,
        },
      });

      await tx.eventScannerAuthSession.create({
        data: {
          staffId: staffRow.id,
          tokenHash: input.sessionTokenHash,
          expiresAt: input.sessionExpiresAt,
          lastSeenAt: input.now,
        },
      });

      return this.loadStaffWithStatsInTx(tx, staffRow.id);
    });
  }

  async findStaffCandidatesByEmail(email: string): Promise<
    Array<{
      readonly id: string;
      readonly email: string;
      readonly name: string;
      readonly status: ScannerStaffStatus;
      readonly passwordHash: string | null;
      readonly userId: string | null;
    }>
  > {
    const rows = await this.prisma.eventScannerStaff.findMany({
      where: { email: email.trim().toLowerCase() },
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    });
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      name: r.name,
      status: r.status as ScannerStaffStatus,
      passwordHash: r.passwordHash,
      userId: r.userId,
    }));
  }

  async findStaffByUserId(userId: string): Promise<EventScannerStaffWithStats[]> {
    if (!isUuid(userId)) return [];
    const rows = await this.prisma.eventScannerStaff.findMany({
      where: { userId, status: { in: ["ACTIVE", "INVITED"] } },
      orderBy: { updatedAt: "desc" },
    });
    const out: EventScannerStaffWithStats[] = [];
    for (const row of rows) {
      const full = await this.loadStaffWithStatsInTx(this.prisma, row.id);
      if (full) out.push(full);
    }
    return out;
  }

  async createAuthSession(input: {
    staffId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<EventScannerStaffWithStats> {
    return this.prisma.$transaction(async (tx) => {
      await tx.eventScannerStaff.update({
        where: { id: input.staffId },
        data: {
          status: "ACTIVE",
          lastLoginAt: input.now,
        },
      });
      await tx.eventScannerAuthSession.create({
        data: {
          staffId: input.staffId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          lastSeenAt: input.now,
        },
      });
      return (await this.loadStaffWithStatsInTx(tx, input.staffId))!;
    });
  }

  async findActiveStaffBySessionTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<{
    readonly sessionId: string;
    readonly staff: EventScannerStaffWithStats;
  } | null> {
    const sessionRow = await this.prisma.eventScannerAuthSession.findUnique({
      where: { tokenHash },
      include: { staff: true },
    });
    if (!sessionRow) return null;
    if (sessionRow.revokedAt) return null;
    if (sessionRow.expiresAt.getTime() <= now.getTime()) return null;
    if (sessionRow.staff.status !== "ACTIVE") return null;

    await this.prisma.eventScannerAuthSession
      .update({
        where: { id: sessionRow.id },
        data: { lastSeenAt: now },
      })
      .catch(() => {});

    const full = await this.loadStaffWithStatsInTx(this.prisma, sessionRow.staffId);
    if (!full) return null;
    return { sessionId: sessionRow.id, staff: full };
  }

  async revokeAuthSessionByTokenHash(tokenHash: string, now: Date): Promise<void> {
    await this.prisma.eventScannerAuthSession.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  // ---------- Authoritative Payment-Verified Atomic Check-In ----------

  async verifyAndCheckInPassAtomic(input: {
    selectedEventId: string;
    passId?: string | undefined;
    ticketCode?: string | undefined;
    gateId?: string | null | undefined;
    mode: GateScanMode;
    scannerStaffId?: string | null | undefined;
    actorUserId?: string | null | undefined;
    staffName: string;
    staffEmail?: string | null | undefined;
    clientScanId?: string | undefined;
    scannedAt: Date;
  }): Promise<AuthoritativeScanAttemptResult> {
    return this.prisma.$transaction(async (tx) => {
      if (input.clientScanId) {
        const priorLog = await tx.ticketCheckInLog.findFirst({
          where: {
            eventId: input.selectedEventId,
            clientScanId: input.clientScanId,
          },
          orderBy: { createdAt: "desc" },
        });
        if (priorLog?.passId) {
          const priorPass = await tx.ticketPass.findUnique({
            where: { id: priorLog.passId },
            include: { event: { select: { title: true } } },
          });
          if (priorPass) {
            return {
              outcome: mapActionToOutcome(priorLog.action as GateCheckInAction),
              reason: "Scan already recorded.",
              paymentVerified: priorLog.action === "CHECK_IN" || priorLog.action === "CHECK_OUT",
              eventTitle: priorPass.event.title,
              pass: toPassDomain(priorPass),
              previousCheckedInAt: priorPass.checkedInAt,
              deduped: true,
            };
          }
        }
      }

      const [allGateRows, passRow] = await Promise.all([
        tx.eventGate.findMany({
          where: { eventId: input.selectedEventId },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        }),
        input.passId && isUuid(input.passId)
          ? tx.ticketPass.findUnique({
              where: { id: input.passId },
              include: {
                event: { select: { title: true } },
                order: {
                  include: {
                    paymentIntent: { select: { status: true } },
                  },
                },
              },
            })
          : input.ticketCode
            ? tx.ticketPass.findUnique({
                where: { ticketCode: input.ticketCode.toUpperCase() },
                include: {
                  event: { select: { title: true } },
                  order: {
                    include: {
                      paymentIntent: { select: { status: true } },
                    },
                  },
                },
              })
            : Promise.resolve(null),
      ]);

      const allGates = allGateRows.map(toGateDomain);
      const gate = input.gateId
        ? allGates.find((g) => g.id === input.gateId) ?? null
        : null;

      if (!passRow) {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.selectedEventId,
            passId: null,
            gateId: gate?.id ?? null,
            scannerStaffId: input.scannerStaffId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName,
            staffEmail: input.staffEmail ?? null,
            action: "REJECTED_INVALID",
            ticketCode: input.ticketCode?.slice(0, 40) ?? null,
            clientScanId: input.clientScanId ?? null,
            scannedAt: input.scannedAt,
          },
        });
        return {
          outcome: "not_found",
          reason: "Invalid ticket code. No ticket matching this code exists.",
          paymentVerified: false,
          gate,
        };
      }

      const passDomain = toPassDomain(passRow);
      const decision = evaluateAuthoritativeTicketVerification({
        selectedEventId: input.selectedEventId,
        pass: {
          eventId: passRow.eventId,
          tierId: passRow.tierId,
          status: passRow.status as TicketPassStatus,
          isInside: passRow.isInside,
        },
        order: {
          status: passRow.order.status as TicketOrderStatus | "REFUNDED",
          totalPriceMinor: passRow.order.totalPriceMinor,
          paymentMethod: passRow.order.paymentMethod,
        },
        paymentIntent: passRow.order.paymentIntent,
        gate,
        allGates,
        mode: input.mode,
      });

      const previousGateName = passRow.lastGateId
        ? allGates.find((g) => g.id === passRow.lastGateId)?.name ?? null
        : null;

      const writeLog = async (action: GateCheckInAction) => {
        await tx.ticketCheckInLog.create({
          data: {
            eventId: input.selectedEventId,
            passId: passRow.id,
            gateId: gate?.id ?? null,
            scannerStaffId: input.scannerStaffId ?? null,
            actorUserId: isUuid(input.actorUserId) ? input.actorUserId : null,
            staffName: input.staffName,
            staffEmail: input.staffEmail ?? null,
            action,
            ticketCode: passRow.ticketCode,
            clientScanId: input.clientScanId ?? null,
            scannedAt: input.scannedAt,
          },
        });
      };

      if (decision.outcome === "wrong_event") {
        return {
          outcome: "wrong_event",
          reason: "This ticket belongs to a different event.",
          paymentVerified: false,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "pending_payment") {
        await writeLog("REJECTED_PENDING_PAYMENT");
        return {
          outcome: "pending_payment",
          reason: decision.reason,
          paymentVerified: false,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "failed_payment") {
        await writeLog("REJECTED_FAILED_PAYMENT");
        return {
          outcome: "failed_payment",
          reason: decision.reason,
          paymentVerified: false,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "refunded") {
        await writeLog("REJECTED_REFUNDED");
        return {
          outcome: "refunded",
          reason: decision.reason,
          paymentVerified: false,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "cancelled") {
        await writeLog("REJECTED_CANCELLED");
        return {
          outcome: "cancelled",
          reason: decision.reason,
          paymentVerified: false,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "gate_paused") {
        await writeLog("REJECTED_PAUSED_GATE");
        return {
          outcome: "gate_paused",
          reason: decision.reason,
          paymentVerified: true,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "wrong_gate") {
        await writeLog("REJECTED_WRONG_GATE");
        return {
          outcome: "wrong_gate",
          reason: decision.reason,
          paymentVerified: true,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
          suggestedGates: decision.suggestedGates,
        };
      }

      if (decision.outcome === "not_checked_in") {
        return {
          outcome: "not_checked_in",
          reason: decision.reason,
          paymentVerified: true,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
        };
      }

      if (decision.outcome === "already_checked_in") {
        await writeLog("REJECTED_DUPLICATE");
        return {
          outcome: "already_checked_in",
          reason: decision.reason,
          paymentVerified: true,
          eventTitle: passRow.event.title,
          pass: passDomain,
          gate,
          previousGateName,
          previousCheckedInAt: passRow.checkedInAt,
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
          return {
            outcome: "not_checked_in",
            reason: "Ticket is not currently checked in.",
            paymentVerified: true,
            eventTitle: passRow.event.title,
            pass: toPassDomain(fresh),
            gate,
          };
        }
        await writeLog("CHECK_OUT");
        return {
          outcome: "checked_out",
          reason: "Checked out for re-entry.",
          paymentVerified: true,
          eventTitle: passRow.event.title,
          pass: toPassDomain(fresh),
          gate,
        };
      }

      // Atomic check-in preventing simultaneous duplicate admissions across multiple scanners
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
        await writeLog("REJECTED_DUPLICATE");
        return {
          outcome: "already_checked_in",
          reason: "This ticket was just checked in by another scanner.",
          paymentVerified: true,
          eventTitle: passRow.event.title,
          pass: toPassDomain(fresh),
          gate,
          previousGateName: fresh.lastGateId
            ? allGates.find((g) => g.id === fresh.lastGateId)?.name ?? null
            : null,
          previousCheckedInAt: fresh.checkedInAt,
        };
      }

      await writeLog("CHECK_IN");
      await tx.outbox.create({
        data: {
          aggregateType: "ticket_pass",
          aggregateId: fresh.id,
          eventType: "ticketing.pass.checked_in",
          payload: {
            passId: fresh.id,
            eventId: fresh.eventId,
            ticketCode: fresh.ticketCode,
            scannerStaffId: input.scannerStaffId ?? null,
            staffEmail: input.staffEmail ?? null,
            staffName: input.staffName,
            gateId: gate?.id ?? null,
            gateName: gate?.name ?? null,
            checkedInAt: input.scannedAt.toISOString(),
          },
        },
      });

      return {
        outcome: "checked_in",
        reason: decision.isReentry
          ? "Payment confirmed. Re-entry recorded."
          : "Payment confirmed. Check-in recorded.",
        paymentVerified: true,
        isReentry: decision.isReentry,
        eventTitle: passRow.event.title,
        pass: toPassDomain(fresh),
        gate,
      };
    });
  }

  // ---------- Organizer Check-In Dashboard & Staff Activity ----------

  async getOrganiserCheckInDashboard(
    eventId: string,
  ): Promise<OrganiserCheckInDashboard | null> {
    if (!isUuid(eventId)) return null;

    const event = await this.prisma.event.findUnique({
      where: { eventId },
      select: { eventId: true, title: true },
    });
    if (!event) return null;

    const [passes, logs, gates] = await Promise.all([
      this.prisma.ticketPass.findMany({
        where: { eventId },
        include: {
          order: {
            select: {
              orderCode: true,
              status: true,
              totalPriceMinor: true,
              paymentMethod: true,
              paymentIntent: { select: { status: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.ticketCheckInLog.findMany({
        where: { eventId },
        include: {
          pass: {
            select: { userId: true, attendeeName: true },
          },
          scannerStaff: {
            select: { id: true, name: true, email: true, userId: true },
          },
          gate: {
            select: { name: true },
          },
        },
        orderBy: { scannedAt: "desc" },
        take: 250,
      }),
      this.prisma.eventGate.findMany({
        where: { eventId },
        select: { id: true, name: true },
      }),
    ]);

    const gateNameById = new Map(gates.map((g) => [g.id, g.name]));

    // Map latest successful check-in log per pass so each attendee shows WHO scanned them
    const latestCheckInByPassId = new Map<
      string,
      { staffName: string | null; staffEmail: string | null; gateName: string | null }
    >();
    for (const log of logs) {
      if (log.action === "CHECK_IN" && log.passId && !latestCheckInByPassId.has(log.passId)) {
        latestCheckInByPassId.set(log.passId, {
          staffName: log.scannerStaff?.name ?? log.staffName ?? null,
          staffEmail: log.scannerStaff?.email ?? log.staffEmail ?? null,
          gateName: log.gate?.name ?? (log.gateId ? gateNameById.get(log.gateId) ?? null : null),
        });
      }
    }

    let totalValidSold = 0;
    let totalCheckedIn = 0;
    let totalCancelled = 0;
    let totalRefunded = 0;

    const attendees: OrganiserCheckInAttendeeRow[] = passes.map((p) => {
      const paymentStatus = deriveOrderPaymentStatus({
        orderStatus: p.order.status,
        totalPriceMinor: p.order.totalPriceMinor,
        paymentMethod: p.order.paymentMethod,
        paymentIntentStatus: p.order.paymentIntent?.status ?? null,
      });

      let ticketStatus: OrganiserCheckInAttendeeRow["ticketStatus"];
      if (paymentStatus === "refunded") {
        ticketStatus = "refunded";
        totalRefunded += 1;
      } else if (p.status === "CANCELLED" || paymentStatus === "cancelled") {
        ticketStatus = "cancelled";
        totalCancelled += 1;
      } else if (paymentStatus === "pending" || paymentStatus === "failed") {
        ticketStatus = "pending_payment";
      } else if (p.status === "CHECKED_IN") {
        ticketStatus = "checked_in";
        totalValidSold += 1;
        totalCheckedIn += 1;
      } else {
        ticketStatus = "valid";
        totalValidSold += 1;
      }

      const scanMeta = latestCheckInByPassId.get(p.id);
      return {
        passId: p.id,
        orderId: p.orderId,
        orderCode: p.order.orderCode,
        attendeeId: p.userId,
        attendeeName: p.attendeeName,
        attendeeEmail: p.attendeeEmail,
        ticketCode: p.ticketCode,
        tierName: p.tierName,
        tableLabel: p.tableLabel,
        unitPriceMinor: p.unitPriceMinor,
        currency: p.currency.trim(),
        paymentMethod: p.order.paymentMethod as TicketPaymentMethod,
        paymentStatus,
        ticketStatus,
        checkedIn: p.status === "CHECKED_IN",
        checkedInAt: p.checkedInAt,
        checkedInByName: scanMeta?.staffName ?? null,
        checkedInByEmail: scanMeta?.staffEmail ?? null,
        gateName:
          scanMeta?.gateName ??
          (p.lastGateId ? gateNameById.get(p.lastGateId) ?? null : null),
        purchasedAt: p.createdAt,
      };
    });

    const totalNotCheckedIn = Math.max(0, totalValidSold - totalCheckedIn);
    const checkInPercentage =
      totalValidSold > 0
        ? Math.round((totalCheckedIn / totalValidSold) * 1000) / 10
        : 0;

    // Staff Performance aggregation (how many tickets each staff member checked in)
    const perfMap = new Map<
      string,
      {
        staffId: string | null;
        staffName: string;
        staffEmail: string | null;
        successfulCheckIns: number;
        rejectedAttempts: number;
        lastScanAt: Date | null;
      }
    >();

    const activity: OrganiserCheckInActivityRow[] = logs.map((log) => {
      const staffId = log.scannerStaff?.id ?? log.scannerStaffId ?? null;
      const staffEmail = log.scannerStaff?.email ?? log.staffEmail ?? null;
      const staffName =
        log.scannerStaff?.name ?? log.staffName ?? (staffEmail ? staffEmail.split("@")[0]! : "Organizer");
      const perfKey = staffId ?? staffEmail ?? `name:${staffName}`;

      let bucket = perfMap.get(perfKey);
      if (!bucket) {
        bucket = {
          staffId,
          staffName,
          staffEmail,
          successfulCheckIns: 0,
          rejectedAttempts: 0,
          lastScanAt: null,
        };
        perfMap.set(perfKey, bucket);
      }

      if (log.action === "CHECK_IN") {
        bucket.successfulCheckIns += 1;
      } else if (log.action !== "CHECK_OUT") {
        bucket.rejectedAttempts += 1;
      }
      if (!bucket.lastScanAt || log.scannedAt > bucket.lastScanAt) {
        bucket.lastScanAt = log.scannedAt;
      }

      return {
        id: log.id,
        eventId: log.eventId,
        passId: log.passId,
        ticketCode: log.ticketCode,
        attendeeId: log.pass?.userId ?? null,
        attendeeName: log.pass?.attendeeName ?? null,
        staffId,
        staffUserId: log.scannerStaff?.userId ?? log.actorUserId ?? null,
        staffName,
        staffEmail,
        gateName: log.gate?.name ?? null,
        action: log.action,
        syncedFromOffline: log.syncedFromOffline,
        scannedAt: log.scannedAt,
      };
    });

    const staffPerformance: OrganiserStaffPerformanceRow[] = [
      ...perfMap.values(),
    ].sort((a, b) => b.successfulCheckIns - a.successfulCheckIns);

    return {
      eventId: event.eventId,
      eventTitle: event.title,
      stats: {
        totalValidSold,
        totalCheckedIn,
        totalNotCheckedIn,
        totalCancelled,
        totalRefunded,
        checkInPercentage,
      },
      attendees,
      staffPerformance,
      activity,
    };
  }

  // ---------- Internal Helpers ----------

  private async loadStaffWithStatsInTx(
    db: Pick<PrismaService, "eventScannerStaff">,
    staffId: string,
  ): Promise<EventScannerStaffWithStats | null> {
    const row = await db.eventScannerStaff.findUnique({
      where: { id: staffId },
      include: {
        assignments: {
          where: { isActive: true },
          include: {
            event: {
              select: {
                eventId: true,
                title: true,
                startDate: true,
                time: true,
                location: true,
                coverImage: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        },
        _count: {
          select: {
            checkInLogs: {
              where: { action: "CHECK_IN" },
            },
          },
        },
      },
    });
    if (!row) return null;
    return {
      ...toStaffDomain(row),
      assignments: row.assignments.map((a) => toAssignmentDomain(a, a.event)),
      totalScansCount: row._count.checkInLogs,
    };
  }
}

function toStaffDomain(row: PrismaScannerStaff): EventScannerStaff {
  return {
    id: row.id,
    organiserId: row.organiserId,
    userId: row.userId,
    email: row.email,
    name: row.name,
    role: "TICKET_SCANNER",
    status: row.status as ScannerStaffStatus,
    hasPassword: Boolean(row.passwordHash),
    inviteExpiresAt: row.inviteExpiresAt,
    lastLoginAt: row.lastLoginAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toAssignmentDomain(
  row: PrismaAssignment,
  event: {
    eventId: string;
    title: string;
    startDate: Date;
    time: string;
    location: string;
    coverImage: string | null;
  },
): EventScannerAssignment {
  return {
    id: row.id,
    staffId: row.staffId,
    eventId: event.eventId,
    eventTitle: event.title,
    eventStartDate: event.startDate,
    eventTime: event.time,
    eventLocation: event.location,
    eventCoverImage: event.coverImage,
    gateId: row.gateId,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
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

function mapActionToOutcome(
  action: GateCheckInAction,
): AuthoritativeScanAttemptResult["outcome"] {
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
    case "REJECTED_PENDING_PAYMENT":
      return "pending_payment";
    case "REJECTED_FAILED_PAYMENT":
      return "failed_payment";
    case "REJECTED_REFUNDED":
      return "refunded";
    case "REJECTED_CANCELLED":
      return "cancelled";
    default:
      return "not_found";
  }
}
