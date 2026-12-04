export interface CoinPackageInput {
  readonly name: string;
  readonly coins: number;
  readonly priceMinor: bigint;
  readonly currency: "RWF";
  readonly badge: string | null;
}

export interface GiftInput {
  readonly name: string;
  readonly emoji: string | null;
  readonly iconUrl: string | null;
  readonly coinCost: number;
  readonly animationKey: string | null;
}

/** A gift must be visually identifiable one way or another. */
export function giftHasVisual(input: Pick<GiftInput, "emoji" | "iconUrl">): boolean {
  return Boolean(input.emoji?.trim() || input.iconUrl?.trim());
}

export interface ReorderItem {
  readonly id: string;
  readonly sortOrder: number;
}

/** Every id in the reorder payload must be unique — silently applying duplicates would be ambiguous. */
export function hasDuplicateIds(items: ReorderItem[]): boolean {
  return new Set(items.map((i) => i.id)).size !== items.length;
}
