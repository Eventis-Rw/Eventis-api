import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import type {} from "@fastify/multipart";
import { z } from "zod";

import { CurrentUser } from "../../../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../../common/errors/app-error.js";
import {
  AuthGuard,
  Public,
  type AuthenticatedUser,
} from "../../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../../common/pipes/zod-validation.pipe.js";
import { ENV, type Env } from "../../../../config/env.js";
import { verifyPaypackWebhookSignature } from "../../../../infrastructure/payment-gateways/paypack/index.js";
import { WithdrawalsService } from "../../withdrawals/application/withdrawals.service.js";
import { LiveCoinsAdminService, type UploadedIconFile } from "../application/live-coins-admin.service.js";
import { LiveCoinsReconciliationService } from "../application/live-coins-reconciliation.service.js";
import { LiveCoinsService } from "../application/live-coins.service.js";
import {
  toAdminGiftResponse,
  toAdminPackageResponse,
  toAdminPurchaseResponse,
  toAdminWalletResponse,
  toGiftResponse,
  toMyRevenueResponse,
  toPackageResponse,
  toPurchaseStatusResponse,
  toPurchaseVerdictResponse,
  toReconciliationListResponse,
  toRevenuePolicyResponse,
  toRoomRevenueResponse,
  toWalletResponse,
} from "../mappers/live-coins.mapper.js";

import {
  checkoutDto,
  createGiftFieldsDto,
  createPackageDto,
  idParamDto,
  listPurchasesDto,
  listReconciliationDto,
  listWalletsDto,
  paypackWebhookDto,
  reorderDto,
  sendGiftDto,
  setRevenuePolicyDto,
  updateGiftFieldsDto,
  updatePackageDto,
  type CheckoutDto,
  type CreatePackageDto,
  type ListPurchasesDto,
  type ListReconciliationDto,
  type ListWalletsDto,
  type PaypackWebhookDto,
  type ReorderDto,
  type SendGiftDto,
  type SetRevenuePolicyDto,
  type UpdatePackageDto,
} from "./dto/live-coins.dto.js";

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

async function parseGiftMultipart(
  req: FastifyRequest,
): Promise<{ fields: Record<string, string>; icon?: UploadedIconFile | undefined }> {
  if (!req.headers["content-type"]?.includes("multipart/form-data")) {
    throw AppError.validation({ icon: ["Send this as multipart/form-data"] });
  }
  const fields: Record<string, string> = {};
  let icon: UploadedIconFile | undefined;
  for await (const part of req.parts()) {
    if (part.type === "file") {
      icon = { filename: part.filename, mimetype: part.mimetype, data: await part.toBuffer() };
    } else {
      fields[part.fieldname] = String(part.value);
    }
  }
  return { fields, icon };
}

@Controller({ path: "live/coins", version: "1" })
@UseGuards(AuthGuard)
export class LiveCoinsController {
  constructor(
    private readonly coins: LiveCoinsService,
    private readonly withdrawals: WithdrawalsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get("packages")
  async packages() {
    const { purchaseEnabled, items } = await this.coins.packages();
    return { purchaseEnabled, currency: "RWF", packages: items.map(toPackageResponse) };
  }

  @Get("wallet")
  async wallet(@CurrentUser() user: AuthenticatedUser | undefined) {
    const actor = requireUser(user);
    return toWalletResponse(await this.coins.wallet(actor.userId));
  }

  @Post("checkout")
  async checkout(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(checkoutDto)) body: CheckoutDto,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
  ) {
    const actor = requireUser(user);
    return this.coins.checkout(
      actor.userId,
      { packageId: body.package_id, phoneNumber: body.phone_number },
      idempotencyKey,
    );
  }

  @Get("payments/:id")
  async paymentStatus(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("id") id: string,
  ) {
    const actor = requireUser(user);
    return this.coins.paymentStatus(actor.userId, id);
  }

