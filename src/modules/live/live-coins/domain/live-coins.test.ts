import { describe, expect, it } from "bun:test";

import { giftHasVisual, hasDuplicateIds } from "./live-coins.js";

describe("giftHasVisual", () => {
  it("accepts an emoji with no icon", () => {
    expect(giftHasVisual({ emoji: "🎉", iconUrl: null })).toBe(true);
  });
  it("accepts an icon with no emoji", () => {
    expect(giftHasVisual({ emoji: null, iconUrl: "https://example.com/a.png" })).toBe(true);
  });
  it("rejects neither", () => {
    expect(giftHasVisual({ emoji: null, iconUrl: null })).toBe(false);
    expect(giftHasVisual({ emoji: "  ", iconUrl: "" })).toBe(false);
  });
});

describe("hasDuplicateIds", () => {
  it("detects duplicates", () => {
    expect(
      hasDuplicateIds([
        { id: "a", sortOrder: 0 },
        { id: "a", sortOrder: 1 },
      ]),
    ).toBe(true);
  });
  it("passes unique ids", () => {
    expect(
      hasDuplicateIds([
        { id: "a", sortOrder: 0 },
        { id: "b", sortOrder: 1 },
      ]),
    ).toBe(false);
  });
});
