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
  Req,
  UseGuards,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  AuthGuard,
  Public,
  type AuthenticatedUser,
} from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { ScannerStaffService } from "../application/scanner-staff.service.js";
import {
  toEventGateWire,
  toSuggestedGateWire,
} from "../mappers/gate-checkin.mapper.js";
import {
  toOrganiserCheckInDashboardWire,
  toScannerSelfProfileWire,
  toScannerStaffWire,
} from "../mappers/scanner-staff.mapper.js";

import {
  acceptStaffInviteDto,
  createScannerStaffDto,
  scannerStaffLoginDto,
  scannerVerifyTicketDto,
  updateScannerStaffDto,
  type AcceptStaffInviteDto,
  type CreateScannerStaffDto,
  type ScannerStaffLoginDto,
  type ScannerVerifyTicketDto,
  type UpdateScannerStaffDto,
} from "./dto/scanner-staff.dto.js";

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

function clientIp(req: FastifyRequest): string {
  return req.ip || "unknown";
}

function extractScannerAuthToken(
  headerToken: string | undefined,
  authHeader: string | undefined,
): string {
  if (headerToken?.trim()) return headerToken.trim();
  if (authHeader?.startsWith("Bearer evsa_")) {
    return authHeader.slice("Bearer ".length).trim();
  }
  return "";
}

@Controller({ version: "1" })
@UseGuards(AuthGuard, RolesGuard)
export class ScannerStaffController {
  constructor(private readonly staffService: ScannerStaffService) {}

  // ---------- Organizer Settings: Ticket Scanning Staff Management ----------

  @Get("organiser/scanner-staff")
  async listScannerStaff(@CurrentUser() user: AuthenticatedUser | undefined) {
    const me = requireUser(user);
    const data = await this.staffService.listStaffAndEvents({
      userId: me.userId,
      role: me.role,
      roles: me.roles,
    });
    return {
      staff: data.staff.map(toScannerStaffWire),
      events: data.events.map((e) => ({
        event_id: e.eventId,
        title: e.title,
        start_date: e.startDate.toISOString().slice(0, 10),
        time: e.time,
        location: e.location,
        cover_image: e.coverImage,
      })),
    };
  }

