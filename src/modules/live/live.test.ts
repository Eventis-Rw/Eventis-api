import assert from "node:assert/strict";

import { describe, expect, it, spyOn } from "bun:test";
import { decodeJwt } from "jose";

import { FixedClock } from "../../common/clock.js";
import type { Env } from "../../config/env.js";

import type { LiveHostAccessService } from "./host-access/index.js";
import { LiveDirectoryService } from "./live-directory/live-directory.service.js";
import { LiveService } from "./live.service.js";
const now = new Date("2026-11-24T10:00:00Z");
const host = "11111111-1111-4111-8111-111111111111",
  viewer = "22222222-2222-4222-8222-222222222222";
const id = `eventis-live-${host}`;
const listing = {
  id,
  host: { id: host, name: "Real host" },
  title: "Actual room",
  mode: "video",
  startedAt: now.getTime(),
  endsAt: now.getTime() + 1800000,
  availableUntil: now.getTime() + 1800000,
  viewers: 99999,
  chatEnabled: true,
};
function service(configured = true) {
  const env = (configured
    ? {
        LIVEKIT_URL: "wss://test.livekit.cloud",
        LIVEKIT_API_KEY: "api-key",
        LIVEKIT_API_SECRET: "test-secret",
      }
    : {}) as Env;
  const clock = new FixedClock(now);
  return new LiveService(
    env,
    {
      eventisGlobalSettings: {
        findUnique: () =>
          Promise.resolve({
            coinsEnabled: false,
            giftsEnabled: false,
            liveEnabled: true,
            storiesEnabled: true,
            maintenanceMode: false,
          }),
      },
      organisation: {
        findFirst: () => Promise.resolve(null),
      },
      user: {
        findUnique: ({ where }: { where: { id: string } }) =>
          Promise.resolve({
            id: where.id,
            status: "ACTIVE",
            deletedAt: null,
            firstName: "Member",
          }),
      },
    } as never,
    clock,
    { assertEligible: () => Promise.resolve() } as unknown as LiveHostAccessService,
    new LiveDirectoryService(env, clock),
  );
}
describe("real Live directory and media authorization", () => {
  it("returns a true empty directory without seeding fixtures when not configured", async () => {
    const data = await service(false).list();
    expect(data.rooms).toEqual([]);
    expect(data.broadcastingAvailable).toBe(false);
  });
  it("uses real provider participants and omits unopened, expired and unrelated rooms", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        rooms: [
          { name: id, metadata: JSON.stringify(listing), num_participants: 3 },
          { name: id, metadata: JSON.stringify(listing), num_participants: 0 },
          { name: "foreign", metadata: "{}", num_participants: 8 },
        ],
      }),
    );
    try {
      const data = await service().list();
      expect(data.rooms).toHaveLength(1);
      expect(data.rooms[0]?.viewers).toBe(2);
    } finally {
      fetch.mockRestore();
    }
  });
  it("issues subscribe-only viewer tokens and publishes only for the canonical host", async () => {
    const fetch = spyOn(globalThis, "fetch");
    for (let i = 0; i < 4; i++) {
      fetch.mockResolvedValueOnce(
        Response.json({
          rooms: [
            { name: id, metadata: JSON.stringify(listing), num_participants: 1 },
          ],
        }),
      );
    }
    try {
      const s = service();
      const guest = decodeJwt((await s.token(id, viewer)).participantToken);
      expect(guest.sub).toBe(`viewer-${viewer}`);
      expect((guest.video as { canPublish: boolean }).canPublish).toBe(false);
      const owner = decodeJwt((await s.token(id, host)).participantToken);
      expect((owner.video as { canPublish: boolean }).canPublish).toBe(true);
      await assert.rejects(s.end(id, viewer), { status: 403 });
      await assert.rejects(s.stage(id, viewer, `viewer-${viewer}`, "accept"), {
        status: 403,
      });
    } finally {
      fetch.mockRestore();
    }
  });
  it("refuses fresh tokens to a blocked viewer", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        rooms: [
          {
            name: id,
            metadata: JSON.stringify({ ...listing, blocked: [viewer] }),
          },
        ],
      }),
    );
    try {
      await assert.rejects(service().token(id, viewer), { status: 403 });
    } finally {
      fetch.mockRestore();
    }
  });
  it("lets only the host edit a live room's topic, and syncs it into the room's metadata", async () => {
    const fetch = spyOn(globalThis, "fetch");
    fetch.mockResolvedValueOnce(
      Response.json({ rooms: [{ name: id, metadata: JSON.stringify(listing) }] }),
    );
    fetch.mockResolvedValueOnce(Response.json({}));
    try {
      const result = await service().updateTopic(id, host, "New topic");
      expect(result).toEqual({ ok: true, title: "New topic" });
      const call = fetch.mock.calls[1]?.[1] as RequestInit;
      const sentBody = JSON.parse(call.body as string) as { metadata: string };
      const sentMetadata = JSON.parse(sentBody.metadata) as { title: string };
      expect(sentMetadata.title).toBe("New topic");
    } finally {
      fetch.mockRestore();
    }
  });
  it("refuses a topic edit from anyone but the host", async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ rooms: [{ name: id, metadata: JSON.stringify(listing) }] }),
    );
    try {
      await assert.rejects(service().updateTopic(id, viewer, "Nope"), { status: 403 });
    } finally {
      fetch.mockRestore();
    }
  });
  it("issues symmetric publish/subscribe tokens for a group call room without any Live listing", async () => {
    const fetch = spyOn(globalThis, "fetch");
    try {
      const groupRoom = `ev1-v-${"a".repeat(16)}`;
      const token = decodeJwt(
        (await service().token(groupRoom, viewer)).participantToken,
      );
      expect(token.sub).toBe(`caller-${viewer}`);
      const video = token.video as {
        room: string;
        canPublish: boolean;
        canSubscribe: boolean;
      };
      expect(video.room).toBe(groupRoom);
      expect(video.canPublish).toBe(true);
      expect(video.canSubscribe).toBe(true);
      // No Live-directory lookup (no fetch to the LiveKit room API) was needed.
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("persists linked event metadata when starting a new Live room", async () => {
    const fetch = spyOn(globalThis, "fetch");
    fetch.mockResolvedValueOnce(Response.json({ rooms: [] })); // list()
    fetch.mockResolvedValueOnce(Response.json({ rooms: [] })); // existing check
    fetch.mockResolvedValueOnce(Response.json({})); // CreateRoom
    try {
      const linked = {
        id: "evt-123",
        title: "Kigali Sound Fest",
        date: "2026-12-31",
        time: "20:00",
        location: "Main Arena",
        description: "Live concert",
        isPaid: true,
        price: 10000,
        currency: "RWF",
      };
      const res = await service().start(host, {
        title: "Backstage warmup",
        mode: "video",
        chatEnabled: true,
        event: linked,
      });
      expect(res.listing.event?.id).toBe("evt-123");
      const createCall = fetch.mock.calls[2]?.[1] as RequestInit;
      const body = JSON.parse(createCall.body as string) as { metadata: string };
      const meta = JSON.parse(body.metadata) as { event?: { id: string } };
      expect(meta.event?.id).toBe("evt-123");
    } finally {
      fetch.mockRestore();
    }
  });
  it("updates mode, title, chatEnabled, and linked event when re-starting an existing room", async () => {
    const fetch = spyOn(globalThis, "fetch");
    fetch.mockResolvedValueOnce(
      Response.json({ rooms: [{ name: id, metadata: JSON.stringify(listing), num_participants: 1 }] }),
    ); // list()
    fetch.mockResolvedValueOnce(
      Response.json({ rooms: [{ name: id, metadata: JSON.stringify(listing), num_participants: 1 }] }),
    ); // existing check
    fetch.mockResolvedValueOnce(Response.json({})); // UpdateRoomMetadata
    try {
      const res = await service().start(host, {
        title: "Switched to Audio",
        mode: "voice",
        chatEnabled: false,
      });
      expect(res.listing.title).toBe("Switched to Audio");
      expect(res.listing.mode).toBe("voice");
      expect(res.listing.chatEnabled).toBe(false);
      expect(fetch.mock.calls[2]?.[0]).toContain("UpdateRoomMetadata");
    } finally {
      fetch.mockRestore();
    }
  });
});
