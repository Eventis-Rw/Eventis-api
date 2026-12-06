import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { SystemClock } from "../../src/common/clock.js";
import { loadEnv } from "../../src/config/env.js";
import { TokenService } from "../../src/modules/identity/infrastructure/token.service.js";

const enabled = process.env.RUN_ADMIN_INTEGRATION === "1";
const suite = enabled ? describe : describe.skip;

suite("live host-access + coins catalog HTTP/database integration", () => {
  const db = new PrismaClient();
  const base = "http://127.0.0.1:4001/api/v1";
  let adminToken: string, customerToken: string;

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (
      url.hostname !== "127.0.0.1" ||
      url.port !== "55437" ||
      url.pathname !== "/eventis_admin_integration"
    )
      throw new Error("This suite only runs against the isolated integration database");
    const tokens = new TokenService(loadEnv(), new SystemClock());
    const admin = await db.user.upsert({
      where: { phone: "+250788000011" },
      create: {
        phone: "+250788000011",
        role: "ADMIN",
        status: "ACTIVE",
        displayName: "Live admin",
        pinHash: tokens.hashPin("12345"),
      },
      update: { role: "ADMIN", status: "ACTIVE", pinHash: tokens.hashPin("12345") },
    });
    const customer = await db.user.upsert({
      where: { phone: "+250788000012" },
      create: {
        phone: "+250788000012",
        role: "CUSTOMER",
        status: "ACTIVE",
        displayName: "Live customer",
        pinHash: tokens.hashPin("12345"),
      },
      update: { role: "CUSTOMER", status: "ACTIVE", pinHash: tokens.hashPin("12345") },
    });
    await db.liveHostRequest.deleteMany({ where: { userId: customer.id } });
    await db.liveCoinWallet.deleteMany({ where: { userId: customer.id } });

    for (const [phone, isAdmin] of [
      ["+250788000011", true],
      ["+250788000012", false],
    ] as const) {
      const response = await fetch(base + "/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, pin: "12345" }),
      });
      expect(response.ok).toBe(true);
      const session = (await response.json()) as { tokens: { accessToken: string } };
      if (isAdmin) adminToken = session.tokens.accessToken;
      else customerToken = session.tokens.accessToken;
    }
    void admin;
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  const authed = (token: string) => ({ Authorization: `Bearer ${token}` });

  describe("admin RBAC", () => {
    it("rejects a non-admin on every admin live route", async () => {
      const routes = [
        "/admin/live/host-requests",
        "/admin/live/coins/packages",
        "/admin/live/gifts",
        "/admin/live/wallets",
      ];
      for (const route of routes) {
        const res = await fetch(base + route, { headers: authed(customerToken) });
        expect(res.status).toBe(403);
      }
    });
  });

  describe("request-to-go-live flow", () => {
    it("lets an ineligible user submit, then an admin approve it", async () => {
      const submit = await fetch(base + "/live/host-requests", {
        method: "POST",
        headers: { ...authed(customerToken), "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "I run community watch parties every weekend here." }),
      });
      expect(submit.status).toBe(201);
      const { id } = (await submit.json()) as { id: string };

      const again = await fetch(base + "/live/host-requests", {
        method: "POST",
        headers: { ...authed(customerToken), "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Trying again while the first is pending." }),
      });
      expect(again.status).toBe(409);

      const review = await fetch(base + `/admin/live/host-requests/${id}`, {
        method: "PATCH",
        headers: { ...authed(adminToken), "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      });
      expect(review.status).toBe(200);
      expect(((await review.json()) as { status: string }).status).toBe("APPROVED");

      const me = await fetch(base + "/live/host-access/me", { headers: authed(customerToken) });
      const state = (await me.json()) as { eligible: boolean; via: string | null };
      expect(state.eligible).toBe(true);
      expect(state.via).toBe("admin_approved");
    });
  });

  describe("coins catalog", () => {
    it("creates a package as admin and reads it back on the public endpoint, priced in RWF", async () => {
      const created = await fetch(base + "/admin/live/coins/packages", {
        method: "POST",
        headers: { ...authed(adminToken), "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Starter pack", coins: 100, priceMinor: "500000", currency: "RWF" }),
      });
      expect(created.status).toBe(201);
      const pkg = (await created.json()) as { id: string; priceMinor: string };
      expect(pkg.priceMinor).toBe("500000");

      const list = await fetch(base + "/live/coins/packages", { headers: authed(customerToken) });
      const body = (await list.json()) as { purchaseEnabled: boolean; packages: { id: string }[] };
      expect(body.purchaseEnabled).toBe(false);
      expect(body.packages.some((p) => p.id === pkg.id)).toBe(true);
    });

    it("gives a new user a zero wallet and refuses checkout", async () => {
      const wallet = await fetch(base + "/live/coins/wallet", { headers: authed(customerToken) });
      expect((await wallet.json() as { balance: string }).balance).toBe("0");
      const checkout = await fetch(base + "/live/coins/checkout", {
        method: "POST",
        headers: authed(customerToken),
      });
      expect(checkout.status).toBe(503);
      expect(((await checkout.json()) as { code: string }).code).toBe("LIVE_PURCHASES_UNAVAILABLE");
    });
  });

});
