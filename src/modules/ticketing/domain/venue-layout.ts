/**
 * DOMAIN LAYER — 2D / 3D Venue Designer, Seating Planner & Availability Rules.
 *
 * Pure rules and value objects shared across Web Pro 2D/3D Studio, Mobile,
 * Customer Booking Maps, Real-Time Socket.IO updates, and Check-In.
 * Normalized 0..100 room coordinate system scales cleanly across every device.
 * Zero framework, database, or I/O imports.
 */

export const VENUE_TEMPLATE_IDS = [
  "club_vip",
  "concert_stage",
  "gala_banquet",
  "conference",
  "restaurant",
  "lounge",
  "hotel_ballroom",
  "wedding_hall",
  "festival",
  "arena",
  "stadium",
  "blank",
] as const;
export type VenueTemplateId = (typeof VENUE_TEMPLATE_IDS)[number];

export const VENUE_TEMPLATE_CATEGORIES = [
  "general",
  "restaurant",
  "lounge",
  "hotel",
  "wedding",
  "conference",
  "concert",
  "festival",
  "arena",
  "stadium",
] as const;
export type VenueTemplateCategory = (typeof VENUE_TEMPLATE_CATEGORIES)[number];

export const VENUE_ITEM_KINDS = [
  // Tables & seating
  "round_table",
  "square_table",
  "rect_table",
  "chair",
  "seat_row",
  "vip_booth",
  "vvip_section",
  "conference_table",
  "standing_zone",
  // Performance & event spaces
  "stage",
  "platform",
  "dance_floor",
  "dj_booth",
  // Venue operations & facilities
  "entrance",
  "emergency_exit",
  "toilet",
  "bar",
  "kitchen",
  "registration",
  // Production & expo
  "sound_booth",
  "lighting_rig",
  "camera_position",
  "exhibition_booth",
  // Structure & decor
  "wall",
  "decoration",
  "custom_object",
] as const;
export type VenueItemKind = (typeof VENUE_ITEM_KINDS)[number];

export const VENUE_ITEM_SHAPES = [
  "round",
  "square",
  "rectangle",
  "polygon",
  "custom",
] as const;
export type VenueItemShape = (typeof VENUE_ITEM_SHAPES)[number];

/**
 * - `TABLE`: whole table sold as one unit (up to `seats` named guests).
 * - `SEAT`: individual seats/chairs booked one-by-one (with optional seat numbers).
 * - `VARIABLE`: variable-occupancy booking where buyer selects `minSeats..seats`
 *   guests and reserves the table/booth at per-seat or whole-table pricing.
 */
export type VenueBookMode = "TABLE" | "SEAT" | "VARIABLE";
export type VenueElevation = 0 | 1 | 2 | 3;
export type VenueSeatStatus = "AVAILABLE" | "BLOCKED" | "SOLD";

/**
 * Unified 8-state real-time availability status used by customer maps,
 * organizer dashboards, legends, and Socket.IO broadcasts.
 */
export type VenueAvailabilityStatus =
  | "available"
  | "selected"
  | "temporarily_reserved"
  | "payment_pending"
  | "sold"
  | "cancelled"
  | "refunded"
  | "blocked";

export const MAX_VENUE_LAYOUT_ITEMS = 2500;
export const MAX_VENUE_TOTAL_SEATS = 25000;

export interface VenueSeat {
  readonly id: string;
  readonly eventId: string;
  readonly layoutId: string;
  readonly venueItemId: string;
  readonly seatCode: string;
  readonly seatNumber: number;
  readonly label: string;
  readonly rowLabel: string | null;
  readonly sectionName: string | null;
  readonly x: number;
  readonly y: number;
  readonly tierId: string | null;
  readonly priceMinor: bigint | null;
  readonly status: VenueSeatStatus;
}