  /**
   * Shared Paypack webhook endpoint for BOTH cash-in (coin purchases) and cash-out
   * (creator withdrawals) — Paypack registers one URL per application/client_id, so both
   * event kinds arrive here regardless of which module they belong to. Dispatches by
   * `data.kind`; each service ignores the event kind it doesn't own.
   */
  @Post("webhook")
  @Public()
  @HttpCode(200)
  async webhook(@Req() req: FastifyRequest, @Body(zodPipe(paypackWebhookDto)) body: PaypackWebhookDto) {
    const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      throw AppError.validation({
        signature: ["The raw request body is required to verify the webhook"],
      });
    }
    const signature = headerValue(req.headers["x-paypack-signature"]);
    const secret = this.env.PAYPACK_WEBHOOK_SECRET;
    if (!secret || !verifyPaypackWebhookSignature({ rawBody, signature, secret })) {
      throw AppError.unauthenticated("Invalid Paypack webhook signature");
    }

    if (body.data.kind === "CASHOUT") {
      return this.withdrawals.processWebhook(body);
    }
    return this.coins.processWebhook(body);
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

@Controller({ path: "live/gifts", version: "1" })
@UseGuards(AuthGuard)
export class LiveGiftsController {
  constructor(private readonly coins: LiveCoinsService) {}

  @Get()
  async gifts() {
    return { gifts: (await this.coins.gifts()).map(toGiftResponse) };
  }

  @Post("send")
  async send(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(sendGiftDto)) body: SendGiftDto,
  ) {
    const actor = requireUser(user);
    return this.coins.sendGift(actor.userId, {
      giftId: body.gift_id,
      recipientUserId: body.recipient_user_id,
      liveRoomId: body.live_room_id,
      clientTransactionId: body.transaction_id,
    });
  }

  @Get("revenue/me")
  async myRevenue(@CurrentUser() user: AuthenticatedUser | undefined) {
    const actor = requireUser(user);
    const { summary, earnings, platformFeePercent } = await this.coins.myRevenue(actor.userId);
    return toMyRevenueResponse(summary, earnings, platformFeePercent);
  }

  @Get("revenue/rooms/:id")
  async roomRevenue(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser | undefined,
  ) {
    const actor = requireUser(user);
    return toRoomRevenueResponse(await this.coins.roomRevenue(id, actor.userId));
  }

  @Put("revenue/policy")
  async setRevenuePolicy(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(setRevenuePolicyDto)) body: SetRevenuePolicyDto,
  ) {
    const actor = requireUser(user);
    await this.coins.setRevenuePolicy(actor.userId, body.live_room_id, body.share_with_co_hosts);
    return toRevenuePolicyResponse(await this.coins.getRevenuePolicy(body.live_room_id));
  }

  @Get("revenue/policy/rooms/:id")
  async getRevenuePolicy(@Param("id") id: string) {
    return toRevenuePolicyResponse(await this.coins.getRevenuePolicy(id));
  }
}

@Controller({ path: "admin/live/coins", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLiveCoinsController {
  constructor(private readonly admin: LiveCoinsAdminService) {}

  @Get("packages")
  @ConsoleAccess("live:catalog:manage")
  async listPackages() {
    return { items: (await this.admin.listPackages()).map(toAdminPackageResponse) };
  }

  @Post("packages")
  @ConsoleAccess("live:catalog:manage")
  async createPackage(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(createPackageDto)) body: CreatePackageDto,
  ) {
    const actor = requireUser(user);
    return toAdminPackageResponse(await this.admin.createPackage(body, actor.userId));
  }

  @Patch("packages/:id")
  @ConsoleAccess("live:catalog:manage")
  async updatePackage(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
    @Body(zodPipe(updatePackageDto)) body: UpdatePackageDto,
  ) {
    const actor = requireUser(user);
    return toAdminPackageResponse(await this.admin.updatePackage(params.id, body, actor.userId));
  }

  @Post("packages/reorder")
  @ConsoleAccess("live:catalog:manage")
  async reorderPackages(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(reorderDto)) body: ReorderDto,
  ) {
    const actor = requireUser(user);
    return { items: (await this.admin.reorderPackages(body, actor.userId)).map(toAdminPackageResponse) };
  }
}

