import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { CurrentUser } from "../../../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { AuthGuard, type AuthenticatedUser } from "../../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../../common/pipes/zod-validation.pipe.js";
import { WithdrawalsService } from "../application/withdrawals.service.js";
import { toAdminWithdrawalResponse, toEarningsResponse, toWithdrawalResponse } from "../mappers/withdrawals.mapper.js";

import {
  idParamDto,
  listWithdrawalsAdminDto,
  listWithdrawalsMineDto,
  requestWithdrawalDto,
  reviewWithdrawalDto,
  updatePayoutRateDto,
  updatePlatformFeeDto,
  updateWithdrawalSettingsDto,
  type ListWithdrawalsAdminDto,
  type ListWithdrawalsMineDto,
  type RequestWithdrawalDto,
  type ReviewWithdrawalDto,
  type UpdatePayoutRateDto,
  type UpdatePlatformFeeDto,
  type UpdateWithdrawalSettingsDto,
} from "./dto/withdrawals.dto.js";

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

@Controller({ path: "live/withdrawals", version: "1" })
@UseGuards(AuthGuard)
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Get("earnings")
  async earnings(@CurrentUser() user: AuthenticatedUser | undefined) {
    const actor = requireUser(user);
    return toEarningsResponse(await this.withdrawals.earnings(actor.userId));
  }

  @Post()
  async request(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(requestWithdrawalDto)) body: RequestWithdrawalDto,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
  ) {
    const actor = requireUser(user);
    const row = await this.withdrawals.requestWithdrawal(
      actor.userId,
      { amountMinor: body.amount_minor, phoneNumber: body.phone_number },
      idempotencyKey,
    );
    return toWithdrawalResponse(row);
  }

  @Get()
  async mine(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query(zodPipe(listWithdrawalsMineDto)) query: ListWithdrawalsMineDto,
  ) {
    const actor = requireUser(user);
    const { items, total } = await this.withdrawals.listMine(actor.userId, query);
    return { items: items.map(toWithdrawalResponse), total, page: query.page, pageSize: query.pageSize };
  }

  @Get(":id")
  async status(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
  ) {
    const actor = requireUser(user);
    return toWithdrawalResponse(await this.withdrawals.status(actor.userId, params.id));
  }
}

@Controller({ path: "admin/live/withdrawals", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminWithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Get()
  @ConsoleAccess("live:transactions:read")
  async list(@Query(zodPipe(listWithdrawalsAdminDto)) query: ListWithdrawalsAdminDto) {
    const { items, total } = await this.withdrawals.adminList(query);
    return { items: items.map(toAdminWithdrawalResponse), total, page: query.page, pageSize: query.pageSize };
  }

  @Get("settings")
  @ConsoleAccess("live:withdrawals:manage")
  async getSettings() {
    const settings = await this.withdrawals.getMinWithdrawal();
    return {
      minWithdrawalMinor: settings.minWithdrawalMinor.toString(),
      payoutRateMinor: settings.payoutRateMinor,
      platformFeePercent: settings.platformFeePercent,
      currency: "RWF" as const,
    };
  }

  @Patch("settings")
  @ConsoleAccess("live:withdrawals:manage")
  async updateSettings(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(updateWithdrawalSettingsDto)) body: UpdateWithdrawalSettingsDto,
  ) {
    const actor = requireUser(user);
    const settings = await this.withdrawals.setMinWithdrawal(body.minWithdrawalMinor, actor.userId);
    return {
      minWithdrawalMinor: settings.minWithdrawalMinor.toString(),
      payoutRateMinor: settings.payoutRateMinor,
      platformFeePercent: settings.platformFeePercent,
      currency: "RWF" as const,
    };
  }

  @Patch("settings/payout-rate")
  @ConsoleAccess("live:withdrawals:manage")
  async updatePayoutRate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(updatePayoutRateDto)) body: UpdatePayoutRateDto,
  ) {
    const actor = requireUser(user);
    const settings = await this.withdrawals.setPayoutRate(body.payoutRateMinor, actor.userId);
    return {
      minWithdrawalMinor: settings.minWithdrawalMinor.toString(),
      payoutRateMinor: settings.payoutRateMinor,
      platformFeePercent: settings.platformFeePercent,
      currency: "RWF" as const,
    };
  }

  @Patch("settings/platform-fee")
  @ConsoleAccess("live:withdrawals:manage")
  async updatePlatformFee(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(updatePlatformFeeDto)) body: UpdatePlatformFeeDto,
  ) {
    const actor = requireUser(user);
    const settings = await this.withdrawals.setPlatformFeePercent(body.platformFeePercent, actor.userId);
    return {
      minWithdrawalMinor: settings.minWithdrawalMinor.toString(),
      payoutRateMinor: settings.payoutRateMinor,
      platformFeePercent: settings.platformFeePercent,
      currency: "RWF" as const,
    };
  }

  @Patch(":id")
  @ConsoleAccess("live:withdrawals:manage")
  async review(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
    @Body(zodPipe(reviewWithdrawalDto)) body: ReviewWithdrawalDto,
  ) {
    const actor = requireUser(user);
    const updated = await this.withdrawals.review(actor.userId, params.id, body.action, body.adminNote);
    return toAdminWithdrawalResponse(updated);
  }
}
