import { Module } from "@nestjs/common";

import { AuthGuard } from "../../common/guards/auth.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { ENV, type Env } from "../../config/env.js";
import { PrismaModule } from "../../infrastructure/database/prisma.module.js";
import { PlatformModule } from "../platform/index.js";

import { AssistantController } from "./api/assistant.controller.js";
import {
  AssistantLimits,
  AssistantService,
} from "./application/assistant.service.js";
import { AssistantModel } from "./domain/assistant-model.js";
import { AssistantRepository } from "./infrastructure/assistant.repository.js";
import { OpenRouterModel } from "./infrastructure/openrouter.model.js";

@Module({
  imports: [PrismaModule, PlatformModule],
  controllers: [AssistantController],
  providers: [
    AuthGuard,
    RolesGuard,
    AssistantService,
    AssistantRepository,
    {
      provide: AssistantModel,
      inject: [ENV],
      useFactory: (env: Env) =>
        new OpenRouterModel({
          apiKey: env.OPENROUTER_API_KEY,
          model: env.ASSISTANT_MODEL,
          fallbackModel: env.ASSISTANT_FALLBACK_MODEL,
        }),
    },
    {
      provide: AssistantLimits,
      inject: [ENV],
      useFactory: (env: Env): AssistantLimits => ({
        dailyMessages: env.ASSISTANT_DAILY_MESSAGE_LIMIT,
      }),
    },
  ],
  exports: [AssistantService],
})
export class AssistantModule {}
