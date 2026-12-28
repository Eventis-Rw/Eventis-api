import { describe, expect, it } from "bun:test";

import type { Env } from "../../../config/env.js";
import type { PaymentModeConfig } from "../domain/payment-mode.js";
import type { PaymentModeRepository } from "../infrastructure/payment-mode.repository.js";

import { PaymentModeService } from "./payment-mode.service.js";

const now = new Date("2026-12-09T10:00:00.000Z");

function row(overrides: Partial<PaymentModeConfig> = {}): PaymentModeConfig {
  return {
    platform: "FINDLOVE",
    mode: "MANUAL",
    updatedAt: now,
    updatedById: null,
    ...overrides,
  };
}

function setup(
  options: {
    killSwitch?: boolean;
    credentialsPresent?: boolean;
  } = {},
) {
  const calls = {
    get: 0,
    setMode: [] as Array<{ platform: string; mode: string; adminId: string }>,
  };
  const repo = {
    get: () => {
      calls.get += 1;
      return Promise.resolve(row());
    },
    getAll: () => Promise.resolve([row(), row({ platform: "ORGANISER" })]),
    setMode: (platform: string, mode: string, adminId: string) => {
      calls.setMode.push({ platform, mode, adminId });
      return Promise.resolve(row({ platform: platform as "FINDLOVE", mode: mode as "MANUAL", updatedById: adminId }));
    },
  } as unknown as PaymentModeRepository;
  const credentialsPresent = options.credentialsPresent ?? true;
  const env = {
    SUBSCRIPTION_PAYPACK_ENABLED: options.killSwitch ?? true,
    PAYPACK_SUBSCRIPTIONS_CLIENT_ID: credentialsPresent ? "client-id" : "",
    PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET: credentialsPresent ? "secret" : "",
    PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET: credentialsPresent ? "webhook-secret" : "",
  } as unknown as Env;
  const service = new PaymentModeService(repo, env);
  return { service, calls };
}

describe("PaymentModeService", () => {
  it("reads a single platform's mode", async () => {
    const { service } = setup();
    expect(await service.getMode("FINDLOVE")).toBe("MANUAL");
  });

  it("reads all platforms", async () => {
    const { service } = setup();
    const all = await service.getAll();
    expect(all.map((r) => r.platform)).toEqual(["FINDLOVE", "ORGANISER"]);
  });

  it("reports subscriptionsPaypackConfigured as true only when the kill switch and all three credentials are present", () => {
    expect(setup().service.subscriptionsPaypackConfigured()).toBe(true);
    expect(
      setup({ killSwitch: false }).service.subscriptionsPaypackConfigured(),
    ).toBe(false);
    expect(
      setup({ credentialsPresent: false }).service.subscriptionsPaypackConfigured(),
    ).toBe(false);
  });

  it("allows switching to MANUAL regardless of credentials", async () => {
    const { service, calls } = setup({ credentialsPresent: false });
    await service.setMode("FINDLOVE", "MANUAL", "admin-1");
    expect(calls.setMode).toEqual([
      { platform: "FINDLOVE", mode: "MANUAL", adminId: "admin-1" },
    ]);
  });

  it("refuses to switch to AUTOMATIC when the kill switch is off", async () => {
    const { service, calls } = setup({ killSwitch: false });
    let caught: unknown;
    try {
      await service.setMode("FINDLOVE", "AUTOMATIC", "admin-1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(calls.setMode).toEqual([]);
  });

  it("refuses to switch to AUTOMATIC when credentials are missing", async () => {
    const { service, calls } = setup({ credentialsPresent: false });
    let caught: unknown;
    try {
      await service.setMode("ORGANISER", "AUTOMATIC", "admin-1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(calls.setMode).toEqual([]);
  });

  it("allows switching to AUTOMATIC when the kill switch is on and credentials are present", async () => {
    const { service, calls } = setup();
    await service.setMode("ORGANISER", "AUTOMATIC", "admin-1");
    expect(calls.setMode).toEqual([
      { platform: "ORGANISER", mode: "AUTOMATIC", adminId: "admin-1" },
    ]);
  });

  it("caches getMode reads and updates the cache immediately on setMode", async () => {
    const { service, calls } = setup();
    expect(await service.getMode("ORGANISER")).toBe("MANUAL");
    expect(await service.getMode("ORGANISER")).toBe("MANUAL");
    expect(calls.get).toBe(1);

    await service.setMode("ORGANISER", "AUTOMATIC", "admin-1");
    expect(await service.getMode("ORGANISER")).toBe("AUTOMATIC");
    expect(calls.get).toBe(1);
  });
});
