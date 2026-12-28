import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../../common/decorators/roles.decorator.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  AuthGuard,
  type AuthenticatedUser,
} from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { PlatformMonitorService } from "../application/platform-monitor.service.js";

const idParam = z.object({ id: z.string().uuid() });
const commentParam = z.object({
  id: z.string().uuid(),
  commentId: z.string().uuid(),
});
const rolePatchSchema = z
  .object({
    accountType: z.enum(["CUSTOMER", "POSTER", "LOVE"]).optional(),
    posterKind: z.enum(["INDIVIDUAL", "BUSINESS"]).optional(),
    role: z.enum(["CUSTOMER", "ADMIN"]).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.accountType !== undefined ||
      v.posterKind !== undefined ||
      v.role !== undefined,
    { message: "Provide at least one role field to update" },
  );
const orgVerificationSchema = z
  .object({
    verificationStatus: z.enum(["UNVERIFIED", "PENDING", "VERIFIED", "REJECTED"]),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
const eventStatusSchema = z
  .object({
    status: z.enum(["draft", "published", "paused", "cancelled"]),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
const reasonSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
const resendTicketsSchema = z
  .object({
    email: z.string().trim().email().max(255).optional(),
  })
  .strict();
const storiesQuerySchema = z.object({
  includeExpired: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v !== "false"),
  limit: z.coerce.number().int().min(1).max(300).optional(),
});
const activityQuerySchema = z.object({
  category: z
    .enum([
      "all",
      "auth",
      "organisers",
      "events",
      "bookings",
      "checkins",
      "stories",
      "live",
      "chat",
      "payments",
      "reports",
      "admin",
    ])
    .optional(),
  userId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(10).max(300).optional(),
});

function requireActor(actor: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!actor) throw AppError.unauthenticated();
  return actor;
}

@Controller({ path: "admin", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class PlatformMonitorController {
  constructor(private readonly monitor: PlatformMonitorService) {}

  // ---------- Users 360 & Roles ----------

  @ConsoleAccess("users:read")
  @Get("users/directory")
  async userDirectory() {
    return { items: await this.monitor.listEnrichedUsers() };
  }

  @ConsoleAccess("users:read")
  @Get("users/:id/overview")
  userOverview(@Param(zodPipe(idParam)) p: z.infer<typeof idParam>) {
    return this.monitor.getUserOverview(p.id);
  }

  @ConsoleAccess("users:manage")
  @Patch("users/:id/role")
  updateUserRole(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(rolePatchSchema)) body: z.infer<typeof rolePatchSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    const admin = requireActor(actor);
    const unrestricted = admin.consolePermissions === undefined;
    return this.monitor.updateUserRole(p.id, admin.userId, body, unrestricted);
  }

  @ConsoleAccess("users:manage")
  @Post("users/:id/revoke-sessions")
  @HttpCode(200)
  revokeSessions(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.revokeUserSessions(p.id, requireActor(actor).userId);
  }

  // ---------- Organisations & Verified Tick ----------

  @ConsoleAccess("users:read")
  @Get("organisations")
  async organisations() {
    return { items: await this.monitor.listOrganisations() };
  }

  @ConsoleAccess("organisers:verify")
  @Patch("organisations/:id/verification")
  setOrganisationVerification(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(orgVerificationSchema))
    body: z.infer<typeof orgVerificationSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.setOrganisationVerification(
      p.id,
      body.verificationStatus,
      requireActor(actor).userId,
      body.reason,
    );
  }

  // ---------- Events & Comments Moderation ----------

  @ConsoleAccess("events:manage")
  @Patch("events/:id/status")
  updateEventStatus(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(eventStatusSchema)) body: z.infer<typeof eventStatusSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.updateEventStatus(
      p.id,
      body.status,
      requireActor(actor).userId,
      body.reason,
    );
  }

  @ConsoleAccess("events:manage")
  @Delete("events/:id")
  deleteEvent(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.deleteEvent(
      p.id,
      requireActor(actor).userId,
      body.reason,
    );
  }

  @ConsoleAccess("events:read")
  @Get("events/:id/comments")
  async eventComments(@Param(zodPipe(idParam)) p: z.infer<typeof idParam>) {
    return { items: await this.monitor.listEventComments(p.id) };
  }

  @ConsoleAccess("events:read")
  @Get("events/:id/insights")
  eventInsights(@Param(zodPipe(idParam)) p: z.infer<typeof idParam>) {
    return this.monitor.getEventInsights(p.id);
  }

  @ConsoleAccess("events:manage")
  @Delete("events/:id/comments/:commentId")
  deleteEventComment(
    @Param(zodPipe(commentParam)) p: z.infer<typeof commentParam>,
    @Body(zodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.deleteEventComment(
      p.id,
      p.commentId,
      requireActor(actor).userId,
      body.reason,
    );
  }

  // ---------- Bookings, Tickets & Gate Check-ins ----------

  @ConsoleAccess("bookings:read")
  @Get("bookings")
  bookings(
    @Query(
      zodPipe(
        z.object({ limit: z.coerce.number().int().min(10).max(500).optional() }),
      ),
    )
    query: { limit?: number | undefined },
  ) {
    return this.monitor.listBookings(query.limit);
  }

  @ConsoleAccess("bookings:manage")
  @Post("bookings/:id/refund")
  @HttpCode(200)
  refundBooking(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.refundBooking(
      p.id,
      requireActor(actor).userId,
      body.reason,
    );
  }

  @ConsoleAccess("bookings:manage")
  @Post("bookings/:id/resend-tickets")
  @HttpCode(200)
  resendBookingTickets(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(resendTicketsSchema)) body: z.infer<typeof resendTicketsSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.resendBookingTickets(
      p.id,
      requireActor(actor).userId,
      body.email,
    );
  }

  // ---------- Stories / Statuses ----------

  @ConsoleAccess("stories:manage")
  @Get("stories")
  stories(
    @Query(zodPipe(storiesQuerySchema))
    query: z.infer<typeof storiesQuerySchema>,
  ) {
    return this.monitor.listStories(query.includeExpired, query.limit);
  }

  @ConsoleAccess("stories:manage")
  @Get("stories/:id/insights")
  storyInsights(@Param(zodPipe(idParam)) p: z.infer<typeof idParam>) {
    return this.monitor.getStoryInsights(p.id);
  }

  @ConsoleAccess("stories:manage")
  @Delete("stories/:id")
  deleteStory(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(zodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.deleteStory(
      p.id,
      requireActor(actor).userId,
      body.reason,
    );
  }

  // ---------- Chat Extras (Calls, Polls, Ikibina Lists) ----------

  @ConsoleAccess("chat:view")
  @Get("chat/extras")
  chatExtras(
    @Query(
      zodPipe(
        z.object({ limit: z.coerce.number().int().min(10).max(200).optional() }),
      ),
    )
    query: { limit?: number | undefined },
  ) {
    return this.monitor.listChatExtras(query.limit);
  }

  // ---------- Unified Platform Activity Stream ----------

  @ConsoleAccess("activity:read")
  @Get("activity")
  async activity(
    @Query(zodPipe(activityQuerySchema))
    query: z.infer<typeof activityQuerySchema>,
  ) {
    return { items: await this.monitor.listPlatformActivity(query) };
  }

  // ---------- Unified Eventis Moderation (User Blocks & Support Tickets) ----------

  @ConsoleAccess("reports:manage")
  @Get("moderation/summary")
  moderationSummary(
    @Query(
      zodPipe(
        z.object({ limit: z.coerce.number().int().min(10).max(500).optional() }),
      ),
    )
    query: { limit?: number | undefined },
  ) {
    return this.monitor.getModerationSummary(query.limit);
  }

  @ConsoleAccess("reports:manage")
  @Patch("moderation/support/:id")
  updateSupportTicket(
    @Param(zodPipe(idParam)) p: z.infer<typeof idParam>,
    @Body(
      zodPipe(
        z.object({
          status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED"]),
          reason: z.string().trim().max(500).optional(),
        }),
      ),
    )
    body: { status: "OPEN" | "IN_PROGRESS" | "RESOLVED"; reason?: string | undefined },
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    return this.monitor.updateSupportReportStatus(
      p.id,
      body.status,
      requireActor(actor).userId,
      body.reason,
    );
  }
}
