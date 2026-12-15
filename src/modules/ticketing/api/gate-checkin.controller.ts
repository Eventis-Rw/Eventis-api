import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  AuthGuard,
  OptionalAuth,
  Public,
  type AuthenticatedUser,
} from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import {
  GateCheckInService,
  type GateScanServiceResult,
  type ScannerSessionContext,
} from "../application/gate-checkin.service.js";
import {
  toEventGateInviteWire,
  toEventGateTelemetryWire,
  toEventGateWire,
  toScannerSessionWire,
  toSuggestedGateWire,
} from "../mappers/gate-checkin.mapper.js";
import { toTicketPassWire } from "../mappers/ticketing.mapper.js";

import {
  bulkCreateGatesDto,
  createGateDto,
  createGateInviteDto,
  gateScanDto,
  joinGateScannerDto,
  switchScannerGateDto,
  syncOfflineScansDto,
  updateGateDto,
  type BulkCreateGatesDto,
  type CreateGateDto,
  type CreateGateInviteDto,
  type GateScanDto,
  type JoinGateScannerDto,
  type SwitchScannerGateDto,
  type SyncOfflineScansDto,
  type UpdateGateDto,
} from "./dto/gate-checkin.dto.js";

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

function toScannerContextWire(ctx: ScannerSessionContext) {
  return {
    session: toScannerSessionWire(ctx.session),
    invite: toEventGateInviteWire(ctx.invite),
    event: {
      event_id: ctx.event.eventId,
      title: ctx.event.title,
      start_date: ctx.event.startDate.toISOString().slice(0, 10),
      time: ctx.event.time,
      location: ctx.event.location,
      cover_image: ctx.event.coverImage,
    },
    allowed_gates: ctx.allowedGates.map(toEventGateWire),
    active_gate: ctx.activeGate ? toEventGateWire(ctx.activeGate) : null,
    public_key: {
      algorithm: ctx.publicKey.algorithm,
      key_version: ctx.publicKey.keyVersion,
      public_key_spki_base64: ctx.publicKey.publicKeySpkiBase64,
    },
  };
}

function toGateScanResultWire(result: GateScanServiceResult) {
  return {
    outcome: result.kind,
    is_reentry: Boolean(result.isReentry),
    deduped: Boolean(result.deduped),
    pass: result.pass ? toTicketPassWire(result.pass) : null,
    gate: result.gate ? toEventGateWire(result.gate) : null,
    previous_gate_name: result.previousGateName ?? null,
    suggested_gates: (result.suggestedGates ?? []).map(toSuggestedGateWire),
    scanned_event_id: result.scannedEventId ?? null,
    ticket_code: result.ticketCode ?? null,
  };
}

@Controller({ version: "1" })
@UseGuards(AuthGuard, RolesGuard)
export class GateCheckInController {
  constructor(private readonly gateService: GateCheckInService) {}

  // ---------- Organizer Gate Setup & Live Control Room ----------

  @Get("events/:eventId/gates")
  async listGates(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
  ) {
    const me = requireUser(user);
    const gates = await this.gateService.listEventGates(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
    );
    return { gates: gates.map(toEventGateWire) };
  }

