import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import { z } from "zod";

import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { AccountReactivationService } from "../application/account-reactivation.service.js";

// A JWT is far longer than Fastify's default route-*parameter* length limit,
// so the token travels as a query string, never as a `:token` path segment.
const tokenQuerySchema = z.object({ token: z.string().min(1) });
const submitBodySchema = z.object({ message: z.string().trim().max(1000).optional() });

/**
 * Public, unauthenticated by design: this is the landing page behind the
 * "request to reopen my account" link in the deletion-scheduled email, for
 * someone who may no longer be able to sign in at all.
 */
@Controller({ path: "account-reactivation", version: "1" })
export class AccountReactivationController {
  constructor(private readonly service: AccountReactivationService) {}

  @Get()
  describe(@Query(zodPipe(tokenQuerySchema)) query: z.infer<typeof tokenQuerySchema>) {
    return this.service.describe(query.token);
  }

  @Post()
  @HttpCode(200)
  submit(
    @Query(zodPipe(tokenQuerySchema)) query: z.infer<typeof tokenQuerySchema>,
    @Body(zodPipe(submitBodySchema)) body: z.infer<typeof submitBodySchema>,
  ) {
    return this.service.submit(query.token, body.message);
  }
}
