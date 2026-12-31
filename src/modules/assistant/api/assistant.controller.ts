import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import {
  ConsoleAccess,
  Roles,
} from "../../../common/decorators/roles.decorator.js";
import {
  AuthGuard,
  OptionalAuth,
  type AuthenticatedUser,
} from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { AssistantService } from "../application/assistant.service.js";
import {
  ASSISTANT_PLATFORMS,
  MAX_QUESTION_LENGTH,
} from "../domain/assistant.js";

const platformSchema = z.enum(ASSISTANT_PLATFORMS);
const configQuery = z.object({ platform: platformSchema });
const askBody = z.object({
  platform: platformSchema,
  message: z.string().trim().min(1).max(MAX_QUESTION_LENGTH),
  conversationId: z.string().uuid().optional(),
});
const summaryQuery = z.object({
  days: z.coerce.number().int().min(1).max(30).default(7),
});
const unresolvedQuery = z.object({
  platform: platformSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

@Controller({ version: "1" })
@UseGuards(AuthGuard, RolesGuard)
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @OptionalAuth()
  @Get("assistant/config")
  config(@Query(zodPipe(configQuery)) query: z.infer<typeof configQuery>) {
    return this.assistant.config(query.platform);
  }

  @OptionalAuth()
  @HttpCode(200)
  @Post("assistant/messages")
  ask(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: FastifyRequest,
    @Body(zodPipe(askBody)) body: z.infer<typeof askBody>,
  ) {
    return this.assistant.ask({
      ...body,
      userId: user?.userId ?? null,
      ip: req.ip,
    });
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/assistant/summary")
  summary(@Query(zodPipe(summaryQuery)) query: z.infer<typeof summaryQuery>) {
    return this.assistant.summary(query.days);
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/assistant/unresolved")
  unresolved(
    @Query(zodPipe(unresolvedQuery)) query: z.infer<typeof unresolvedQuery>,
  ) {
    return this.assistant.listUnresolved(query);
  }
}
