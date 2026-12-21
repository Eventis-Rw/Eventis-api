import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable, Optional } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { parseCheckInInput } from "../domain/qr-signer.js";
import type { EventGuestSummary, TicketPass } from "../domain/ticketing.js";
import {
  TicketingRepository,
  type UserEventAttendanceStats,
} from "../infrastructure/ticketing.repository.js";
import { VenueRealtimeGateway } from "../infrastructure/venue-realtime.gateway.js";

import { assertEventManager, type TicketingActor } from "./event-access.helper.js";

export interface CheckInResult {
  readonly kind:
    | "checked_in"
    | "already_checked_in"
    | "reverted"
    | "cancelled"
    | "wrong_event"
    | "not_found";
  readonly pass?: TicketPass | undefined;
  readonly scannedEventId?: string | undefined;
  readonly ticketCode?: string | undefined;
}

export interface SigningPublicKeyInfo {
  readonly algorithm: "Ed25519";
  readonly keyVersion: number;
  readonly publicKeySpkiBase64: string;
}

@Injectable()
export class TicketCheckInService {
  constructor(
    private readonly repo: TicketingRepository,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    @Optional() private readonly realtime?: VenueRealtimeGateway,
  ) {}

  getPublicSigningKey(): SigningPublicKeyInfo {
    return {
      algorithm: "Ed25519",
      keyVersion: this.env.TICKET_SIGNING_KEY_VERSION,
      publicKeySpkiBase64: this.env.TICKET_SIGNING_PUBLIC_KEY,
    };
  }

  async getUserAttendanceStats(userId: string): Promise<UserEventAttendanceStats> {
    return this.repo.getUserAttendanceStats(userId);
  }

  async listEventGuests(
    actor: TicketingActor,
    eventId: string,
  ): Promise<{
    readonly passes: readonly TicketPass[];
    readonly summary: EventGuestSummary;
  }> {
    await assertEventManager(this.repo, eventId, actor);
    return this.repo.listEventGuests(eventId);
  }

  async scanAndCheckIn(
    actor: TicketingActor,
    eventId: string,
    input: {
      rawQrOrCode: string;
      clientScanId?: string | undefined;
    },
  ): Promise<CheckInResult> {
    await assertEventManager(this.repo, eventId, actor);
    const now = this.clock.now();

    const parsed = parseCheckInInput(
      input.rawQrOrCode,
      this.env.TICKET_SIGNING_PUBLIC_KEY,
      now,
    );

    if (parsed.kind === "invalid") {
      if (parsed.reason === "invalid_signature") {
        throw AppError.conflict(
          ERROR_CODES.TICKET_INVALID_SIGNATURE,
          "QR ticket signature is invalid or tampered",
        );
      }
      if (parsed.reason === "expired") {
        throw AppError.conflict(
          ERROR_CODES.TICKET_REVOKED,
          "This QR ticket signature has expired",
        );
      }
      return { kind: "not_found" };
    }

    if (parsed.kind === "signed" && parsed.eventId !== eventId) {
      return {
        kind: "wrong_event",
        scannedEventId: parsed.eventId,
        ticketCode: parsed.ticketCode,
      };
    }

    if (parsed.kind === "legacy" && parsed.eventId && parsed.eventId !== eventId) {
      return {
        kind: "wrong_event",
        scannedEventId: parsed.eventId,
        ticketCode: parsed.ticketCode,
      };
    }

    const result = await this.repo.checkInPassAtomic({
      eventId,
      passId: parsed.kind === "signed" ? parsed.ticketId : undefined,
      ticketCode: parsed.ticketCode,
      checkedInBy: actor.userId,
      clientScanId: input.clientScanId,
      now,
    });

    if (result.outcome === "checked_in" && result.pass) {
      this.realtime?.emitAvailabilityUpdated({
        eventId,
        reason: "checkin_updated",
        venueItemId: result.pass.venueItemId,
        seatIds: result.pass.seatId ? [result.pass.seatId] : [],
        tierId: result.pass.tierId,
        status: "checked_in",
      });
    }

    return {
      kind: result.outcome,
      pass: result.pass,
      ...(result.outcome === "wrong_event" && result.pass
        ? { scannedEventId: result.pass.eventId, ticketCode: result.pass.ticketCode }
        : {}),
    };
  }

  async checkInByPassId(
    actor: TicketingActor,
    passId: string,
    options: {
      checkedIn?: boolean | undefined;
      clientScanId?: string | undefined;
    } = {},
  ): Promise<CheckInResult> {
    const pass = await this.repo.findPassWithEventById(passId);
    if (!pass) {
      throw AppError.notFound("Ticket pass");
    }
    await assertEventManager(this.repo, pass.eventId, actor);

    const shouldCheckIn = options.checkedIn ?? true;
    if (!shouldCheckIn) {
      const reverted = await this.repo.revertCheckInPassAtomic(pass.id);
      if (reverted.outcome === "cancelled") {
        throw AppError.conflict(
          ERROR_CODES.TICKET_REVOKED,
          "A cancelled pass cannot be checked in or reverted",
        );
      }
      return {
        kind: reverted.outcome,
        pass: reverted.pass,
      };
    }

    const result = await this.repo.checkInPassAtomic({
      eventId: pass.eventId,
      passId: pass.id,
      checkedInBy: actor.userId,
      clientScanId: options.clientScanId,
      now: this.clock.now(),
    });

    if (result.outcome === "already_checked_in") {
      const checkedInAtIso = result.pass?.checkedInAt?.toISOString();
      throw new AppError(
        ERROR_CODES.TICKET_ALREADY_CHECKED_IN,
        checkedInAtIso
          ? `Ticket was already checked in at ${checkedInAtIso}`
          : "Ticket was already checked in",
        409,
        checkedInAtIso
          ? { fields: { checked_in_at: [checkedInAtIso] } }
          : {},
      );
    }

    if (result.outcome === "cancelled") {
      throw AppError.conflict(
        ERROR_CODES.TICKET_REVOKED,
        "This ticket has been cancelled",
      );
    }

    if (result.outcome === "checked_in" && result.pass) {
      this.realtime?.emitAvailabilityUpdated({
        eventId: pass.eventId,
        reason: "checkin_updated",
        venueItemId: result.pass.venueItemId,
        seatIds: result.pass.seatId ? [result.pass.seatId] : [],
        tierId: result.pass.tierId,
        status: "checked_in",
      });
    }

    return {
      kind: result.outcome,
      pass: result.pass,
    };
  }
}
