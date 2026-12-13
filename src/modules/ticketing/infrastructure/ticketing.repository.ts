import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type EventTicketTier as PrismaTier,
  type EventTicketingConfig as PrismaConfig,
  type SavedVenueTemplate as PrismaSavedTemplate,
  type TicketHold as PrismaHold,
  type TicketOrder as PrismaOrder,
  type TicketPass as PrismaPass,
  type VenueLayout as PrismaVenueLayout,
  type VenueLayoutItem as PrismaVenueItem,
} from "@prisma/client";

import { ERROR_CODES } from "@eventis/contracts";

import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import {
  availableTierCapacity,
  evaluateCheckIn,
  generateOrderCode,
  generateTicketCode,
  holdExpiresAt,
  type EventGuestSummary,
  type EventTicketTier,
  type EventTicketingConfig,
  type TicketHold,
  type TicketOrder,
  type TicketOrderWithPasses,
  type TicketPass,
  type TicketPassWithEvent,
  type TicketPaymentMethod,
  type TicketingMode,
} from "../domain/ticketing.js";
import {
  availableSeatsForItem,
  seatsConsumedForBooking,
  type SavedVenueTemplate,
  type SavedVenueTemplateItem,
  type VenueBookMode,
  type VenueElevation,
  type VenueItemKind,
  type VenueLayout,
  type VenueLayoutItem,
  type VenueTemplateId,
} from "../domain/venue-layout.js";

export interface TicketingEventSnapshot {
  readonly eventId: string;
  readonly title: string;
  readonly status: string;
  readonly posterId: string;
  readonly organisationId: string | null;
  readonly startDate: Date;
  readonly time: string;
  readonly endDate: Date | null;
  readonly endTime: string | null;
  readonly location: string;
  readonly coverImage: string | null;
  readonly isPaid: boolean;
  readonly priceMinor: bigint | null;
  readonly currency: string;
  readonly capacity: number | null;
  readonly bookingUrl: string | null;
}

export interface TicketingUserSnapshot {
  readonly id: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface UpsertTierInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly capacity?: number | null | undefined;
  readonly perOrderMax: number;
  readonly position: number;
  readonly isActive: boolean;
  readonly salesEndAt?: Date | null | undefined;
}

export interface UpsertVenueItemInput {
  readonly id?: string | undefined;
  readonly clientKey?: string | null | undefined;
  readonly kind: VenueItemKind;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly elevation: VenueElevation;
  readonly bookable: boolean;
  readonly bookMode: VenueBookMode;
  readonly seats: number;
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly tierId?: string | null | undefined;
  readonly perk?: string | null | undefined;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface PassToIssue {
  readonly id: string;
  readonly ticketCode: string;
  readonly qrPayload: string;
  readonly keyVersion: number;
  readonly attendeeName: string;
}

export type PassBuilder = (input: {
  ticketId: string;
  eventId: string;
  ticketCode: string;
  attendeeName: string;
}) => PassToIssue;

export interface CheckInAttemptResult {
  readonly outcome:
    | "checked_in"
    | "already_checked_in"
    | "reverted"
    | "wrong_event"
    | "cancelled"
    | "not_found";
  readonly pass?: TicketPass;
}

export interface EventTicketHolderContact {
  readonly userId: string;
  readonly email: string | null;
  readonly attendeeName: string;
  readonly orderCode: string;
}

export interface UserEventAttendanceStats {
  readonly userId: string;
  readonly attendedEventsCount: number;
  readonly checkedInEventsCount: number;
  readonly hostedEventsCount: number;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

@Injectable()
export class TicketingRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findEventForTicketing(
    eventId: string,
  ): Promise<TicketingEventSnapshot | null> {
    if (!isUuid(eventId)) return null;
    const row = await this.prisma.event.findUnique({
      where: { eventId },
      select: {
        eventId: true,
        title: true,
        status: true,
        posterId: true,
        organisationId: true,
        startDate: true,
        time: true,
        endDate: true,
        endTime: true,
        location: true,
        coverImage: true,
        isPaid: true,
        priceMinor: true,
        currency: true,
        capacity: true,
        bookingUrl: true,
      },
    });
    if (!row) return null;
    return {
      ...row,
      currency: row.currency.trim(),
    };
  }

  async isOrganisationMember(
    userId: string,
    organisationId: string,
  ): Promise<boolean> {
    const member = await this.prisma.organisationMember.findUnique({
      where: {
        organisationId_userId: { organisationId, userId },
      },
      select: { userId: true },
    });
    return Boolean(member);
  }

