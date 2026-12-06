import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import type {} from "@fastify/multipart";
import { z } from "zod";

import { CurrentUser } from "../../../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { AuthGuard, type AuthenticatedUser } from "../../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../../common/pipes/zod-validation.pipe.js";
import { LiveCoinsAdminService, type UploadedIconFile } from "../application/live-coins-admin.service.js";
import { LiveCoinsService } from "../application/live-coins.service.js";
import {
  toAdminGiftResponse,
  toAdminPackageResponse,
  toAdminWalletResponse,
  toGiftResponse,
  toPackageResponse,
  toWalletResponse,
} from "../mappers/live-coins.mapper.js";

import {
  createGiftFieldsDto,
  createPackageDto,
  idParamDto,
  listWalletsDto,
  reorderDto,
  updateGiftFieldsDto,
  updatePackageDto,
  type CreatePackageDto,
  type ListWalletsDto,
  type ReorderDto,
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
  constructor(private readonly coins: LiveCoinsService) {}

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
  checkout() {
    return this.coins.checkout();
  }

  @Get("payments/:id")
  paymentStatus() {
    return this.coins.paymentStatus();
  }
}

@Controller({ path: "live/gifts", version: "1" })
@UseGuards(AuthGuard)
export class LiveGiftsController {
  constructor(private readonly coins: LiveCoinsService) {}

  @Get()
  async gifts() {
    return { gifts: (await this.coins.gifts()).map(toGiftResponse) };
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
