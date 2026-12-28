import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import { Roles } from "../../../common/decorators/roles.decorator.js";
import { AuthGuard, type AuthenticatedUser } from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { ManualPaymentMethodsService } from "../application/manual-payment-methods.service.js";
import { fromApiPaymentMethod } from "../domain/payment.js";
import {
  fromApiMethodPlatform,
  fromApiPlatform,
  toManualPaymentMethodResponse,
} from "../mappers/manual-payment.mapper.js";

import {
  createManualPaymentMethodDto,
  listManualPaymentMethodsDto,
  setManualPaymentMethodActiveDto,
  updateManualPaymentMethodDto,
  type CreateManualPaymentMethodDto,
  type ListManualPaymentMethodsDto,
  type SetManualPaymentMethodActiveDto,
  type UpdateManualPaymentMethodDto,
} from "./dto/manual-payments.dto.js";


const idParam = z.object({ id: z.uuid() });

@Controller({ path: "admin/manual-payment-methods", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminManualPaymentMethodsController {
  constructor(private readonly methods: ManualPaymentMethodsService) {}

  @Get()
  async list(
    @Query(zodPipe(listManualPaymentMethodsDto)) query: ListManualPaymentMethodsDto,
  ) {
    const items = await this.methods.listAll(
      query.platform ? fromApiPlatform(query.platform) : undefined,
    );
    return { items: items.map(toManualPaymentMethodResponse) };
  }

  @Post()
  async create(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(createManualPaymentMethodDto)) body: CreateManualPaymentMethodDto,
  ) {
    const row = await this.methods.create(
      {
        provider: fromApiPaymentMethod(body.provider),
        platform: fromApiMethodPlatform(body.platform),
        accountName: body.account_name ?? null,
        momoCode: body.momo_code ?? null,
        phoneNumber: body.phone_number ?? null,
        instructions: body.instructions ?? null,
        currency: body.currency,
        isActive: body.is_active,
        displayOrder: body.display_order,
      },
      user?.userId,
    );
    return toManualPaymentMethodResponse(row);
  }

  @Patch(":id")
  async update(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParam)) params: z.infer<typeof idParam>,
    @Body(zodPipe(updateManualPaymentMethodDto)) body: UpdateManualPaymentMethodDto,
  ) {
    const row = await this.methods.update(
      params.id,
      {
        ...(body.provider ? { provider: fromApiPaymentMethod(body.provider) } : {}),
        ...(body.platform ? { platform: fromApiMethodPlatform(body.platform) } : {}),
        ...(body.account_name !== undefined ? { accountName: body.account_name } : {}),
        ...(body.momo_code !== undefined ? { momoCode: body.momo_code } : {}),
        ...(body.phone_number !== undefined ? { phoneNumber: body.phone_number } : {}),
        ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
        ...(body.currency !== undefined ? { currency: body.currency } : {}),
        ...(body.is_active !== undefined ? { isActive: body.is_active } : {}),
        ...(body.display_order !== undefined ? { displayOrder: body.display_order } : {}),
      },
      user?.userId,
    );
    return toManualPaymentMethodResponse(row);
  }

  @Patch(":id/status")
  async setStatus(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParam)) params: z.infer<typeof idParam>,
    @Body(zodPipe(setManualPaymentMethodActiveDto)) body: SetManualPaymentMethodActiveDto,
  ) {
    const row = await this.methods.setActive(params.id, body.is_active, user?.userId);
    return toManualPaymentMethodResponse(row);
  }

  @Delete(":id")
  async remove(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param(zodPipe(idParam)) params: z.infer<typeof idParam>,
  ) {
    await this.methods.delete(params.id, user?.userId);
    return { ok: true };
  }
}
