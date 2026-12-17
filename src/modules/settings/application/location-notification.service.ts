import { Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";

const UPCOMING_WINDOW_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class LocationNotificationService {
  private readonly logger = new Logger(LocationNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async recordLocation(
    userId: string,
    input: { latitude: number; longitude: number; accuracy?: number | null | undefined },
  ) {
    const now = this.clock.now();
    await this.prisma.userLocation.upsert({
      where: { userId },
      create: {
        userId,
        latitude: input.latitude,
        longitude: input.longitude,
        accuracy: input.accuracy ?? null,
        recordedAt: now,
      },
      update: {
        latitude: input.latitude,
        longitude: input.longitude,
        accuracy: input.accuracy ?? null,
        recordedAt: now,
      },
    });

    const events = await this.prisma.event.findMany({
      where: {
        status: "published",
        OR: [
          {
            startDate: {
              gte: new Date(now.getTime() - UPCOMING_WINDOW_MS),
              lte: new Date(now.getTime() + UPCOMING_WINDOW_MS),
            },
          },
          { endDate: { gte: new Date(now.getTime() - UPCOMING_WINDOW_MS) } },
        ],
        latitude: { not: null },
        longitude: { not: null },
        radiusMeters: { not: null },
      },
      select: {
        eventId: true,
        title: true,
        location: true,
        latitude: true,
        longitude: true,
        radiusMeters: true,
        startDate: true,
        time: true,
        endDate: true,
        endTime: true,
        timezone: true,
      },
    });

    let notified = 0;
    for (const event of events) {
      const start = localDateTimeToUtc(event.startDate, event.time, event.timezone);
      const end = event.endDate
        ? localDateTimeToUtc(event.endDate, event.endTime ?? "23:59:59", event.timezone)
        : new Date(start.getTime() + UPCOMING_WINDOW_MS);
      if (now < new Date(start.getTime() - UPCOMING_WINDOW_MS) || now > end) continue;

      const distance = haversineMeters(
        input.latitude,
        input.longitude,
        event.latitude!.toNumber(),
        event.longitude!.toNumber(),
      );
      if (distance > event.radiusMeters! + (input.accuracy ?? 0)) continue;
      if (await this.notifyUser(userId, event, now)) notified++;
    }
    return { accepted: true, notified };
  }

  async scanRecentLocations(): Promise<number> {
    const since = new Date(this.clock.now().getTime() - UPCOMING_WINDOW_MS);
    const locations = await this.prisma.userLocation.findMany({
      where: { recordedAt: { gte: since } },
      select: { userId: true, latitude: true, longitude: true, accuracy: true },
      take: 10_000,
    });
    for (const location of locations) {
      await this.recordLocation(location.userId, {
        latitude: location.latitude.toNumber(),
        longitude: location.longitude.toNumber(),
        accuracy: location.accuracy?.toNumber(),
      });
    }
    return locations.length;
  }

  private async notifyUser(
    userId: string,
    event: {
      eventId: string;
      title: string;
      location: string;
    },
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const preferences = await tx.userNotificationPreference.findUnique({
        where: { userId },
        select: { eventRecommendations: true },
      });
      if (preferences?.eventRecommendations === false) return false;

      try {
        await tx.userLocationNotification.create({
          data: { userId, eventId: event.eventId, notifiedAt: now },
        });
      } catch {
        // The composite key makes concurrent location updates idempotent.
        return false;
      }

      const title = "An event is near you";
      const body = `${event.title} is happening at ${event.location}.`;
      const data = {
        eventId: event.eventId,
        route: `/event/${event.eventId}`,
        deepLink: `eventis://event/${event.eventId}`,
        notificationType: "LOCATION_EVENT",
      };
      await tx.notification.create({
        data: {
          userId,
          category: "EVENTS",
          type: "LOCATION_EVENT",
          title,
          body,
          data,
          dedupeKey: `location-event:${event.eventId}`,
        },
      });

      const tokens = await tx.pushToken.findMany({
        where: { userId },
        select: { id: true },
      });
      if (tokens.length) {
        await tx.pushDelivery.createMany({
          data: tokens.map((token) => ({
            tokenId: token.id,
            userId,
            title,
            body,
            data,
          })),
        });
      }
      return true;
    }).catch((error: unknown) => {
      this.logger.warn(
        `Could not create nearby event notification for ${userId}/${event.eventId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    });
  }
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const radians = (value: number) => value * Math.PI / 180;
  const a = Math.sin(radians(lat2 - lat1) / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2))
    * Math.sin(radians(lon2 - lon1) / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function localDateTimeToUtc(date: Date, time: string, timezone: string): Date {
  const [hours, minutes, seconds = "0"] = time.split(":");
  const naive = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    Number(hours),
    Number(minutes),
    Number(seconds),
  );
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(naive));
  const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  const displayed = Date.UTC(
    values.year!,
    values.month! - 1,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  return new Date(naive - (displayed - naive));
}
