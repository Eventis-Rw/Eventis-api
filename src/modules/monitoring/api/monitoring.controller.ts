import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import {
  ConsoleAccess,
  Roles,
} from "../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../common/errors/app-error.js";
import { AuthGuard, Public } from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { MonitoringDashboardService } from "../application/monitoring-dashboard.service.js";
import {
  MONITORING_EVENT_CATEGORIES,
  MONITORING_INCIDENT_STATUSES,
  MONITORING_SEVERITIES,
} from "../domain/monitoring.types.js";

const hoursQuery = z.object({
  hours: z.coerce.number().int().min(1).max(168).default(24),
});

const incidentsQuery = z.object({
  status: z.enum(MONITORING_INCIDENT_STATUSES).optional(),
  severity: z.enum(MONITORING_SEVERITIES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const eventsQuery = z.object({
  hours: z.coerce.number().int().min(1).max(168).default(24),
  severity: z.enum(MONITORING_SEVERITIES).optional(),
  category: z.enum(MONITORING_EVENT_CATEGORIES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const reportsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(90).default(30),
});

const testAlertBody = z.object({
  message: z.string().trim().max(500).optional(),
});

const telegramUpdateBody = z.object({
  update_id: z.number().int(),
  message: z
    .object({
      message_id: z.number().int(),
      text: z.string().optional(),
      chat: z.object({
        id: z.number(),
        type: z.string().optional(),
      }),
      from: z
        .object({
          id: z.number(),
          username: z.string().optional(),
          first_name: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

@Controller({ version: "1" })
@UseGuards(AuthGuard, RolesGuard)
export class MonitoringController {
  constructor(private readonly monitoring: MonitoringDashboardService) {}

  @Public()
  @HttpCode(200)
  @Post("monitoring/telegram/webhook")
  async telegramWebhook(
    @Headers("x-telegram-bot-api-secret-token") secretToken: string | undefined,
    @Body(zodPipe(telegramUpdateBody))
    update: z.infer<typeof telegramUpdateBody>,
  ) {
    if (!this.monitoring.verifyTelegramWebhook(secretToken)) {
      throw AppError.unauthenticated("Invalid Telegram webhook secret");
    }
    const normalizedUpdate = {
      update_id: update.update_id,
      ...(update.message
        ? {
            message: {
              message_id: update.message.message_id,
              ...(update.message.text !== undefined
                ? { text: update.message.text }
                : {}),
              chat: {
                id: update.message.chat.id,
                ...(update.message.chat.type !== undefined
                  ? { type: update.message.chat.type }
                  : {}),
              },
              ...(update.message.from
                ? {
                    from: {
                      id: update.message.from.id,
                      ...(update.message.from.username !== undefined
                        ? { username: update.message.from.username }
                        : {}),
                      ...(update.message.from.first_name !== undefined
                        ? { first_name: update.message.from.first_name }
                        : {}),
                    },
                  }
                : {}),
            },
          }
        : {}),
    };
    return this.monitoring.handleTelegramWebhookUpdate(normalizedUpdate);
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/monitoring/overview")
  overview(@Query(zodPipe(hoursQuery)) query: z.infer<typeof hoursQuery>) {
    return this.monitoring.getOverview(query.hours);
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/monitoring/endpoints")
  endpoints(@Query(zodPipe(hoursQuery)) query: z.infer<typeof hoursQuery>) {
    return this.monitoring.getEndpoints(query.hours);
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/monitoring/incidents")
  incidents(
    @Query(zodPipe(incidentsQuery)) query: z.infer<typeof incidentsQuery>,
  ) {
    return this.monitoring.listIncidents({
      limit: query.limit,
      ...(query.status ? { status: query.status } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
    });
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/monitoring/errors")
  errors(@Query(zodPipe(eventsQuery)) query: z.infer<typeof eventsQuery>) {
    return this.monitoring.listEvents({
      hours: query.hours,
      limit: query.limit,
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.category ? { category: query.category } : {}),
    });
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @Get("admin/monitoring/reports")
  reports(@Query(zodPipe(reportsQuery)) query: z.infer<typeof reportsQuery>) {
    return this.monitoring.listReports(query.limit);
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @HttpCode(200)
  @Post("admin/monitoring/reports/trigger")
  triggerReport() {
    return this.monitoring.triggerReport();
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @HttpCode(200)
  @Post("admin/monitoring/checks/run")
  runChecks() {
    return this.monitoring.runChecksNow();
  }

  @Roles("admin")
  @ConsoleAccess("reports:manage")
  @HttpCode(200)
  @Post("admin/monitoring/test-alert")
  testAlert(
    @Body(zodPipe(testAlertBody)) body: z.infer<typeof testAlertBody>,
  ) {
    return this.monitoring.sendTestAlert(body.message);
  }
}