  async findUserContact(userId: string): Promise<TicketingUserSnapshot | null> {
    if (!isUuid(userId)) return null;
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        displayName: true,
        email: true,
        phone: true,
      },
    });
  }

  // ---------- Event Ticketing Config & Tiers ----------

  async getTicketingConfig(
    eventId: string,
  ): Promise<EventTicketingConfig | null> {
    if (!isUuid(eventId)) return null;
    const [config, tiers] = await Promise.all([
      this.prisma.eventTicketingConfig.findUnique({ where: { eventId } }),
      this.prisma.eventTicketTier.findMany({
        where: { eventId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      }),
    ]);
    if (!config && tiers.length === 0) return null;
    if (!config) {
      const firstTier = tiers[0]!;
      return {
        id: eventId,
        eventId,
        mode: "IN_APP",
        rsvpEnabled: true,
        currency: firstTier.currency.trim(),
        tiers: tiers.map(toTierDomain),
        createdAt: firstTier.createdAt,
        updatedAt: firstTier.updatedAt,
      };
    }
    return toConfigDomain(config, tiers);
  }

  async upsertTicketingConfig(
    eventId: string,
    input: {
      mode: TicketingMode;
      rsvpEnabled: boolean;
      currency: string;
      tiers: readonly UpsertTierInput[];
    },
  ): Promise<EventTicketingConfig> {
    return this.prisma.$transaction(async (tx) => {
      const config = await tx.eventTicketingConfig.upsert({
        where: { eventId },
        create: {
          eventId,
          mode: input.mode,
          rsvpEnabled: input.rsvpEnabled,
          currency: input.currency,
        },
        update: {
          mode: input.mode,
          rsvpEnabled: input.rsvpEnabled,
          currency: input.currency,
        },
      });

      const existingTiers = await tx.eventTicketTier.findMany({
        where: { eventId },
      });
      const existingById = new Map(existingTiers.map((t) => [t.id, t]));
      const keptIds = new Set<string>();

      for (let i = 0; i < input.tiers.length; i += 1) {
        const tier = input.tiers[i]!;
        const existing = tier.id && isUuid(tier.id)
          ? existingById.get(tier.id)
          : undefined;

        if (existing) {
          if (
            tier.capacity !== null &&
            tier.capacity !== undefined &&
            tier.capacity < existing.soldCount
          ) {
            throw AppError.validation({
              tiers: [
                `Tier "${tier.name}" capacity (${tier.capacity}) cannot be lower than sold tickets (${existing.soldCount})`,
              ],
            });
          }
          keptIds.add(existing.id);
          await tx.eventTicketTier.update({
            where: { id: existing.id },
            data: {
              name: tier.name,
              description: tier.description ?? null,
              priceMinor: tier.priceMinor,
              currency: tier.currency,
              capacity: tier.capacity ?? null,
              perOrderMax: tier.perOrderMax,
              position: i,
              isActive: tier.isActive,
              salesEndAt: tier.salesEndAt ?? null,
            },
          });
        } else {
          const created = await tx.eventTicketTier.create({
            data: {
              eventId,
              name: tier.name,
              description: tier.description ?? null,
              priceMinor: tier.priceMinor,
              currency: tier.currency,
              capacity: tier.capacity ?? null,
              perOrderMax: tier.perOrderMax,
              position: i,
              isActive: tier.isActive,
              salesEndAt: tier.salesEndAt ?? null,
            },
          });
          keptIds.add(created.id);
        }
      }

      // Remove unsold dropped tiers; deactivate sold ones so sales history stays intact.
      for (const existing of existingTiers) {
        if (keptIds.has(existing.id)) continue;
        if (existing.soldCount > 0) {
          await tx.eventTicketTier.update({
            where: { id: existing.id },
            data: { isActive: false },
          });
        } else {
          await tx.eventTicketTier.delete({ where: { id: existing.id } });
        }
      }

      const freshTiers = await tx.eventTicketTier.findMany({
        where: { eventId, isActive: true },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      });
      return toConfigDomain(config, freshTiers);
    });
  }

  async getActiveHoldsByTier(
    eventId: string,
    now: Date,
  ): Promise<Map<string, number>> {
    const rows = await this.prisma.ticketHold.groupBy({
      by: ["tierId"],
      where: {
        eventId,
        tierId: { not: null },
        releasedAt: null,
        expiresAt: { gt: now },
      },
      _sum: { quantity: true },
    });
    const map = new Map<string, number>();
    for (const row of rows) {
      if (row.tierId) {
        map.set(row.tierId, row._sum.quantity ?? 0);
      }
    }
    return map;
  }

  // ---------- 2D / 3D Venue Layouts & Reusable Templates ----------

  async getVenueLayout(eventId: string): Promise<VenueLayout | null> {
    if (!isUuid(eventId)) return null;
    const row = await this.prisma.venueLayout.findUnique({
      where: { eventId },
      include: {
        items: {
          orderBy: [{ elevation: "asc" }, { createdAt: "asc" }],
        },
      },
    });
    return row ? toVenueLayoutDomain(row) : null;
  }

  async getActiveHoldsByVenueItem(
    eventId: string,
    now: Date,
  ): Promise<Map<string, number>> {
    const rows = await this.prisma.ticketHold.groupBy({
      by: ["venueItemId"],
      where: {
        eventId,
        venueItemId: { not: null },
        releasedAt: null,
        expiresAt: { gt: now },
      },
      _sum: { quantity: true },
    });
    const map = new Map<string, number>();
    for (const row of rows) {
      if (row.venueItemId) {
        map.set(row.venueItemId, row._sum.quantity ?? 0);
      }
    }
    return map;
  }

  async upsertVenueLayout(
    eventId: string,
    input: {
      name: string;
      templateId: VenueTemplateId;
      aspectRatio: number;
      layoutMeta?: Record<string, unknown> | undefined;
      items: readonly UpsertVenueItemInput[];
    },
  ): Promise<VenueLayout> {
    return this.prisma.$transaction(async (tx) => {
      const existingLayout = await tx.venueLayout.findUnique({
        where: { eventId },
        include: { items: true },
      });

      const layout = existingLayout
        ? await tx.venueLayout.update({
            where: { id: existingLayout.id },
            data: {
              name: input.name,
              templateId: input.templateId,
              aspectRatio: new Prisma.Decimal(input.aspectRatio),
              version: { increment: 1 },
              layoutMeta: (input.layoutMeta ?? {}) as Prisma.InputJsonValue,
            },
          })
        : await tx.venueLayout.create({
            data: {
              eventId,
              name: input.name,
              templateId: input.templateId,
              aspectRatio: new Prisma.Decimal(input.aspectRatio),
              version: 1,
              layoutMeta: (input.layoutMeta ?? {}) as Prisma.InputJsonValue,
            },
          });

      const existingItems = existingLayout?.items ?? [];
      const byId = new Map(existingItems.map((it) => [it.id, it]));
      const byClientKey = new Map(
        existingItems
          .filter((it) => it.clientKey)
          .map((it) => [it.clientKey!, it]),
      );
      const keptIds = new Set<string>();

      for (const item of input.items) {
        const matched =
          (item.id && isUuid(item.id) ? byId.get(item.id) : undefined) ??
          (item.clientKey ? byClientKey.get(item.clientKey) : undefined);

        if (matched) {
          if (item.bookable && item.seats < matched.soldSeats) {
            throw AppError.validation({
              items: [
                `"${item.label}" seat count (${item.seats}) cannot be less than already booked seats (${matched.soldSeats})`,
              ],
            });
          }
          keptIds.add(matched.id);
          await tx.venueLayoutItem.update({
            where: { id: matched.id },
            data: {
              clientKey: item.clientKey ?? matched.clientKey,
              kind: item.kind,
              label: item.label,
              x: new Prisma.Decimal(item.x),
              y: new Prisma.Decimal(item.y),
              width: new Prisma.Decimal(item.width),
              height: new Prisma.Decimal(item.height),
              rotation: new Prisma.Decimal(item.rotation),
              elevation: item.elevation,
              bookable: item.bookable,
              bookMode: item.bookMode,
              seats: item.bookable ? item.seats : 0,
              priceMinor: item.bookable ? item.priceMinor : 0n,
              currency: item.currency,
              tierId: item.tierId && isUuid(item.tierId) ? item.tierId : null,
              perk: item.perk ?? null,
              meta: (item.meta ?? {}) as Prisma.InputJsonValue,
            },
          });
        } else {
          const created = await tx.venueLayoutItem.create({
            data: {
              layoutId: layout.id,
              clientKey: item.clientKey ?? (item.id && !isUuid(item.id) ? item.id : null),
              kind: item.kind,
              label: item.label,
              x: new Prisma.Decimal(item.x),
              y: new Prisma.Decimal(item.y),
              width: new Prisma.Decimal(item.width),
              height: new Prisma.Decimal(item.height),
              rotation: new Prisma.Decimal(item.rotation),
              elevation: item.elevation,
              bookable: item.bookable,
              bookMode: item.bookMode,
              seats: item.bookable ? item.seats : 0,
              priceMinor: item.bookable ? item.priceMinor : 0n,
              currency: item.currency,
              tierId: item.tierId && isUuid(item.tierId) ? item.tierId : null,
              perk: item.perk ?? null,
              meta: (item.meta ?? {}) as Prisma.InputJsonValue,
            },
          });
          keptIds.add(created.id);
        }
      }

      for (const oldItem of existingItems) {
        if (keptIds.has(oldItem.id)) continue;
        if (oldItem.soldSeats > 0) {
          throw AppError.conflict(
            ERROR_CODES.ORDER_ALREADY_PAID,
            `Cannot remove "${oldItem.label}" because it already has ${oldItem.soldSeats} booked seat(s)`,
          );
        }
        await tx.venueLayoutItem.delete({ where: { id: oldItem.id } });
      }

      const fresh = await tx.venueLayout.findUniqueOrThrow({
        where: { id: layout.id },
        include: {
          items: { orderBy: [{ elevation: "asc" }, { createdAt: "asc" }] },
        },
      });
      return toVenueLayoutDomain(fresh);
    });
  }

  async listSavedVenueTemplates(
    ownerId: string,
    organisationId?: string | null,
  ): Promise<SavedVenueTemplate[]> {
    const rows = await this.prisma.savedVenueTemplate.findMany({
      where: organisationId
        ? { OR: [{ ownerId }, { organisationId }] }
        : { ownerId },
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(toSavedTemplateDomain);
  }

  async createSavedVenueTemplate(input: {
    ownerId: string;
    organisationId?: string | null;
    name: string;
    templateId: VenueTemplateId;
    aspectRatio: number;
    items: readonly SavedVenueTemplateItem[];
    layoutMeta?: Record<string, unknown>;
  }): Promise<SavedVenueTemplate> {
    const serializedItems = input.items.map((item) => ({
      ...item,
      priceMinor: item.priceMinor.toString(10),
    }));
    const row = await this.prisma.savedVenueTemplate.create({
      data: {
        ownerId: input.ownerId,
        organisationId: input.organisationId ?? null,
        name: input.name,
        templateId: input.templateId,
        aspectRatio: new Prisma.Decimal(input.aspectRatio),
        items: serializedItems as unknown as Prisma.InputJsonValue,
        layoutMeta: (input.layoutMeta ?? {}) as Prisma.InputJsonValue,
      },
    });
    return toSavedTemplateDomain(row);
  }

  // ---------- Atomic Holds ----------

  async createHoldAtomic(input: {
    eventId: string;
    userId: string;
    tierId?: string | null;
    venueItemId?: string | null;
    quantity: number;
    now: Date;
  }): Promise<TicketHold> {
    return this.prisma.$transaction(async (tx) => {
      const expiresAt = holdExpiresAt(input.now);

      if (input.venueItemId) {
        if (!isUuid(input.venueItemId)) {
          throw AppError.notFound("Venue table");
        }
        // Row-level lock prevents concurrent buyers from double-booking the same table/seat.
        await tx.$executeRaw`SELECT id FROM venue_layout_items WHERE id = ${input.venueItemId}::uuid FOR UPDATE`;

        const itemRow = await tx.venueLayoutItem.findUnique({
          where: { id: input.venueItemId },
          include: { layout: { select: { eventId: true } } },
        });
        if (!itemRow || itemRow.layout.eventId !== input.eventId || !itemRow.bookable) {
          throw AppError.notFound("Bookable venue table");
        }

        await tx.ticketHold.updateMany({
          where: {
            venueItemId: itemRow.id,
            releasedAt: null,
            expiresAt: { lte: input.now },
          },
          data: { releasedAt: input.now },
        });

        const heldAgg = await tx.ticketHold.aggregate({
          where: {
            venueItemId: itemRow.id,
            releasedAt: null,
            expiresAt: { gt: input.now },
          },
          _sum: { quantity: true },
        });

        const activeHeld = heldAgg._sum.quantity ?? 0;
        const domainItem = toVenueItemDomain(itemRow);
        const seatsNeeded = seatsConsumedForBooking(domainItem, input.quantity);
        const available = availableSeatsForItem(domainItem, activeHeld);

        if (available < seatsNeeded) {
          throw AppError.conflict(
            ERROR_CODES.SOLD_OUT,
            `"${domainItem.label}" does not have enough available seats right now`,
          );
        }

        const hold = await tx.ticketHold.create({
          data: {
            eventId: input.eventId,
            userId: input.userId,
            venueItemId: itemRow.id,
            tierId: itemRow.tierId,
            quantity: seatsNeeded,
            expiresAt,
          },
        });
        return toHoldDomain(hold);
      }

      if (input.tierId) {
        if (!isUuid(input.tierId)) {
          throw AppError.notFound("Ticket tier");
        }
        await tx.$executeRaw`SELECT id FROM event_ticket_tiers WHERE id = ${input.tierId}::uuid FOR UPDATE`;

        const tierRow = await tx.eventTicketTier.findFirst({
          where: { id: input.tierId, eventId: input.eventId, isActive: true },
        });
        if (!tierRow) {
          throw AppError.notFound("Ticket tier");
        }

        await tx.ticketHold.updateMany({
          where: {
            tierId: tierRow.id,
            releasedAt: null,
            expiresAt: { lte: input.now },
          },
          data: { releasedAt: input.now },
        });

        const heldAgg = await tx.ticketHold.aggregate({
          where: {
            tierId: tierRow.id,
            releasedAt: null,
            expiresAt: { gt: input.now },
          },
          _sum: { quantity: true },
        });

        const available = availableTierCapacity(
          toTierDomain(tierRow),
          heldAgg._sum.quantity ?? 0,
        );
        if (available !== null && available < input.quantity) {
          throw AppError.conflict(
            ERROR_CODES.SOLD_OUT,
            `Not enough tickets remaining in "${tierRow.name}"`,
          );
        }

        const hold = await tx.ticketHold.create({
          data: {
            eventId: input.eventId,
            userId: input.userId,
            tierId: tierRow.id,
            quantity: input.quantity,
            expiresAt,
          },
        });
        return toHoldDomain(hold);
      }

      throw AppError.validation({
        target: ["Either table_id or tier_id is required to hold inventory"],
      });
    });
  }

  async releaseHold(holdId: string, userId: string, now: Date): Promise<void> {
    if (!isUuid(holdId)) throw AppError.notFound("Hold");
    const hold = await this.prisma.ticketHold.findUnique({ where: { id: holdId } });
    if (!hold || hold.userId !== userId) {
      throw AppError.notFound("Hold");
    }
    if (hold.releasedAt) return;
    await this.prisma.ticketHold.update({
      where: { id: holdId },
      data: { releasedAt: now },
    });
  }

  // ---------- Atomic Orders & Passes ----------

  async findVenueItemForEvent(
    eventId: string,
    venueItemIdOrClientKey: string,
  ): Promise<VenueLayoutItem | null> {
    const layout = await this.prisma.venueLayout.findUnique({
      where: { eventId },
      select: { id: true },
    });
    if (!layout) return null;

    const item = isUuid(venueItemIdOrClientKey)
      ? await this.prisma.venueLayoutItem.findFirst({
          where: { layoutId: layout.id, id: venueItemIdOrClientKey },
        })
      : await this.prisma.venueLayoutItem.findFirst({
          where: { layoutId: layout.id, clientKey: venueItemIdOrClientKey },
        });
    return item ? toVenueItemDomain(item) : null;
  }

  async findTierForEvent(
    eventId: string,
    tierId: string,
  ): Promise<EventTicketTier | null> {
    if (!isUuid(tierId)) return null;
    const row = await this.prisma.eventTicketTier.findFirst({
      where: { id: tierId, eventId, isActive: true },
    });
    return row ? toTierDomain(row) : null;
  }

  /**
   * Atomically creates a TicketOrder.
   * - Free orders (`isFree === true`): reserves inventory, marks CONFIRMED,
   *   issues signed TicketPass rows, syncs EventRegistration, writes Outbox.
   * - Paid orders (`isFree === false`): validates or creates a 10-min hold,
   *   creates a PENDING_PAYMENT order, and issues ZERO passes until the
   *   payment module confirms settlement via PaymentCompletionRegistry.
   */
  async createOrderAtomic(input: {
    eventId: string;
    userId: string;
    tierId: string | null;
    tierName: string;
    venueItemId: string | null;
    tableLabel: string | null;
    holdId?: string | null;
    inventoryUnits: number;
    passCount: number;
    unitPriceMinor: bigint;
    totalPriceMinor: bigint;
    currency: string;
    paymentMethod: TicketPaymentMethod;
    deliveryEmail: string | null;
    attendeePhone: string | null;
    guestNames: readonly string[];
    isFree: boolean;
    now: Date;
    buildPass: PassBuilder;
  }): Promise<TicketOrderWithPasses> {
    return this.prisma.$transaction(async (tx) => {
      // Lock target inventory row to guarantee race-free booking.
      if (input.venueItemId) {
        await tx.$executeRaw`SELECT id FROM venue_layout_items WHERE id = ${input.venueItemId}::uuid FOR UPDATE`;
      } else if (input.tierId) {
        await tx.$executeRaw`SELECT id FROM event_ticket_tiers WHERE id = ${input.tierId}::uuid FOR UPDATE`;
      }

      // Release expired holds for this target first.
      if (input.venueItemId) {
        await tx.ticketHold.updateMany({
          where: {
            venueItemId: input.venueItemId,
            releasedAt: null,
            expiresAt: { lte: input.now },
          },
          data: { releasedAt: input.now },
        });
      } else if (input.tierId) {
        await tx.ticketHold.updateMany({
          where: {
            tierId: input.tierId,
            releasedAt: null,
            expiresAt: { lte: input.now },
          },
          data: { releasedAt: input.now },
        });
      }

      let existingHold: PrismaHold | null = null;
      if (input.holdId && isUuid(input.holdId)) {
        existingHold = await tx.ticketHold.findUnique({
          where: { id: input.holdId },
        });
        if (
          !existingHold ||
          existingHold.userId !== input.userId ||
          existingHold.eventId !== input.eventId ||
          existingHold.releasedAt !== null ||
          existingHold.expiresAt.getTime() <= input.now.getTime()
        ) {
          throw AppError.conflict(
            ERROR_CODES.ORDER_EXPIRED,
            "Your table/seat hold has expired. Please select your seats again.",
          );
        }
      }

      // Check remaining inventory excluding the caller's own hold if present.
      if (input.venueItemId) {
        const item = await tx.venueLayoutItem.findUniqueOrThrow({
          where: { id: input.venueItemId },
        });
        const heldAgg = await tx.ticketHold.aggregate({
          where: {
            venueItemId: item.id,
            releasedAt: null,
            expiresAt: { gt: input.now },
            ...(existingHold ? { id: { not: existingHold.id } } : {}),
          },
          _sum: { quantity: true },
        });
        const available = availableSeatsForItem(
          toVenueItemDomain(item),
          heldAgg._sum.quantity ?? 0,
        );
        if (available < input.inventoryUnits) {
          throw AppError.conflict(
            ERROR_CODES.SOLD_OUT,
            `"${item.label}" is no longer available`,
          );
        }
      } else if (input.tierId) {
        const tier = await tx.eventTicketTier.findUniqueOrThrow({
          where: { id: input.tierId },
        });
        const heldAgg = await tx.ticketHold.aggregate({
          where: {
            tierId: tier.id,
            releasedAt: null,
            expiresAt: { gt: input.now },
            ...(existingHold ? { id: { not: existingHold.id } } : {}),
          },
          _sum: { quantity: true },
        });
        const available = availableTierCapacity(
          toTierDomain(tier),
          heldAgg._sum.quantity ?? 0,
        );
        if (available !== null && available < input.inventoryUnits) {
          throw AppError.conflict(
            ERROR_CODES.SOLD_OUT,
            `Not enough tickets remaining in "${tier.name}"`,
          );
        }
      }

      const orderCode = generateOrderCode();
      const expiry = input.isFree
        ? null
        : (existingHold?.expiresAt ?? holdExpiresAt(input.now));

      const orderRow = await tx.ticketOrder.create({
        data: {
          orderCode,
          eventId: input.eventId,
          userId: input.userId,
          tierId: input.tierId,
          tierName: input.tierName,
          venueItemId: input.venueItemId,
          tableLabel: input.tableLabel,
          quantity: input.passCount,
          unitPriceMinor: input.unitPriceMinor,
          totalPriceMinor: input.totalPriceMinor,
          currency: input.currency,
          paymentMethod: input.paymentMethod,
          deliveryEmail: input.deliveryEmail,
          attendeePhone: input.attendeePhone,
          guestNames: [...input.guestNames] as Prisma.InputJsonValue,
          status: input.isFree ? "CONFIRMED" : "PENDING_PAYMENT",
          expiresAt: expiry,
          paidAt: input.isFree ? input.now : null,
        },
      });

      if (!input.isFree) {
        // Paid order: lock inventory with a 10-minute hold attached to this order.
        if (existingHold) {
          await tx.ticketHold.update({
            where: { id: existingHold.id },
            data: { orderId: orderRow.id, quantity: input.inventoryUnits },
          });
        } else if (input.venueItemId || input.tierId) {
          await tx.ticketHold.create({
            data: {
              eventId: input.eventId,
              userId: input.userId,
              tierId: input.tierId,
              venueItemId: input.venueItemId,
              quantity: input.inventoryUnits,
              expiresAt: expiry!,
              orderId: orderRow.id,
            },
          });
        }
        return { order: toOrderDomain(orderRow), passes: [] };
      }

      // Free RSVP / 0 RWF order: immediately commit inventory & issue signed passes.
      if (existingHold) {
        await tx.ticketHold.update({
          where: { id: existingHold.id },
          data: { orderId: orderRow.id, releasedAt: input.now },
        });
      }
      if (input.venueItemId) {
        await tx.venueLayoutItem.update({
          where: { id: input.venueItemId },
          data: { soldSeats: { increment: input.inventoryUnits } },
        });
      }
      if (input.tierId) {
        await tx.eventTicketTier.update({
          where: { id: input.tierId },
          data: { soldCount: { increment: input.passCount } },
        });
      }

      const issuedPasses = await issuePassesInTx(tx, orderRow, input.guestNames, input.buildPass);
      await syncEventRegistrationInTx(tx, input.eventId, input.userId);
      await tx.outbox.create({
        data: {
          aggregateType: "ticket_order",
          aggregateId: orderRow.id,
          eventType: "ticketing.order.confirmed",
          payload: {
            orderId: orderRow.id,
            orderCode: orderRow.orderCode,
            eventId: orderRow.eventId,
            userId: orderRow.userId,
            passCount: issuedPasses.length,
            totalPriceMinor: orderRow.totalPriceMinor.toString(10),
            currency: orderRow.currency.trim(),
          },
        },
      });

      return {
        order: toOrderDomain(orderRow),
        passes: issuedPasses.map(toPassDomain),
      };
    });
  }

  async attachPaymentIntent(
    orderId: string,
    paymentIntentId: string,
  ): Promise<TicketOrder> {
    const row = await this.prisma.ticketOrder.update({
      where: { id: orderId },
      data: { paymentIntentId },
    });
    return toOrderDomain(row);
  }

  async markOrderTerminalAndReleaseHolds(
    orderId: string,
    status: "FAILED" | "EXPIRED" | "CANCELLED",
    now: Date,
  ): Promise<TicketOrder> {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.ticketOrder.update({
        where: { id: orderId },
        data: { status },
      });
      await tx.ticketHold.updateMany({
        where: { orderId, releasedAt: null },
        data: { releasedAt: now },
      });
      return toOrderDomain(order);
    });
  }

  /**
   * Idempotently confirms a paid TicketOrder and issues signed TicketPass rows
   * after the payments module confirms provider settlement.
   */
  async confirmPaidOrderAndIssuePasses(input: {
    orderId: string;
    paymentIntentId: string;
    paidAt: Date;
    now: Date;
    buildPass: PassBuilder;
  }): Promise<{
    readonly order: TicketOrder;
    readonly passes: readonly TicketPass[];
    readonly newlyConfirmed: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM ticket_orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;

      const orderRow = await tx.ticketOrder.findUnique({
        where: { id: input.orderId },
      });
      if (!orderRow) {
        throw AppError.notFound("Ticket order");
      }

      // Idempotent guard: duplicate webhook / poll reconciliation never double-issues passes.
      if (orderRow.status === "CONFIRMED") {
        const existingPasses = await tx.ticketPass.findMany({
          where: { orderId: orderRow.id },
          orderBy: { createdAt: "asc" },
        });
        return {
          order: toOrderDomain(orderRow),
          passes: existingPasses.map(toPassDomain),
          newlyConfirmed: false,
        };
      }

      if (orderRow.venueItemId) {
        await tx.$executeRaw`SELECT id FROM venue_layout_items WHERE id = ${orderRow.venueItemId}::uuid FOR UPDATE`;
        const item = await tx.venueLayoutItem.findUnique({
          where: { id: orderRow.venueItemId },
        });
        if (item) {
          const seatsToConsume = seatsConsumedForBooking(
            toVenueItemDomain(item),
            orderRow.quantity,
          );
          await tx.venueLayoutItem.update({
            where: { id: item.id },
            data: { soldSeats: { increment: seatsToConsume } },
          });
        }
      }

      if (orderRow.tierId) {
        await tx.$executeRaw`SELECT id FROM event_ticket_tiers WHERE id = ${orderRow.tierId}::uuid FOR UPDATE`;
        await tx.eventTicketTier.update({
          where: { id: orderRow.tierId },
          data: { soldCount: { increment: orderRow.quantity } },
        });
      }

      await tx.ticketHold.updateMany({
        where: { orderId: orderRow.id, releasedAt: null },
        data: { releasedAt: input.now },
      });

      const confirmedOrder = await tx.ticketOrder.update({
        where: { id: orderRow.id },
        data: {
          status: "CONFIRMED",
          paymentIntentId: orderRow.paymentIntentId ?? input.paymentIntentId,
          paidAt: input.paidAt,
        },
      });

      const names = parseGuestNamesJson(confirmedOrder.guestNames, confirmedOrder.quantity);
      const issuedPasses = await issuePassesInTx(tx, confirmedOrder, names, input.buildPass);
      await syncEventRegistrationInTx(tx, confirmedOrder.eventId, confirmedOrder.userId);

      await tx.outbox.create({
        data: {
          aggregateType: "ticket_order",
          aggregateId: confirmedOrder.id,
          eventType: "ticketing.order.confirmed",
          payload: {
            orderId: confirmedOrder.id,
            orderCode: confirmedOrder.orderCode,
            eventId: confirmedOrder.eventId,
            userId: confirmedOrder.userId,
            paymentIntentId: input.paymentIntentId,
            passCount: issuedPasses.length,
            totalPriceMinor: confirmedOrder.totalPriceMinor.toString(10),
            currency: confirmedOrder.currency.trim(),
          },
        },
      });

      return {
        order: toOrderDomain(confirmedOrder),
        passes: issuedPasses.map(toPassDomain),
        newlyConfirmed: true,
      };
    });
  }

  // ---------- Queries ----------

  async findOrderWithPasses(
    orderId: string,
  ): Promise<TicketOrderWithPasses | null> {
    if (!isUuid(orderId)) return null;
    const row = await this.prisma.ticketOrder.findUnique({
      where: { id: orderId },
      include: {
        passes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!row) return null;
    return {
      order: toOrderDomain(row),
      passes: row.passes.map(toPassDomain),
    };
  }

  async findPassWithEventById(
    passId: string,
  ): Promise<TicketPassWithEvent | null> {
    if (!isUuid(passId)) return null;
    const row = await this.prisma.ticketPass.findUnique({
      where: { id: passId },
      include: {
        event: {
          select: {
            title: true,
            startDate: true,
            time: true,
            endDate: true,
            endTime: true,
            location: true,
            coverImage: true,
          },
        },
        order: {
          select: {
            orderCode: true,
            paymentMethod: true,
          },
        },
      },
    });
    return row ? toPassWithEventDomain(row) : null;
  }

  async listUserPasses(userId: string): Promise<TicketPassWithEvent[]> {
    const rows = await this.prisma.ticketPass.findMany({
      where: { userId },
      include: {
        event: {
          select: {
            title: true,
            startDate: true,
            time: true,
            endDate: true,
            endTime: true,
            location: true,
            coverImage: true,
          },
        },
        order: {
          select: {
            orderCode: true,
            paymentMethod: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(toPassWithEventDomain);
  }

  async listEventGuests(eventId: string): Promise<{
    readonly passes: readonly TicketPass[];
    readonly summary: EventGuestSummary;
  }> {
    const [passRows, orderRows, eventRow] = await Promise.all([
      this.prisma.ticketPass.findMany({
        where: { eventId },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.ticketOrder.findMany({
        where: { eventId, status: "CONFIRMED" },
        select: { status: true, totalPriceMinor: true },
      }),
      this.prisma.event.findUnique({
        where: { eventId },
        select: { currency: true },
      }),
    ]);

    const passes = passRows.map(toPassDomain);
    let totalIssued = 0;
    let checkedIn = 0;
    let cancelled = 0;
    for (const p of passes) {
      if (p.status === "CANCELLED") cancelled += 1;
      else {
        totalIssued += 1;
        if (p.status === "CHECKED_IN") checkedIn += 1;
      }
    }
    let revenueMinor = 0n;
    for (const o of orderRows) {
      revenueMinor += o.totalPriceMinor;
    }

    return {
      passes,
      summary: {
        totalIssued,
        checkedIn,
        cancelled,
        revenueMinor,
        currency: eventRow?.currency.trim() ?? "RWF",
      },
    };
  }

  // ---------- Atomic Door Check-In & Cancellation ----------

  async checkInPassAtomic(input: {
    eventId: string;
    passId?: string | undefined;
    ticketCode?: string | undefined;
    checkedInBy: string;
    clientScanId?: string | undefined;
    now: Date;
  }): Promise<CheckInAttemptResult> {
    return this.prisma.$transaction(async (tx) => {
      // Offline scanner dedupe: if this exact clientScanId already succeeded, return idempotently.
      if (input.clientScanId) {
        const deduped = await tx.ticketPass.findUnique({
          where: { clientScanId: input.clientScanId },
        });
        if (deduped) {
          return {
            outcome: "already_checked_in",
            pass: toPassDomain(deduped),
          };
        }
      }

      const passRow =
        input.passId && isUuid(input.passId)
          ? await tx.ticketPass.findUnique({ where: { id: input.passId } })
          : input.ticketCode
            ? await tx.ticketPass.findUnique({
                where: { ticketCode: input.ticketCode.toUpperCase() },
              })
            : null;

      if (!passRow) {
        return { outcome: "not_found" };
      }

      const decision = evaluateCheckIn(toPassDomain(passRow), input.eventId);
      if (decision === "wrong_event") {
        return { outcome: "wrong_event", pass: toPassDomain(passRow) };
      }
      if (decision === "cancelled") {
        return { outcome: "cancelled", pass: toPassDomain(passRow) };
      }
      if (decision === "already_checked_in") {
        return { outcome: "already_checked_in", pass: toPassDomain(passRow) };
      }

      // Conditional update prevents two simultaneous door scanners from admitting twice.
      const updated = await tx.ticketPass.updateMany({
        where: { id: passRow.id, status: "ISSUED" },
        data: {
          status: "CHECKED_IN",
          checkedInAt: input.now,
          checkedInBy: input.checkedInBy,
          ...(input.clientScanId ? { clientScanId: input.clientScanId } : {}),
        },
      });

      const fresh = await tx.ticketPass.findUniqueOrThrow({
        where: { id: passRow.id },
      });

      if (updated.count === 0) {
        return { outcome: "already_checked_in", pass: toPassDomain(fresh) };
      }

      await tx.outbox.create({
        data: {
          aggregateType: "ticket_pass",
          aggregateId: fresh.id,
          eventType: "ticketing.pass.checked_in",
          payload: {
            passId: fresh.id,
            eventId: fresh.eventId,
            ticketCode: fresh.ticketCode,
            checkedInBy: input.checkedInBy,
            checkedInAt: input.now.toISOString(),
          },
        },
      });

      return { outcome: "checked_in", pass: toPassDomain(fresh) };
    });
  }

  async revertCheckInPassAtomic(passId: string): Promise<CheckInAttemptResult> {
    if (!isUuid(passId)) return { outcome: "not_found" };
    return this.prisma.$transaction(async (tx) => {
      const passRow = await tx.ticketPass.findUnique({ where: { id: passId } });
      if (!passRow) return { outcome: "not_found" };
      if (passRow.status === "CANCELLED") {
        return { outcome: "cancelled", pass: toPassDomain(passRow) };
      }
      if (passRow.status === "ISSUED") {
        return { outcome: "reverted", pass: toPassDomain(passRow) };
      }
      const updated = await tx.ticketPass.update({
        where: { id: passRow.id },
        data: {
          status: "ISSUED",
          checkedInAt: null,
          checkedInBy: null,
          clientScanId: null,
        },
      });
      return { outcome: "reverted", pass: toPassDomain(updated) };
    });
  }

  async listActiveEventTicketHolders(
    eventId: string,
  ): Promise<EventTicketHolderContact[]> {
    if (!isUuid(eventId)) return [];
    const orders = await this.prisma.ticketOrder.findMany({
      where: {
        eventId,
        status: { in: ["CONFIRMED", "PENDING_PAYMENT"] },
      },
      include: {
        user: {
          select: {
            email: true,
            displayName: true,
            firstName: true,
            lastName: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    const seen = new Set<string>();
    const holders: EventTicketHolderContact[] = [];
    for (const order of orders) {
      const email = order.deliveryEmail?.trim() || order.user.email?.trim() || null;
      const dedupeKey = `${order.userId}:${(email ?? "").toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const names = parseGuestNamesJson(order.guestNames, 1);
      const fallbackName =
        order.user.displayName?.trim() ||
        [order.user.firstName, order.user.lastName].filter(Boolean).join(" ").trim() ||
        "Eventis Guest";

      holders.push({
        userId: order.userId,
        email,
        attendeeName: names[0] ?? fallbackName,
        orderCode: order.orderCode,
      });
    }
    return holders;
  }

  /**
   * Persists a deduped in-app Notification row and returns the user's Expo
   * push tokens so the notification service can dispatch a real push alert.
   */
  async recordEventNotificationAndFetchTokens(input: {
    userId: string;
    type: string;
    title: string;
    body: string;
    data: Record<string, unknown>;
    dedupeKey: string;
  }): Promise<string[]> {
    if (!isUuid(input.userId)) return [];

    const existing = await this.prisma.notification.findUnique({
      where: {
        userId_dedupeKey: {
          userId: input.userId,
          dedupeKey: input.dedupeKey,
        },
      },
      select: { id: true },
    });
    if (existing) {
      return [];
    }

    await this.prisma.notification.create({
      data: {
        userId: input.userId,
        category: "EVENTS",
        type: input.type,
        title: input.title,
        body: input.body,
        data: input.data as Prisma.InputJsonValue,
        dedupeKey: input.dedupeKey,
      },
    });

    const tokens = await this.prisma.pushToken.findMany({
      where: { userId: input.userId },
      select: { token: true },
    });
    return tokens.map((t) => t.token);
  }

  async getUserAttendanceStats(userId: string): Promise<UserEventAttendanceStats> {
    if (!isUuid(userId)) {
      return {
        userId,
        attendedEventsCount: 0,
        checkedInEventsCount: 0,
        hostedEventsCount: 0,
      };
    }

    const [passes, registrations, hostedEventsCount] = await Promise.all([
      this.prisma.ticketPass.findMany({
        where: {
          userId,
          status: { in: ["ISSUED", "CHECKED_IN"] },
        },
        select: { eventId: true, status: true },
      }),
      this.prisma.eventRegistration.findMany({
        where: { userId },
        select: { eventId: true },
      }),
      this.prisma.event.count({
        where: { posterId: userId, status: "published" },
      }),
    ]);

    const attendedEventIds = new Set<string>();
    const checkedInEventIds = new Set<string>();

    for (const pass of passes) {
      attendedEventIds.add(pass.eventId);
      if (pass.status === "CHECKED_IN") {
        checkedInEventIds.add(pass.eventId);
      }
    }
    for (const reg of registrations) {
      attendedEventIds.add(reg.eventId);
    }

    return {
      userId,
      attendedEventsCount: attendedEventIds.size,
      checkedInEventsCount: checkedInEventIds.size,
      hostedEventsCount,
    };
  }

  async cancelPassAtomic(input: {
    passId: string;
    actorUserId: string;
    isEventOrganiser: boolean;
  }): Promise<TicketPass> {
    if (!isUuid(input.passId)) throw AppError.notFound("Ticket pass");

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM ticket_passes WHERE id = ${input.passId}::uuid FOR UPDATE`;

      const passRow = await tx.ticketPass.findUnique({
        where: { id: input.passId },
      });
      if (!passRow) throw AppError.notFound("Ticket pass");

      if (!input.isEventOrganiser && passRow.userId !== input.actorUserId) {
        throw AppError.forbidden("You cannot cancel someone else's ticket");
      }
      if (passRow.status === "CHECKED_IN") {
        throw AppError.conflict(
          ERROR_CODES.TICKET_ALREADY_CHECKED_IN,
          "A checked-in ticket cannot be cancelled",
        );
      }
      if (passRow.status === "CANCELLED") {
        return toPassDomain(passRow);
      }

      const updated = await tx.ticketPass.update({
        where: { id: passRow.id },
        data: { status: "CANCELLED" },
      });

      const remainingActive = await tx.ticketPass.count({
        where: { orderId: passRow.orderId, status: { not: "CANCELLED" } },
      });

      if (passRow.tierId) {
        await tx.$executeRaw`
          UPDATE event_ticket_tiers
          SET sold_count = GREATEST(0, sold_count - 1)
          WHERE id = ${passRow.tierId}::uuid
        `;
      }

      if (passRow.venueItemId) {
        const item = await tx.venueLayoutItem.findUnique({
          where: { id: passRow.venueItemId },
        });
        if (item) {
          if (item.bookMode === "TABLE" && remainingActive === 0) {
            await tx.$executeRaw`
              UPDATE venue_layout_items
              SET sold_seats = GREATEST(0, sold_seats - ${item.seats})
              WHERE id = ${item.id}::uuid
            `;
          } else if (item.bookMode === "SEAT") {
            await tx.$executeRaw`
              UPDATE venue_layout_items
              SET sold_seats = GREATEST(0, sold_seats - 1)
              WHERE id = ${item.id}::uuid
            `;
          }
        }
      }

      if (remainingActive === 0) {
        await tx.ticketOrder.update({
          where: { id: passRow.orderId },
          data: { status: "CANCELLED" },
        });
      }

      return toPassDomain(updated);
    });
  }
}

// ---------- Internal Transaction Helpers & Mappers ----------

async function issuePassesInTx(
  tx: Prisma.TransactionClient,
  order: PrismaOrder,
  guestNames: readonly string[],
  buildPass: PassBuilder,
): Promise<PrismaPass[]> {
  const created: PrismaPass[] = [];
  for (const name of guestNames) {
    const ticketId = randomUUID();
    const ticketCode = generateTicketCode();
    const built = buildPass({
      ticketId,
      eventId: order.eventId,
      ticketCode,
      attendeeName: name,
    });
    const row = await tx.ticketPass.create({
      data: {
        id: built.id,
        orderId: order.id,
        eventId: order.eventId,
        userId: order.userId,
        tierId: order.tierId,
        tierName: order.tierName,
        venueItemId: order.venueItemId,
        tableLabel: order.tableLabel,
        ticketCode: built.ticketCode,
        qrPayload: built.qrPayload,
        keyVersion: built.keyVersion,
        attendeeName: built.attendeeName,
        attendeeEmail: order.deliveryEmail,
        unitPriceMinor: order.unitPriceMinor,
        currency: order.currency.trim(),
        status: "ISSUED",
      },
    });
    created.push(row);
  }
  return created;
}

async function syncEventRegistrationInTx(
  tx: Prisma.TransactionClient,
  eventId: string,
  userId: string,
): Promise<void> {
  await tx.eventRegistration.upsert({
    where: { eventId_userId: { eventId, userId } },
    create: { eventId, userId },
    update: {},
  });
}

function parseGuestNamesJson(raw: Prisma.JsonValue, fallbackCount: number): string[] {
  if (Array.isArray(raw)) {
    const names = raw
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    if (names.length > 0) return names;
  }
  const out: string[] = [];
  for (let i = 0; i < Math.max(1, fallbackCount); i += 1) {
    out.push(i === 0 ? "Eventis Guest" : `Eventis Guest ${i + 1}`);
  }
  return out;
}

function toConfigDomain(
  row: PrismaConfig,
  tiers: readonly PrismaTier[],
): EventTicketingConfig {
  return {
    id: row.id,
    eventId: row.eventId,
    mode: row.mode,
    rsvpEnabled: row.rsvpEnabled,
    currency: row.currency.trim(),
    tiers: tiers.map(toTierDomain),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toTierDomain(row: PrismaTier): EventTicketTier {
  return {
    id: row.id,
    eventId: row.eventId,
    name: row.name,
    description: row.description,
    priceMinor: row.priceMinor,
    currency: row.currency.trim(),
    capacity: row.capacity,
    soldCount: row.soldCount,
    perOrderMax: row.perOrderMax,
    position: row.position,
    isActive: row.isActive,
    salesEndAt: row.salesEndAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toVenueItemDomain(row: PrismaVenueItem): VenueLayoutItem {
  return {
    id: row.id,
    layoutId: row.layoutId,
    clientKey: row.clientKey,
    kind: row.kind as VenueItemKind,
    label: row.label,
    x: row.x.toNumber(),
    y: row.y.toNumber(),
    width: row.width.toNumber(),
    height: row.height.toNumber(),
    rotation: row.rotation.toNumber(),
    elevation: row.elevation === 2 ? 2 : row.elevation === 1 ? 1 : 0,
    bookable: row.bookable,
    bookMode: row.bookMode,
    seats: row.seats,
    soldSeats: row.soldSeats,
    priceMinor: row.priceMinor,
    currency: row.currency.trim(),
    tierId: row.tierId,
    perk: row.perk,
    meta:
      typeof row.meta === "object" && row.meta !== null && !Array.isArray(row.meta)
        ? row.meta
        : {},
  };
}

function toVenueLayoutDomain(
  row: PrismaVenueLayout & { items: PrismaVenueItem[] },
): VenueLayout {
  return {
    id: row.id,
    eventId: row.eventId,
    name: row.name,
    templateId: row.templateId as VenueTemplateId,
    aspectRatio: row.aspectRatio.toNumber(),
    version: row.version,
    layoutMeta:
      typeof row.layoutMeta === "object" &&
      row.layoutMeta !== null &&
      !Array.isArray(row.layoutMeta)
        ? row.layoutMeta
        : {},
    items: row.items.map(toVenueItemDomain),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSavedTemplateDomain(row: PrismaSavedTemplate): SavedVenueTemplate {
  const rawItems = Array.isArray(row.items) ? row.items : [];
  const items: SavedVenueTemplateItem[] = rawItems
    .filter(
      (v): v is Prisma.JsonObject =>
        typeof v === "object" && v !== null && !Array.isArray(v),
    )
    .map((item) => ({
      clientKey: typeof item["clientKey"] === "string" ? item["clientKey"] : null,
      kind: (typeof item["kind"] === "string" ? item["kind"] : "round_table") as VenueItemKind,
      label: typeof item["label"] === "string" ? item["label"] : "Table",
      x: typeof item["x"] === "number" ? item["x"] : 50,
      y: typeof item["y"] === "number" ? item["y"] : 50,
      width: typeof item["width"] === "number" ? item["width"] : 14,
      height: typeof item["height"] === "number" ? item["height"] : 14,
      rotation: typeof item["rotation"] === "number" ? item["rotation"] : 0,
      elevation: item["elevation"] === 2 ? 2 : item["elevation"] === 1 ? 1 : 0,
      bookable: Boolean(item["bookable"]),
      bookMode: item["bookMode"] === "SEAT" ? "SEAT" : "TABLE",
      seats: typeof item["seats"] === "number" ? item["seats"] : 0,
      priceMinor:
        typeof item["priceMinor"] === "string" && /^\d+$/.test(item["priceMinor"])
          ? BigInt(item["priceMinor"])
          : 0n,
      currency: typeof item["currency"] === "string" ? item["currency"] : "RWF",
      perk: typeof item["perk"] === "string" ? item["perk"] : null,
      meta:
        typeof item["meta"] === "object" &&
        item["meta"] !== null &&
        !Array.isArray(item["meta"])
          ? item["meta"]
          : {},
    }));

  return {
    id: row.id,
    ownerId: row.ownerId,
    organisationId: row.organisationId,
    name: row.name,
    templateId: row.templateId as VenueTemplateId,
    aspectRatio: row.aspectRatio.toNumber(),
    items,
    layoutMeta:
      typeof row.layoutMeta === "object" &&
      row.layoutMeta !== null &&
      !Array.isArray(row.layoutMeta)
        ? row.layoutMeta
        : {},
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toHoldDomain(row: PrismaHold): TicketHold {
  return {
    id: row.id,
    eventId: row.eventId,
    userId: row.userId,
    tierId: row.tierId,
    venueItemId: row.venueItemId,
    quantity: row.quantity,
    expiresAt: row.expiresAt,
    orderId: row.orderId,
    releasedAt: row.releasedAt,
    createdAt: row.createdAt,
  };
}

function toOrderDomain(row: PrismaOrder): TicketOrder {
  return {
    id: row.id,
    orderCode: row.orderCode,
    eventId: row.eventId,
    userId: row.userId,
    tierId: row.tierId,
    tierName: row.tierName,
    venueItemId: row.venueItemId,
    tableLabel: row.tableLabel,
    quantity: row.quantity,
    unitPriceMinor: row.unitPriceMinor,
    totalPriceMinor: row.totalPriceMinor,
    currency: row.currency.trim(),
    paymentMethod: row.paymentMethod as TicketPaymentMethod,
    paymentIntentId: row.paymentIntentId,
    deliveryEmail: row.deliveryEmail,
    attendeePhone: row.attendeePhone,
    guestNames: parseGuestNamesJson(row.guestNames, row.quantity),
    status: row.status,
    expiresAt: row.expiresAt,
    paidAt: row.paidAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPassDomain(row: PrismaPass): TicketPass {
  return {
    id: row.id,
    orderId: row.orderId,
    eventId: row.eventId,
    userId: row.userId,
    tierId: row.tierId,
    tierName: row.tierName,
    venueItemId: row.venueItemId,
    tableLabel: row.tableLabel,
    ticketCode: row.ticketCode,
    qrPayload: row.qrPayload,
    keyVersion: row.keyVersion,
    attendeeName: row.attendeeName,
    attendeeEmail: row.attendeeEmail,
    unitPriceMinor: row.unitPriceMinor,
    currency: row.currency.trim(),
    status: row.status,
    checkedInAt: row.checkedInAt,
    checkedInBy: row.checkedInBy,
    clientScanId: row.clientScanId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPassWithEventDomain(
  row: PrismaPass & {
    event: {
      title: string;
      startDate: Date;
      time: string;
      endDate: Date | null;
      endTime: string | null;
      location: string;
      coverImage: string | null;
    };
    order: {
      orderCode: string;
      paymentMethod: string;
    };
  },
): TicketPassWithEvent {
  return {
    ...toPassDomain(row),
    eventTitle: row.event.title,
    eventStartDate: row.event.startDate,
    eventTime: row.event.time,
    eventEndDate: row.event.endDate,
    eventEndTime: row.event.endTime,
    eventLocation: row.event.location,
    eventCoverImage: row.event.coverImage,
    orderCode: row.order.orderCode,
    paymentMethod: row.order.paymentMethod as TicketPaymentMethod,
  };
}