@Controller({ path: "admin/live/gifts", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLiveGiftsController {
  constructor(private readonly admin: LiveCoinsAdminService) {}

  @Get()
  @ConsoleAccess("live:catalog:manage")
  async listGifts() {
    return { items: (await this.admin.listGifts()).map(toAdminGiftResponse) };
  }

  @Post()
  @ConsoleAccess("live:catalog:manage")
  async createGift(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: FastifyRequest,
  ) {
    const actor = requireUser(user);
    const { fields, icon } = await parseGiftMultipart(req);
    const parsed = createGiftFieldsDto.parse({
      name: fields.name,
      coinCost: fields.coinCost,
      animationKey: fields.animationKey || undefined,
      emoji: fields.emoji || undefined,
    });
    return toAdminGiftResponse(await this.admin.createGift(parsed, icon, actor.userId));
  }

  @Patch(":id")
  @ConsoleAccess("live:catalog:manage")
  async updateGift(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
    @Req() req: FastifyRequest,
  ) {
    const actor = requireUser(user);
    const { fields, icon } = await parseGiftMultipart(req);
    const parsed = updateGiftFieldsDto.parse({
      name: fields.name || undefined,
      coinCost: fields.coinCost || undefined,
      animationKey: fields.animationKey,
      emoji: fields.emoji,
      isActive: fields.isActive,
      removeIcon: fields.removeIcon,
      sortOrder: fields.sortOrder,
    });
    return toAdminGiftResponse(await this.admin.updateGift(params.id, parsed, icon, actor.userId));
  }

  @Post("reorder")
  @ConsoleAccess("live:catalog:manage")
  async reorderGifts(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(reorderDto)) body: ReorderDto,
  ) {
    const actor = requireUser(user);
    return { items: (await this.admin.reorderGifts(body, actor.userId)).map(toAdminGiftResponse) };
  }
}

@Controller({ path: "admin/live/wallets", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLiveWalletsController {
  constructor(private readonly admin: LiveCoinsAdminService) {}

  @Get()
  @ConsoleAccess("live:wallets:read")
  async wallets(@Query(zodPipe(listWalletsDto)) query: ListWalletsDto) {
    const { items, total } = await this.admin.listWallets(query);
    return { items: items.map(toAdminWalletResponse), total, page: query.page, pageSize: query.pageSize };
  }
}

@Controller({ path: "admin/live/coins/purchases", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLivePurchasesController {
  constructor(private readonly admin: LiveCoinsAdminService) {}

  @Get()
  @ConsoleAccess("live:transactions:read")
  async purchases(@Query(zodPipe(listPurchasesDto)) query: ListPurchasesDto) {
    const { items, total } = await this.admin.listPurchases(query);
    return { items: items.map(toAdminPurchaseResponse), total, page: query.page, pageSize: query.pageSize };
  }
}

@Controller({ path: "admin/live/coins/reconciliation", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLiveReconciliationController {
  constructor(
    private readonly admin: LiveCoinsAdminService,
    private readonly reconciliation: LiveCoinsReconciliationService,
  ) {}

  @Get()
  @ConsoleAccess("live:reconciliation:manage")
  async list(@Query(zodPipe(listReconciliationDto)) query: ListReconciliationDto) {
    const page = await this.admin.listReconciliation(query);
    return toReconciliationListResponse(page, query);
  }

  @Post(":id/recheck")
  @ConsoleAccess("live:reconciliation:manage")
  async recheck(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
  ) {
    const actor = requireUser(user);
    const { intent, verdict } = await this.reconciliation.recheckPurchase(params.id, actor.userId);
    return { purchase: toPurchaseStatusResponse(intent), verdict: toPurchaseVerdictResponse(verdict) };
  }

  @Post(":id/reconcile")
  @ConsoleAccess("live:reconciliation:manage")
  async reconcile(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
  ) {
    const actor = requireUser(user);
    const { intent, credited, verdict } = await this.reconciliation.reconcilePurchase(params.id, actor.userId);
    return { purchase: toPurchaseStatusResponse(intent), credited, verdict: toPurchaseVerdictResponse(verdict) };
  }
}
