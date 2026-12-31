import { Injectable, Logger } from "@nestjs/common";

import { PrismaService } from "../../../infrastructure/database/prisma.service.js";

/**
 * Best-effort fan-out when an event becomes published. There's no generic
 * "follow an organiser" relationship in this app — the closest reliable
 * audience is users who already saved that organiser (SavedOrganiser).
 * Events with no organisation (posted directly by an individual) have no
 * audience to notify and are skipped.
 */
@Injectable()
export class EventPublishNotificationService {
  private readonly logger = new Logger(EventPublishNotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async notifyEventPublished(event: {
    eventId: string;
    title: string;
    organisationId: string | null;
    posterId: string;
  }): Promise<void> {
    if (!event.organisationId) return;
    try {
      const [organisation, savers] = await Promise.all([
        this.prisma.organisation.findUnique({
          where: { id: event.organisationId },
          select: { name: true },
        }),
        this.prisma.savedOrganiser.findMany({
          where: {
            organisationId: event.organisationId,
            userId: { not: event.posterId },
          },
          select: { userId: true },
        }),
      ]);
      if (!organisation || !savers.length) return;
      await this.prisma.notification.createMany({
        data: savers.map((saver) => ({
          userId: saver.userId,
          category: "EVENTS" as const,
          type: "EVENT_PUBLISHED",
          title: `New event from ${organisation.name}`,
          body: event.title,
          data: {
            type: "event_published",
            eventId: event.eventId,
            route: `/event/${event.eventId}`,
            deepLink: `eventis://event/${event.eventId}`,
          },
          dedupeKey: `event-published:${event.eventId}`,
        })),
        skipDuplicates: true,
      });
    } catch (error) {
      this.logger.warn(
        `Could not fan out event-published notifications for ${event.eventId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
