import { Body, Controller, HttpCode, Post, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";

import { AppError } from "../../../common/errors/app-error.js";
import { Public } from "../../../common/guards/auth.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { PaypackSubscriptionsWebhookService } from "../application/paypack-subscriptions-webhook.service.js";

import {
  paypackSubscriptionsWebhookDto,
  type PaypackSubscriptionsWebhookDto,
} from "./dto/paypack-webhook.dto.js";

/**
 * The one webhook URL registered with the dedicated subscriptions Paypack application —
 * entirely separate from /v1/live/coins/webhook (the Live-coins application's own URL).
 * Serves both FindLove and Organiser automatic payments, disambiguated by PaymentIntent
 * purpose/reference, not by having separate webhook URLs per service.
 */
@Controller({ path: "payments/webhook/paypack", version: "1" })
export class PaypackSubscriptionsWebhookController {
  constructor(private readonly webhooks: PaypackSubscriptionsWebhookService) {}

  @Post()
  @Public()
  @HttpCode(200)
  async webhook(
    @Req() req: FastifyRequest,
    @Body(zodPipe(paypackSubscriptionsWebhookDto)) body: PaypackSubscriptionsWebhookDto,
  ) {
    const rawBody = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      throw AppError.validation({
        signature: ["The raw request body is required to verify the webhook"],
      });
    }
    return this.webhooks.process({
      rawBody,
      signature: headerValue(req.headers["x-paypack-signature"]),
      payload: body,
    });
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
