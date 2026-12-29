import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { CurrentUser } from "../../common/decorators/current-user.decorator.js";
import { ConsoleAccess, Roles } from "../../common/decorators/roles.decorator.js";
import { AppError } from "../../common/errors/app-error.js";
import {
  AuthGuard,
  Public,
  type AuthenticatedUser,
} from "../../common/guards/auth.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { zodPipe } from "../../common/pipes/zod-validation.pipe.js";
import { IdentityModule } from "../identity/index.js";
import { PlatformModule } from "../platform/index.js";

import { HostAccessModule } from "./host-access/index.js";
import { LiveCoinsModule } from "./live-coins/index.js";
import { LiveDirectoryModule } from "./live-directory/index.js";
import {
  GROUP_CALL_ROOM_RE,
  LiveService,
  type AdminLiveParticipantAction,
} from "./live.service.js";
const liveEventRefSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(140),
  image: z.string().trim().max(1200).optional(),
  date: z.string().trim().max(60),
  time: z.string().trim().max(40),
  location: z.string().trim().max(180),
  description: z.string().trim().max(1000),
  isPaid: z.boolean(),
  price: z.number().min(0),
  currency: z.string().trim().max(12),
});
const startSchema = z.object({
  title: z.string().trim().min(1).max(80),
  mode: z.enum(["video", "voice"]),
  chatEnabled: z.boolean().default(true),
  event: liveEventRefSchema.optional(),
});
const topicSchema = z.object({
  title: z.string().trim().max(80),
});
@Controller({ path: "live", version: "1" })
@UseGuards(AuthGuard)
export class LiveController {
  constructor(private readonly live: LiveService) {}
  @Get("config") @Public() config() {
    return this.live.getConfig();
  }
  @Get("rooms") @Public() list() {
    return this.live.list();
  }
  @Post("rooms") start(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodPipe(startSchema)) body: z.infer<typeof startSchema>,
  ) {
    return this.live.start(user.userId, body);
  }
  @Post("rooms/:id/watch") watch(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.live.watch(id, user.userId);
  }
  @Post("token") token(
    @CurrentUser() user: AuthenticatedUser,
    @Body(
      zodPipe(
        z.object({
          roomName: z
            .string()
            .regex(
              new RegExp(
                `^(eventis-live-[0-9a-f-]{36}|${GROUP_CALL_ROOM_RE.source})$`,
              ),
            ),
        }),
      ),
    )
    body: { roomName: string },
  ) {
    return this.live.token(body.roomName, user.userId);
  }
  @Delete("rooms/:id") end(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.live.end(id, user.userId);
  }
  @Patch("rooms/:id/topic") updateTopic(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodPipe(topicSchema)) body: z.infer<typeof topicSchema>,
  ) {
    return this.live.updateTopic(id, user.userId, body.title);
  }
  @Post("rooms/:id/heartbeat") heartbeat(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.live.heartbeat(id, user.userId);
  }
  @Post("rooms/:id/stage") stage(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(
      zodPipe(
        z.object({
          identity: z.string(),
          action: z.enum(["accept", "invite", "remove", "block"]),
        }),
      ),
    )
    body: { identity: string; action: string },
  ) {
    return this.live.stage(id, user.userId, body.identity, body.action);
  }
}
@Controller({ path: "admin/live/rooms", version: "1" })
@UseGuards(AuthGuard, RolesGuard)
@Roles("admin")
export class AdminLiveRoomsController {
  constructor(private readonly live: LiveService) {}

  @ConsoleAccess("live:rooms:manage")
  @Get()
  list() {
    return this.live.listAdminRooms();
  }

  @ConsoleAccess("live:rooms:manage")
  @Get(":id/participants")
  participants(@Param("id") id: string) {
    return this.live.getAdminRoomDetails(id);
  }

  @ConsoleAccess("live:rooms:manage")
  @Patch(":id")
  updateRoom(
    @Param("id") id: string,
    @Body(
      zodPipe(
        z.object({
          chatEnabled: z.boolean().optional(),
          title: z.string().trim().min(1).max(80).optional(),
        }),
      ),
    )
    body: { chatEnabled?: boolean | undefined; title?: string | undefined },
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    if (!actor) throw AppError.unauthenticated();
    return this.live.updateAdminRoom(id, actor.userId, body);
  }

  @ConsoleAccess("live:rooms:manage")
  @Post(":id/participants/:identity/moderate")
  moderateParticipant(
    @Param("id") id: string,
    @Param("identity") identity: string,
    @Body(
      zodPipe(
        z.object({
          action: z.enum([
            "remove_from_stage",
            "mute_chat",
            "unmute_chat",
            "kick",
            "block",
          ]),
          reason: z.string().trim().max(500).optional(),
        }),
      ),
    )
    body: { action: AdminLiveParticipantAction; reason?: string | undefined },
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    if (!actor) throw AppError.unauthenticated();
    return this.live.moderateAdminParticipant(
      id,
      identity,
      actor.userId,
      body.action,
      body.reason,
    );
  }

  @ConsoleAccess("live:rooms:manage")
  @Delete(":id")
  forceEnd(
    @Param("id") id: string,
    @Body(zodPipe(z.object({ reason: z.string().trim().min(1).max(500).default("Ended by administrator") }).optional()))
    body: { reason: string } | undefined,
    @CurrentUser() actor: AuthenticatedUser | undefined,
  ) {
    if (!actor) throw AppError.unauthenticated();
    return this.live.forceEndRoom(id, actor.userId, body?.reason ?? "Ended by administrator");
  }
}

@Module({
  imports: [IdentityModule, PlatformModule, HostAccessModule, LiveDirectoryModule, LiveCoinsModule],
  controllers: [LiveController, AdminLiveRoomsController],
  providers: [LiveService, RolesGuard],
})
export class LiveModule {}