export interface VenueLayoutItem {
  readonly id: string;
  readonly layoutId: string;
  readonly clientKey: string | null;
  readonly objectCode: string | null;
  readonly sectionName: string | null;
  readonly kind: VenueItemKind;
  readonly shape: VenueItemShape;
  readonly label: string;
  /** Center X in normalized 0..100 room coordinates. */
  readonly x: number;
  /** Center Y in normalized 0..100 room coordinates. */
  readonly y: number;
  /** Width in normalized 0..100 room units. */
  readonly width: number;
  /** Height in normalized 0..100 room units. */
  readonly height: number;
  /** Rotation in degrees (-360..360). */
  readonly rotation: number;
  /** Visual elevation tier in 3D view (0 floor, 1 raised VIP, 2 main stage). */
  readonly elevation: VenueElevation;
  readonly bookable: boolean;
  readonly bookMode: VenueBookMode;
  readonly seats: number;
  readonly minSeats: number;
  readonly soldSeats: number;
  /** Price in minor units (RWF = zero decimals). Whole-table price when bookMode=TABLE, else per-seat. */
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly tierId: string | null;
  readonly perk: string | null;
  readonly description: string | null;
  readonly isBlocked: boolean;
  readonly isLocked: boolean;
  readonly layerIndex: number;
  readonly groupId: string | null;
  /** Optional 2D/3D metadata (e.g. floorLevel, color, chairStyle, seatLayout, customIcon). */
  readonly meta: Record<string, unknown>;
  /** Optional individual numbered seats belonging to this table/row/section. */
  readonly seatNodes?: readonly VenueSeat[];
}

