/**
 * DOMAIN LAYER — 2D / 3D Venue Seating Layouts.
 *
 * Pure rules and value objects matching the Eventis mobile & web 2D/3D canvas
 * normalized 0..100 coordinate system. No framework, database, or I/O imports.
 */

export const VENUE_TEMPLATE_IDS = [
  "club_vip",
  "concert_stage",
  "gala_banquet",
  "conference",
  "blank",
] as const;
export type VenueTemplateId = (typeof VENUE_TEMPLATE_IDS)[number];

export const VENUE_ITEM_KINDS = [
  "round_table",
  "vip_booth",
  "standing_zone",
  "stage",
  "dj_booth",
  "bar",
  "dance_floor",
  "entrance",
] as const;
export type VenueItemKind = (typeof VENUE_ITEM_KINDS)[number];

export type VenueBookMode = "TABLE" | "SEAT";
export type VenueElevation = 0 | 1 | 2;

export interface VenueLayoutItem {
  readonly id: string;
  readonly layoutId: string;
  readonly clientKey: string | null;
  readonly kind: VenueItemKind;
  readonly label: string;
  /** Center X in normalized 0..100 room coordinates. */
  readonly x: number;
  /** Center Y in normalized 0..100 room coordinates. */
  readonly y: number;
  /** Width in normalized 0..100 room units. */
  readonly width: number;
  /** Height in normalized 0..100 room units. */
  readonly height: number;
  /** Rotation in degrees (0..360). */
  readonly rotation: number;
  /** Visual elevation tier in 3D isometric/perspective view (0 floor, 1 raised VIP, 2 main stage). */
  readonly elevation: VenueElevation;
  readonly bookable: boolean;
  readonly bookMode: VenueBookMode;
  readonly seats: number;
  readonly soldSeats: number;
  /** Price in minor units (RWF = zero decimals). Whole-table price when bookMode=TABLE, else per-seat. */
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly tierId: string | null;
  readonly perk: string | null;
  /** Optional 3D/accessibility metadata (e.g. floorLevel, orientation3d, accessible, assetUrl). */
  readonly meta: Record<string, unknown>;
}

export interface VenueLayout {
  readonly id: string;
  readonly eventId: string;
  readonly name: string;
  readonly templateId: VenueTemplateId;
  readonly aspectRatio: number;
  readonly version: number;
  /** Optional 2D/3D scene-level metadata (e.g. cameraAngle, floors, modelRef). */
  readonly layoutMeta: Record<string, unknown>;
  readonly items: readonly VenueLayoutItem[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SavedVenueTemplateItem {
  readonly clientKey?: string | null;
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
  readonly perk?: string | null;
  readonly meta?: Record<string, unknown>;
}

export interface SavedVenueTemplate {
  readonly id: string;
  readonly ownerId: string;
  readonly organisationId: string | null;
  readonly name: string;
  readonly templateId: VenueTemplateId;
  readonly aspectRatio: number;
  readonly items: readonly SavedVenueTemplateItem[];
  readonly layoutMeta: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface VenueLayoutSummary {
  readonly totalBookable: number;
  readonly availableTables: number;
  readonly totalSeats: number;
  readonly availableSeats: number;
  readonly lowestPriceMinor: bigint | null;
}

const BOOKABLE_KINDS: ReadonlySet<string> = new Set([
  "round_table",
  "vip_booth",
  "standing_zone",
]);

export function isBookableKind(kind: VenueItemKind): boolean {
  return BOOKABLE_KINDS.has(kind);
}

export function availableSeatsForItem(
  item: Pick<VenueLayoutItem, "bookable" | "bookMode" | "seats" | "soldSeats">,
  activeHeldSeats = 0,
): number {
  if (!item.bookable || item.seats <= 0) return 0;
  const held = Math.max(0, activeHeldSeats);
  if (item.bookMode === "TABLE") {
    return item.soldSeats > 0 || held > 0 ? 0 : item.seats;
  }
  return Math.max(0, item.seats - item.soldSeats - held);
}

export function isVenueItemSoldOut(
  item: Pick<VenueLayoutItem, "bookable" | "bookMode" | "seats" | "soldSeats">,
  activeHeldSeats = 0,
): boolean {
  if (!item.bookable) return false;
  return availableSeatsForItem(item, activeHeldSeats) <= 0;
}

/**
 * How many seats on a VenueLayoutItem are consumed by a reservation/order.
 * Whole-table mode consumes the entire table capacity at once so no second
 * buyer can partially book the same table.
 */
export function seatsConsumedForBooking(
  item: Pick<VenueLayoutItem, "bookMode" | "seats">,
  requestedQuantity: number,
): number {
  if (item.bookMode === "TABLE") {
    return item.seats;
  }
  return requestedQuantity;
}

export function summarizeVenueLayout(
  items: readonly Pick<
    VenueLayoutItem,
    "id" | "bookable" | "bookMode" | "seats" | "soldSeats" | "priceMinor"
  >[],
  activeHoldsByItemId: ReadonlyMap<string, number> = new Map(),
): VenueLayoutSummary {
  let totalBookable = 0;
  let availableTables = 0;
  let totalSeats = 0;
  let availableSeats = 0;
  let lowestPriceMinor: bigint | null = null;

  for (const item of items) {
    if (!item.bookable) continue;
    totalBookable += 1;
    totalSeats += item.seats;

    const held = activeHoldsByItemId.get(item.id) ?? 0;
    const avail = availableSeatsForItem(item, held);
    availableSeats += avail;
    if (avail > 0) {
      availableTables += 1;
    }

    if (
      item.priceMinor > 0n &&
      (lowestPriceMinor === null || item.priceMinor < lowestPriceMinor)
    ) {
      lowestPriceMinor = item.priceMinor;
    }
  }

  return {
    totalBookable,
    availableTables,
    totalSeats,
    availableSeats,
    lowestPriceMinor,
  };
}

export function validateVenueItemInvariants(item: {
  kind: VenueItemKind;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  elevation: number;
  bookable: boolean;
  seats: number;
  priceMinor: bigint;
}): string[] {
  const errors: string[] = [];
  if (!item.label.trim()) {
    errors.push("Item label is required");
  }
  if (item.x < 0 || item.x > 100 || item.y < 0 || item.y > 100) {
    errors.push("Item coordinates (x, y) must be within 0..100");
  }
  if (item.width <= 0 || item.width > 100 || item.height <= 0 || item.height > 100) {
    errors.push("Item dimensions (width, height) must be within (0, 100]");
  }
  if (item.elevation !== 0 && item.elevation !== 1 && item.elevation !== 2) {
    errors.push("Elevation must be 0 (floor), 1 (raised VIP), or 2 (main stage)");
  }
  if (item.bookable && item.seats < 1) {
    errors.push("Bookable tables/zones must have at least 1 seat");
  }
  if (item.priceMinor < 0n) {
    errors.push("Item price must be zero or positive");
  }
  return errors;
}
