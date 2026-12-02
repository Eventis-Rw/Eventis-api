import { rejects } from "node:assert/strict";

import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../../common/clock.js";
import type { AnalyticsRepository } from "../infrastructure/analytics.repository.js";

import { AnalyticsService } from "./analytics.service.js";

const clock = new FixedClock(new Date("2026-12-02T09:00:00Z"));
function fixture(exists = true) {
  const checks: unknown[] = [],
    records: unknown[] = [];
  const service = new AnalyticsService(
    {
      eventExists: (...args: unknown[]) => {
        checks.push(args);
        return Promise.resolve(exists);
      },
      record: (input: unknown) => {
        records.push(input);
        return Promise.resolve();
      },
    } as unknown as AnalyticsRepository,
    clock,
  );
  return { service, checks, records };
}

describe("guest event analytics", () => {
  test("a published event view is recorded with no account", async () => {
    const { service, checks, records } = fixture();
    expect(
      await service.record("event", {
        userId: null,
        type: "VIEW",
        source: " home ",
      }),
    ).toEqual({ recorded: true });
    expect(checks).toEqual([["event", true]]);
    expect(records).toEqual([
      {
        eventId: "event",
        userId: null,
        type: "VIEW",
        source: "home",
        now: clock.now(),
      },
    ]);
  });
  test("save and share analytics require an account before any write", async () => {
    for (const type of ["SAVE", "SHARE"] as const) {
      const { service, checks, records } = fixture();
      await rejects(
        service.record("event", { userId: null, type }),
        /Create an account or log in/,
      );
      expect(checks).toEqual([]);
      expect(records).toEqual([]);
    }
  });
  test("guest analytics cannot expose or count an unpublished event", async () => {
    const { service, records } = fixture(false);
    await rejects(
      service.record("draft", { userId: null, type: "VIEW" }),
      /not found/,
    );
    expect(records).toEqual([]);
  });
  test("authenticated interaction analytics continue to work", async () => {
    const { service, checks, records } = fixture();
    await service.record("event", { userId: "member", type: "SHARE" });
    expect(checks).toEqual([["event", false]]);
    expect(records).toHaveLength(1);
  });
});