export interface VenueLayout {
  readonly id: string;
  readonly eventId: string;
  readonly name: string;
  readonly templateId: VenueTemplateId;
  readonly aspectRatio: number;
  readonly version: number;
  /** Scene-level 2D/3D settings (gridSize, roomWidthMeters, roomHeightMeters, walls, lighting, camera). */
  readonly layoutMeta: Record<string, unknown>;
  readonly items: readonly VenueLayoutItem[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SavedVenueTemplateItem {
  readonly clientKey?: string | null;
  readonly objectCode?: string | null;
  readonly sectionName?: string | null;
  readonly kind: VenueItemKind;
  readonly shape?: VenueItemShape;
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
  readonly minSeats?: number;
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly perk?: string | null;
  readonly description?: string | null;
  readonly isLocked?: boolean;
  readonly layerIndex?: number;
  readonly groupId?: string | null;
  readonly meta?: Record<string, unknown>;
}

export interface SavedVenueTemplate {
  readonly id: string;
  readonly ownerId: string;
  readonly organisationId: string | null;
  readonly name: string;
  readonly category: VenueTemplateCategory;
  readonly description: string | null;
  readonly templateId: VenueTemplateId;
  readonly aspectRatio: number;
  readonly totalCapacity: number;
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
  readonly soldSeats: number;
  readonly heldSeats: number;
  readonly blockedSeats: number;
  readonly lowestPriceMinor: bigint | null;
}

const BOOKABLE_KINDS: ReadonlySet<string> = new Set([
  "round_table",
  "square_table",
  "rect_table",
  "chair",
  "seat_row",
  "vip_booth",
  "vvip_section",
  "conference_table",
  "standing_zone",
  "exhibition_booth",
]);

export function isBookableKind(kind: VenueItemKind): boolean {
  return BOOKABLE_KINDS.has(kind);
}

/**
 * Whether an item should auto-materialize individual numbered `VenueSeat` rows
 * when saved (tables, chairs, rows, booths — NOT huge 5,000-person standing GA zones).
 */
export function shouldMaterializeSeats(item: {
  bookable: boolean;
  kind: VenueItemKind;
  seats: number;
  bookMode: VenueBookMode;
}): boolean {
  if (!item.bookable || item.seats <= 0) return false;
  if (item.kind === "standing_zone") return false;
  return item.seats <= 200;
}

export function availableSeatsForItem(
  item: Pick<VenueLayoutItem, "bookable" | "bookMode" | "seats" | "soldSeats"> & {
    isBlocked?: boolean;
  },
  activeHeldSeats = 0,
): number {
  if (!item.bookable || item.seats <= 0 || item.isBlocked) return 0;
  const held = Math.max(0, activeHeldSeats);
  if (item.bookMode === "TABLE" || item.bookMode === "VARIABLE") {
    return item.soldSeats > 0 || held > 0 ? 0 : item.seats;
  }
  return Math.max(0, item.seats - item.soldSeats - held);
}

export function isVenueItemSoldOut(
  item: Pick<VenueLayoutItem, "bookable" | "bookMode" | "seats" | "soldSeats"> & {
    isBlocked?: boolean;
  },
  activeHeldSeats = 0,
): boolean {
  if (!item.bookable) return false;
  return availableSeatsForItem(item, activeHeldSeats) <= 0;
}

/**
 * How many seats on a VenueLayoutItem are consumed by a reservation/order.
 * - `TABLE` & `VARIABLE`: lock the whole table/booth so a second group cannot share it.
 * - `SEAT`: consumes the exact number of booked seats.
 */
export function seatsConsumedForBooking(
  item: Pick<VenueLayoutItem, "bookMode" | "seats">,
  requestedQuantity: number,
): number {
  if (item.bookMode === "TABLE" || item.bookMode === "VARIABLE") {
    return item.seats;
  }
  return requestedQuantity;
}

/**
 * Resolves the authoritative unit price for a venue item or seat, honoring
 * promotional / Early Bird ticket tiers within their active sales window
 * without requiring a separate physical venue layout.
 */
export function resolveEffectiveUnitPriceMinor(input: {
  itemPriceMinor: bigint;
  seatPriceMinor?: bigint | null;
  linkedTier?: {
    priceMinor: bigint;
    isActive: boolean;
    salesStartAt: Date | null;
    salesEndAt: Date | null;
  } | null;
  now: Date;
}): bigint {
  if (input.linkedTier && input.linkedTier.isActive) {
    const started =
      !input.linkedTier.salesStartAt ||
      input.linkedTier.salesStartAt.getTime() <= input.now.getTime();
    const notEnded =
      !input.linkedTier.salesEndAt ||
      input.linkedTier.salesEndAt.getTime() > input.now.getTime();
    if (started && notEnded) {
      return input.linkedTier.priceMinor;
    }
  }
  if (input.seatPriceMinor !== null && input.seatPriceMinor !== undefined) {
    return input.seatPriceMinor;
  }
  return input.itemPriceMinor;
}

/**
 * Resolves the 8-state visual availability status for a venue item.
 */
export function resolveItemAvailabilityStatus(input: {
  item: Pick<VenueLayoutItem, "bookable" | "bookMode" | "seats" | "soldSeats"> & {
    isBlocked?: boolean;
  };
  heldSeats: number;
  pendingPaymentSeats: number;
}): VenueAvailabilityStatus {
  if (!input.item.bookable) return "available";
  if (input.item.isBlocked) return "blocked";
  const avail = availableSeatsForItem(input.item, input.heldSeats);
  if (avail > 0) return "available";
  if (input.pendingPaymentSeats > 0) return "payment_pending";
  if (input.heldSeats > 0 && input.item.soldSeats === 0) {
    return "temporarily_reserved";
  }
  return "sold";
}

/**
 * Resolves the 8-state visual availability status for an individual seat.
 */
export function resolveSeatAvailabilityStatus(input: {
  seatStatus: VenueSeatStatus;
  itemBlocked?: boolean;
  isHeld: boolean;
  isPaymentPending: boolean;
}): VenueAvailabilityStatus {
  if (input.itemBlocked || input.seatStatus === "BLOCKED") return "blocked";
  if (input.seatStatus === "SOLD") return "sold";
  if (input.isPaymentPending) return "payment_pending";
  if (input.isHeld) return "temporarily_reserved";
  return "available";
}

export interface GeneratedSeatSpec {
  readonly seatCode: string;
  readonly seatNumber: number;
  readonly label: string;
  readonly rowLabel: string | null;
  readonly sectionName: string | null;
  readonly x: number;
  readonly y: number;
}

/**
 * Auto-arranges numbered seats around round/square/rectangular tables or along
 * a conference/theater row in normalized 0..100 room coordinates.
 */
export function generateDefaultSeatsForItem(item: {
  kind: VenueItemKind;
  shape?: VenueItemShape;
  label: string;
  objectCode?: string | null;
  sectionName?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  seats: number;
}): GeneratedSeatSpec[] {
  const count = Math.max(0, Math.min(200, Math.trunc(item.seats)));
  if (count === 0) return [];

  const rawPrefix = (item.objectCode || item.label)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18) || "ITEM";

  const rotRad = ((item.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);
  const rotateOffset = (dx: number, dy: number) => ({
    x: Number(Math.max(0, Math.min(100, item.x + dx * cos - dy * sin)).toFixed(2)),
    y: Number(Math.max(0, Math.min(100, item.y + dx * sin + dy * cos)).toFixed(2)),
  });

  const out: GeneratedSeatSpec[] = [];

  if (item.kind === "chair") {
    out.push({
      seatCode: `${rawPrefix}-S1`,
      seatNumber: 1,
      label: item.label,
      rowLabel: null,
      sectionName: item.sectionName ?? null,
      x: Number(item.x.toFixed(2)),
      y: Number(item.y.toFixed(2)),
    });
    return out;
  }

  if (item.kind === "seat_row") {
    const startX = -item.width / 2;
    const step = count > 1 ? item.width / (count - 1) : 0;
    for (let i = 0; i < count; i += 1) {
      const dx = count === 1 ? 0 : startX + i * step;
      const pt = rotateOffset(dx, 0);
      out.push({
        seatCode: `${rawPrefix}-S${i + 1}`,
        seatNumber: i + 1,
        label: `${item.label} · Seat ${i + 1}`,
        rowLabel: item.label,
        sectionName: item.sectionName ?? null,
        x: pt.x,
        y: pt.y,
      });
    }
    return out;
  }

  const shape = item.shape ?? (item.kind === "round_table" ? "round" : "rectangle");
  if (shape === "round" || item.kind === "round_table") {
    const rx = item.width / 2 + 1.4;
    const ry = item.height / 2 + 1.4;
    for (let i = 0; i < count; i += 1) {
      const angle = (2 * Math.PI * i) / count - Math.PI / 2;
      const pt = rotateOffset(Math.cos(angle) * rx, Math.sin(angle) * ry);
      out.push({
        seatCode: `${rawPrefix}-S${i + 1}`,
        seatNumber: i + 1,
        label: `Seat ${i + 1}`,
        rowLabel: null,
        sectionName: item.sectionName ?? null,
        x: pt.x,
        y: pt.y,
      });
    }
    return out;
  }

  // Square / rectangular tables, VIP booths, conference tables: distribute along top & bottom edges.
  const topCount = Math.ceil(count / 2);
  const bottomCount = count - topCount;
  const dy = item.height / 2 + 1.4;
  for (let i = 0; i < topCount; i += 1) {
    const dx =
      topCount === 1
        ? 0
        : -item.width / 2 + ((i + 0.5) * item.width) / topCount;
    const pt = rotateOffset(dx, -dy);
    out.push({
      seatCode: `${rawPrefix}-S${i + 1}`,
      seatNumber: i + 1,
      label: `Seat ${i + 1}`,
      rowLabel: null,
      sectionName: item.sectionName ?? null,
      x: pt.x,
      y: pt.y,
    });
  }
  for (let i = 0; i < bottomCount; i += 1) {
    const idx = topCount + i;
    const dx =
      bottomCount === 1
        ? 0
        : -item.width / 2 + ((i + 0.5) * item.width) / bottomCount;
    const pt = rotateOffset(dx, dy);
    out.push({
      seatCode: `${rawPrefix}-S${idx + 1}`,
      seatNumber: idx + 1,
      label: `Seat ${idx + 1}`,
      rowLabel: null,
      sectionName: item.sectionName ?? null,
      x: pt.x,
      y: pt.y,
    });
  }
  return out;
}

export function summarizeVenueLayout(
  items: readonly (Pick<
    VenueLayoutItem,
    "id" | "bookable" | "bookMode" | "seats" | "soldSeats" | "priceMinor"
  > & { isBlocked?: boolean })[],
  activeHoldsByItemId: ReadonlyMap<string, number> = new Map(),
): VenueLayoutSummary {
  let totalBookable = 0;
  let availableTables = 0;
  let totalSeats = 0;
  let availableSeats = 0;
  let soldSeats = 0;
  let heldSeats = 0;
  let blockedSeats = 0;
  let lowestPriceMinor: bigint | null = null;

  for (const item of items) {
    if (!item.bookable) continue;
    totalBookable += 1;
    totalSeats += item.seats;

    if (item.isBlocked) {
      blockedSeats += item.seats;
      continue;
    }

    const held = activeHoldsByItemId.get(item.id) ?? 0;
    const avail = availableSeatsForItem(item, held);
    soldSeats += Math.min(item.seats, item.soldSeats);
    heldSeats += Math.min(Math.max(0, item.seats - item.soldSeats), held);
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
    soldSeats,
    heldSeats,
    blockedSeats,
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
  bookMode?: VenueBookMode | undefined;
  seats: number;
  minSeats?: number | undefined;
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
  if (
    item.elevation !== 0 &&
    item.elevation !== 1 &&
    item.elevation !== 2 &&
    item.elevation !== 3
  ) {
    errors.push("Elevation must be 0 (floor), 1 (raised VIP), 2 (stage), or 3 (balcony/upper)");
  }
  if (item.bookable && item.seats < 1) {
    errors.push("Bookable tables/zones must have at least 1 seat");
  }
  if (
    item.bookable &&
    item.minSeats !== undefined &&
    (item.minSeats < 1 || item.minSeats > Math.max(1, item.seats))
  ) {
    errors.push("minSeats must be between 1 and seats capacity");
  }
  if (item.priceMinor < 0n) {
    errors.push("Item price must be zero or positive");
  }
  return errors;
}
