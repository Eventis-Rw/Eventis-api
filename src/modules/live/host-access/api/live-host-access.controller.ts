import { Body, Controller, Get, Param, Patch, Query, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { CurrentUser } from "../../../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { AuthGuard, type AuthenticatedUser } from "../../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../../common/pipes/zod-validation.pipe.js";
import { LiveHostAccessService } from "../application/live-host-access.service.js";
import {
  toAdminHostRequestDetailResponse,
  toAdminHostRequestResponse,
  toHostAccessMeResponse,
  toSubmittedRequestResponse,
} from "../mappers/live-host-access.mapper.js";

import {
  idParamDto,
  listHostRequestsAdminDto,
  reviewHostRequestDto,
  submitHostRequestDto,
  type ListHostRequestsAdminDto,
  type ReviewHostRequestDto,
  type SubmitHostRequestDto,
} from "./dto/live-host-access.dto.js";

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

@Controller({ path: "live/host-access", version: "1" })
@UseGuards(AuthGuard)
export class LiveHostAccessController {
  constructor(private readonly hostAccess: LiveHostAccessService) {}

  @Get("me")
  async me(@CurrentUser() user: AuthenticatedUser | undefined) {
    const actor = requireUser(user);
    return toHostAccessMeResponse(await this.hostAccess.state(actor.userId));
  }
}

@Controller({ path: "live/host-requests", version: "1" })
@UseGuards(AuthGuard)
export class LiveHostRequestsController {
  constructor(private readonly hostAccess: LiveHostAccessService) {}

  @Post()
  async submit(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(submitHostRequestDto)) body: SubmitHostRequestDto,
  ) {
    const actor = requireUser(user);
    const row = await this.hostAccess.submitRequest(actor.userId, body.reason);
    return toSubmittedRequestResponse(row);
  }
}

@Controller({ path: "admin/live/host-requests", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLiveHostRequestsController {
  constructor(private readonly hostAccess: LiveHostAccessService) {}

  @Get()
  @ConsoleAccess("live:host-requests:manage")
  async list(@Query(zodPipe(listHostRequestsAdminDto)) query: ListHostRequestsAdminDto) {
    const { items, total, page, pageSize } = await this.hostAccess.adminList(query);
    return {
      items: items.map((i) => toAdminHostRequestResponse(i.request, i.user, i.snapshot)),
      total,
      page,
      pageSize,
    };
  }

  @Get(":id")
  @ConsoleAccess("live:host-requests:manage")
  async get(@Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>) {
    const { request, user, snapshot, previousRequests } = await this.hostAccess.adminGet(
      params.id,
    );
    return toAdminHostRequestDetailResponse(request, user, snapshot, previousRequests);
  }

  @Patch(":id")
  @ConsoleAccess("live:host-requests:manage")
  async review(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParamDto)) params: z.infer<typeof idParamDto>,
    @Body(zodPipe(reviewHostRequestDto)) body: ReviewHostRequestDto,
  ) {
    const actor = requireUser(user);
    const updated = await this.hostAccess.review(
      actor.userId,
      params.id,
      body.action,
      body.adminNote,
    );
    const { user: requestUser, snapshot } = await this.hostAccess.adminGet(updated.id);
    return toAdminHostRequestResponse(updated, requestUser, snapshot);
  }
}
