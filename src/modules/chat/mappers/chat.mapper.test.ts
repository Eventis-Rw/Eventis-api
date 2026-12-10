import { describe, expect, it } from "bun:test";

import type { ListEntryRecord, ListRecord } from "../domain/chat.js";

import { toListResponse, type ChatPublicProfile } from "./chat.mapper.js";

function entry(overrides: Partial<ListEntryRecord>): ListEntryRecord {
  return {
    id: "entry-1",
    listId: "list-1",
    userId: null,
    displayName: "Guest",
    amount: null,
    status: "PENDING",
    note: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...overrides,
  };
}

function list(overrides: Partial<ListRecord>): ListRecord {
  return {
    id: "list-1",
    messageId: "message-1",
    conversationId: "conversation-1",
    createdById: "user-creator",
    title: "Weekend Trip to Gisenyi",
    currency: "RWF",
    targetAmount: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    entries: [],
    ...overrides,
  };
}

describe("toListResponse", () => {
  it("orders PAID entries before PENDING, preserving chronological order within each group", () => {
    const response = toListResponse(
      list({
        entries: [
          entry({
            id: "e1",
            status: "PENDING",
            createdAt: new Date("2026-12-01T00:00:00Z"),
          }),
          entry({
            id: "e2",
            status: "PAID",
            createdAt: new Date("2026-12-01T00:01:00Z"),
          }),
          entry({
            id: "e3",
            status: "PENDING",
            createdAt: new Date("2026-12-01T00:02:00Z"),
          }),
          entry({
            id: "e4",
            status: "PAID",
            createdAt: new Date("2026-12-01T00:03:00Z"),
          }),
        ],
      }),
    );
    expect(response.entries.map((item) => item.id)).toEqual([
      "e2",
      "e4",
      "e1",
      "e3",
    ]);
  });

  it("computes totals against a target amount", () => {
    const response = toListResponse(
      list({
        targetAmount: 200_000,
        entries: [
          entry({ id: "e1", status: "PAID", amount: 30_000 }),
          entry({ id: "e2", status: "PAID", amount: 55_000 }),
          entry({ id: "e3", status: "PENDING", amount: 35_000 }),
        ],
      }),
    );
    expect(response.totalCollected).toBe(85_000);
    expect(response.totalPledged).toBe(120_000);
    expect(response.remainingBalance).toBe(115_000);
    expect(response.paidCount).toBe(2);
    expect(response.pendingCount).toBe(1);
  });

  it("falls back to pledged totals when there is no target amount", () => {
    const response = toListResponse(
      list({
        targetAmount: null,
        entries: [
          entry({ id: "e1", status: "PAID", amount: 10_000 }),
          entry({ id: "e2", status: "PENDING", amount: 40_000 }),
        ],
      }),
    );
    expect(response.totalCollected).toBe(10_000);
    expect(response.totalPledged).toBe(50_000);
    expect(response.remainingBalance).toBe(40_000);
  });

  it("never reports a negative remaining balance once the target is exceeded", () => {
    const response = toListResponse(
      list({
        targetAmount: 50_000,
        entries: [entry({ id: "e1", status: "PAID", amount: 80_000 })],
      }),
    );
    expect(response.remainingBalance).toBe(0);
  });

  it("treats entries with no amount as zero", () => {
    const response = toListResponse(
      list({
        entries: [entry({ id: "e1", status: "PENDING", amount: null })],
      }),
    );
    expect(response.totalPledged).toBe(0);
    expect(response.totalCollected).toBe(0);
  });

  it("hydrates name and avatarUrl from the profile map when userId is present", () => {
    const profiles = new Map<string, ChatPublicProfile>([
      [
        "user-1",
        {
          id: "user-1",
          displayName: "Aline",
          firstName: null,
          lastName: null,
          avatarUrl: "https://example.com/aline.png",
        },
      ],
    ]);
    const response = toListResponse(
      list({
        entries: [
          entry({
            id: "e1",
            userId: "user-1",
            displayName: "Stale cached name",
          }),
        ],
      }),
      profiles,
    );
    expect(response.entries[0]?.name).toBe("Aline");
    expect(response.entries[0]?.avatarUrl).toBe(
      "https://example.com/aline.png",
    );
  });

  it("falls back to the stored displayName when no profile is available", () => {
    const response = toListResponse(
      list({
        entries: [
          entry({ id: "e1", userId: "user-removed", displayName: "Eric" }),
        ],
      }),
    );
    expect(response.entries[0]?.name).toBe("Eric");
    expect(response.entries[0]?.avatarUrl).toBeNull();
  });
});
