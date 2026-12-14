import { Body, Controller, Get, Param, Patch, Post, UseGuards } from "@nestjs/common";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../common/errors/app-error.js";
import { AuthGuard, type AuthenticatedUser } from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import type { PaymentModeCode, PaymentPlatformCode } from "../../payment-mode/domain/payment-mode.js";
import { PaymentModeService } from "../../payment-mode/index.js";
import { PaypackSubscriptionsStatusService } from "../application/paypack-subscriptions-status.service.js";

import {
  paymentPlatformParamDto,
  setPaymentModeDto,
  type PaymentPlatformParamDto,
  type SetPaymentModeDto,
} from "./dto/admin-payment-settings.dto.js";

function toWirePlatform(platform: PaymentPlatformCode): "findlove" | "organiser" {
  return platform === "FINDLOVE" ? "findlove" : "organiser";
}
function toWireMode(mode: PaymentModeCode): "manual" | "automatic" {
  return mode === "AUTOMATIC" ? "automatic" : "manual";
}
function fromWirePlatform(platform: "findlove" | "organiser"): PaymentPlatformCode {
  return platform === "findlove" ? "FINDLOVE" : "ORGANISER";
}
function fromWireMode(mode: "manual" | "automatic"): PaymentModeCode {
  return mode === "automatic" ? "AUTOMATIC" : "MANUAL";
}

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

/**
 * Admin-only: the per-service (FindLove/Organiser) Manual/Automatic payment mode switch,
 * and read-only status for the subscriptions Paypack application. Never exposes
 * PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET / _WEBHOOK_SECRET values.
 */
@Controller({ path: "admin/payments/settings", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminPaymentSettingsController {
  constructor(
    private readonly paymentModes: PaymentModeService,
    private readonly paypackStatus: PaypackSubscriptionsStatusService,
  ) {}

  @Get("modes")
  @ConsoleAccess("payments:subscriptions:manage")
  async modes() {
    const rows = await this.paymentModes.getAll();
    return {
      items: rows.map((row) => ({
        platform: toWirePlatform(row.platform),
        mode: toWireMode(row.mode),
        updatedAt: row.updatedAt.toISOString(),
        updatedById: row.updatedById,
      })),
    };
  }

  @Patch("modes/:platform")
  @ConsoleAccess("payments:subscriptions:manage")
  async setMode(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(paymentPlatformParamDto)) params: PaymentPlatformParamDto,
    @Body(zodPipe(setPaymentModeDto)) body: SetPaymentModeDto,
  ) {
    const actor = requireUser(user);
    const updated = await this.paymentModes.setMode(
      fromWirePlatform(params.platform),
      fromWireMode(body.mode),
      actor.userId,
    );
    return {
      platform: toWirePlatform(updated.platform),
      mode: toWireMode(updated.mode),
      updatedAt: updated.updatedAt.toISOString(),
      updatedById: updated.updatedById,
    };
  }

  @Get("paypack-subscriptions")
  @ConsoleAccess("payments:subscriptions:manage")
  async paypackSubscriptionsStatus() {
    return this.paypackStatus.getStatus();
  }

  @Post("paypack-subscriptions/test-connection")
  @ConsoleAccess("payments:subscriptions:manage")
  async testConnection() {
    return this.paypackStatus.testConnection();
  }
}