  @Post("events/:eventId/gates")
  async createGate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(createGateDto)) body: CreateGateDto,
  ) {
    const me = requireUser(user);
    const gate = await this.gateService.createGate(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return { gate: toEventGateWire(gate) };
  }

  @Post("events/:eventId/gates/bulk")
  async bulkCreateGates(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(bulkCreateGatesDto)) body: BulkCreateGatesDto,
  ) {
    const me = requireUser(user);
    const gates = await this.gateService.bulkCreateGates(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return { gates: gates.map(toEventGateWire) };
  }

  @Patch("events/:eventId/gates/:gateId")
  async updateGate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Param("gateId") gateId: string,
    @Body(zodPipe(updateGateDto)) body: UpdateGateDto,
  ) {
    const me = requireUser(user);
    const gate = await this.gateService.updateGate(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      gateId,
      body,
    );
    return { gate: toEventGateWire(gate) };
  }

  @Delete("events/:eventId/gates/:gateId")
  @HttpCode(204)
  async deleteGate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Param("gateId") gateId: string,
  ): Promise<void> {
    const me = requireUser(user);
    await this.gateService.deleteGate(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      gateId,
    );
  }

  @Get("events/:eventId/gates/telemetry")
  async getTelemetry(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
  ) {
    const me = requireUser(user);
    const telemetry = await this.gateService.getEventGateTelemetry(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
    );
    return { telemetry: toEventGateTelemetryWire(telemetry) };
  }

  @Post("events/:eventId/gates/scan")
  async organiserScan(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(gateScanDto)) body: GateScanDto,
  ) {
    const me = requireUser(user);
    const result = await this.gateService.organiserScanAtGate(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return toGateScanResultWire(result);
  }

  // ---------- Organizer Door Staff Invites & Revocation ----------

  @Get("events/:eventId/gate-staff")
  async listGateStaff(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
  ) {
    const me = requireUser(user);
    const data = await this.gateService.listEventGateStaff(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
    );
    return {
      invites: data.invites.map(toEventGateInviteWire),
      sessions: data.sessions.map(toScannerSessionWire),
      gates: data.gates.map(toEventGateWire),
    };
  }

  @Post("events/:eventId/gate-invites")
  async createInvite(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(createGateInviteDto)) body: CreateGateInviteDto,
  ) {
    const me = requireUser(user);
    const invite = await this.gateService.createInvite(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return { invite: toEventGateInviteWire(invite) };
  }

  @Delete("events/:eventId/gate-invites/:inviteId")
  async revokeInvite(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Param("inviteId") inviteId: string,
  ) {
    const me = requireUser(user);
    const invite = await this.gateService.revokeInvite(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      inviteId,
    );
    return { invite: toEventGateInviteWire(invite) };
  }

  @Delete("events/:eventId/gate-staff/:sessionId")
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Param("sessionId") sessionId: string,
  ) {
    const me = requireUser(user);
    const session = await this.gateService.revokeScannerSession(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      sessionId,
    );
    return { session: toScannerSessionWire(session) };
  }

  // ---------- Zero-Friction Door Staff Scanner Endpoints ----------

  /**
   * Public (OptionalAuth): Any usher can join with an 8-char code or Invite QR
   * without needing an Eventis Business account or login wall.
   */
  @OptionalAuth()
  @Post("ticketing/scanner/join")
  async joinScanner(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(joinGateScannerDto)) body: JoinGateScannerDto,
  ) {
    const joined = await this.gateService.joinAsScanner(
      body,
      user?.userId ?? null,
    );
    return {
      scanner_token: joined.scannerToken,
      ...toScannerContextWire(joined),
    };
  }

  @Public()
  @Get("ticketing/scanner/session")
  async getScannerSession(
    @Headers("x-scanner-token") scannerToken: string | undefined,
  ) {
    const ctx = await this.gateService.getScannerSession(scannerToken ?? "");
    return toScannerContextWire(ctx);
  }

  @Public()
  @Patch("ticketing/scanner/gate")
  async switchScannerGate(
    @Headers("x-scanner-token") scannerToken: string | undefined,
    @Body(zodPipe(switchScannerGateDto)) body: SwitchScannerGateDto,
  ) {
    const ctx = await this.gateService.switchScannerGate(
      scannerToken ?? "",
      body.gateId,
    );
    return toScannerContextWire(ctx);
  }

  @Public()
  @Post("ticketing/scanner/scan")
  async scannerScan(
    @Headers("x-scanner-token") scannerToken: string | undefined,
    @Body(zodPipe(gateScanDto)) body: GateScanDto,
  ) {
    const result = await this.gateService.scannerScanAtGate(
      scannerToken ?? "",
      body,
    );
    return toGateScanResultWire(result);
  }

  @Public()
  @Post("ticketing/scanner/sync-offline")
  async syncOffline(
    @Headers("x-scanner-token") scannerToken: string | undefined,
    @Body(zodPipe(syncOfflineScansDto)) body: SyncOfflineScansDto,
  ) {
    const synced = await this.gateService.syncOfflineScans(
      scannerToken ?? "",
      body.scans,
    );
    return {
      summary: synced.summary,
      results: synced.results.map((r) => ({
        client_scan_id: r.clientScanId,
        ...toGateScanResultWire(r.result),
      })),
    };
  }
}