  @Post("organiser/scanner-staff")
  async addScannerStaff(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(createScannerStaffDto)) body: CreateScannerStaffDto,
  ) {
    const me = requireUser(user);
    const result = await this.staffService.addOrInviteStaff(
      { userId: me.userId, role: me.role, roles: me.roles },
      body,
    );
    return {
      staff: toScannerStaffWire(result.staff),
      invite_url: result.inviteUrl,
      login_url: result.loginUrl,
    };
  }

  @Patch("organiser/scanner-staff/:staffId")
  async updateScannerStaff(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("staffId") staffId: string,
    @Body(zodPipe(updateScannerStaffDto)) body: UpdateScannerStaffDto,
  ) {
    const me = requireUser(user);
    const staff = await this.staffService.updateStaff(
      { userId: me.userId, role: me.role, roles: me.roles },
      staffId,
      body,
    );
    return { staff: toScannerStaffWire(staff) };
  }

  @Post("organiser/scanner-staff/:staffId/reset-access")
  async resetScannerStaffAccess(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("staffId") staffId: string,
  ) {
    const me = requireUser(user);
    const result = await this.staffService.resetStaffAccess(
      { userId: me.userId, role: me.role, roles: me.roles },
      staffId,
    );
    return {
      staff: toScannerStaffWire(result.staff),
      invite_url: result.inviteUrl,
      login_url: result.loginUrl,
    };
  }

  @Delete("organiser/scanner-staff/:staffId")
  @HttpCode(204)
  async removeScannerStaff(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("staffId") staffId: string,
  ): Promise<void> {
    const me = requireUser(user);
    await this.staffService.removeStaff(
      { userId: me.userId, role: me.role, roles: me.roles },
      staffId,
    );
  }

  // ---------- Organizer Check-In Dashboard & Staff Activity ----------

  @Get("events/:eventId/check-in-dashboard")
  async getCheckInDashboard(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
  ) {
    const me = requireUser(user);
    const dashboard = await this.staffService.getCheckInDashboard(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
    );
    return { dashboard: toOrganiserCheckInDashboardWire(dashboard) };
  }

  // ---------- Dedicated Website & Mobile Scanner Authentication ----------

  @Public()
  @Post("scanner/auth/accept-invite")
  async acceptInvite(
    @Req() req: FastifyRequest,
    @Body(zodPipe(acceptStaffInviteDto)) body: AcceptStaffInviteDto,
  ) {
    const res = await this.staffService.acceptInvite({
      token: body.token,
      password: body.password,
      clientKey: clientIp(req),
    });
    return {
      scanner_auth_token: res.sessionToken,
      staff: toScannerSelfProfileWire(res.staff),
      gates_by_event: Object.fromEntries(
        [...res.gatesByEventId.entries()].map(([id, gates]) => [
          id,
          gates.map(toEventGateWire),
        ]),
      ),
    };
  }

  @Public()
  @Post("scanner/auth/login")
  async login(
    @Req() req: FastifyRequest,
    @Body(zodPipe(scannerStaffLoginDto)) body: ScannerStaffLoginDto,
  ) {
    const res = await this.staffService.loginWithEmailPassword({
      email: body.email,
      password: body.password,
      clientKey: clientIp(req),
    });
    return {
      scanner_auth_token: res.sessionToken,
      staff: toScannerSelfProfileWire(res.staff),
      gates_by_event: Object.fromEntries(
        [...res.gatesByEventId.entries()].map(([id, gates]) => [
          id,
          gates.map(toEventGateWire),
        ]),
      ),
    };
  }

  /** Lets an existing signed-in Eventis account enter Scanner Mode with zero extra password. */
  @Post("scanner/auth/exchange")
  async exchangeEventisAccount(
    @CurrentUser() user: AuthenticatedUser | undefined,
  ) {
    const me = requireUser(user);
    const res = await this.staffService.exchangeExistingUserForScannerSession(
      me.userId,
    );
    return {
      scanner_auth_token: res.sessionToken,
      staff: toScannerSelfProfileWire(res.staff),
      gates_by_event: Object.fromEntries(
        [...res.gatesByEventId.entries()].map(([id, gates]) => [
          id,
          gates.map(toEventGateWire),
        ]),
      ),
    };
  }

  @Public()
  @Post("scanner/auth/logout")
  @HttpCode(204)
  async logout(
    @Headers("x-scanner-auth-token") tokenHeader: string | undefined,
    @Headers("authorization") authHeader: string | undefined,
  ): Promise<void> {
    await this.staffService.logoutScanner(
      extractScannerAuthToken(tokenHeader, authHeader),
    );
  }

  @Public()
  @Get("scanner/me")
  async getMe(
    @Headers("x-scanner-auth-token") tokenHeader: string | undefined,
    @Headers("authorization") authHeader: string | undefined,
  ) {
    const res = await this.staffService.getScannerProfile(
      extractScannerAuthToken(tokenHeader, authHeader),
    );
    return {
      staff: toScannerSelfProfileWire(res.staff),
      gates_by_event: Object.fromEntries(
        [...res.gatesByEventId.entries()].map(([id, gates]) => [
          id,
          gates.map(toEventGateWire),
        ]),
      ),
    };
  }

  /**
   * Restricted TICKET_SCANNER verification endpoint.
   * Returns ONLY minimal verification data for the presented ticket — never exposes
   * full attendee lists, revenue, refunds, or other guests' personal information.
   */
  @Public()
  @Post("scanner/verify")
  async verifyTicket(
    @Req() req: FastifyRequest,
    @Headers("x-scanner-auth-token") tokenHeader: string | undefined,
    @Headers("authorization") authHeader: string | undefined,
    @Body(zodPipe(scannerVerifyTicketDto)) body: ScannerVerifyTicketDto,
  ) {
    const out = await this.staffService.verifyTicketAsStaff(
      extractScannerAuthToken(tokenHeader, authHeader),
      {
        eventId: body.eventId,
        rawQrOrCode: body.rawQrOrCode,
        gateId: body.gateId,
        mode: body.mode,
        clientScanId: body.clientScanId,
        clientKey: clientIp(req),
      },
    );

    const r = out.result;
    return {
      outcome: r.outcome,
      verified: r.outcome === "checked_in" || r.outcome === "checked_out",
      payment_verified: r.paymentVerified,
      check_in_recorded: r.outcome === "checked_in",
      is_reentry: Boolean(r.isReentry),
      reason: r.reason,
      event_title: r.eventTitle ?? null,
      ticket: r.pass
        ? {
            ticket_code: r.pass.ticketCode,
            attendee_name: r.pass.attendeeName,
            tier_name: r.pass.tierName,
            table_label: r.pass.tableLabel,
            checked_in_at: r.pass.checkedInAt?.toISOString() ?? null,
          }
        : null,
      gate_name: r.gate?.name ?? null,
      previous_gate_name: r.previousGateName ?? null,
      previous_check_in_at: r.previousCheckedInAt?.toISOString() ?? null,
      suggested_gates: (r.suggestedGates ?? []).map(toSuggestedGateWire),
      ticket_code: out.ticketCode ?? null,
    };
  }
}
