import { rejects } from "node:assert/strict";

import { expect, test } from "bun:test";
import { jwtVerify } from "jose";

import { FixedClock } from "../../../common/clock.js";
import type { Env } from "../../../config/env.js";
import { groupCallTokenSchema } from "../domain/group-call.js";
import type { ChatRepository } from "../infrastructure/chat.repository.js";

import { ChatService } from "./chat.service.js";

const now = new Date("2026-12-06T12:00:00Z");
function fixture(
  member = true,
  configured = true,
  displayName: string | null = "Prince",
) {
  let lookups = 0;
  const repository = {
    findGroupCallUser: () =>
      Promise.resolve({ displayName, username: "prince" }),
    findConversationById: () => {
      lookups++;
      return Promise.resolve({
        participants: [{ userId: "user", status: member ? "ACTIVE" : "LEFT" }],
      });
    },
  };
  const env = configured
    ? {
        LIVEKIT_URL: "wss://test.livekit.cloud",
        LIVEKIT_API_KEY: "key",
        LIVEKIT_API_SECRET: "secret",
      }
    : {};
  const service = new ChatService(
    repository as unknown as ChatRepository,
    {} as never,
    {} as never,
    new FixedClock(now),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    env as Env,
  );
  return { service, lookups: () => lookups };
}

test("ordinary users get signed two-hour publishing grants for the requested call room", async () => {
  const { service, lookups } = fixture();
  const response = await service.groupCallToken("user", {
    roomName: "ev1-v-abc123",
  });
  expect(response.serverUrl).toBe("wss://test.livekit.cloud");
  const { payload } = await jwtVerify(
    response.participantToken,
    new TextEncoder().encode("secret"),
    { issuer: "key", subject: "user", currentDate: now },
  );
  expect(payload.name).toBe("Prince");
  expect(payload.exp! - payload.iat!).toBe(7200);
  expect(payload.video).toEqual({
    room: "ev1-v-abc123",
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  expect(lookups()).toBe(0);
});

test("conversation calls require active membership and fall back to the username", async () => {
  const input = {
    roomName: "ev1-v-abc123",
    conversationId: "11111111-1111-4111-8111-111111111111",
  };
  await rejects(fixture(false).service.groupCallToken("user", input));
  const { service, lookups } = fixture(true, true, null);
  const { participantToken } = await service.groupCallToken("user", input);
  const { payload } = await jwtVerify(
    participantToken,
    new TextEncoder().encode("secret"),
    { currentDate: now },
  );
  expect(payload.name).toBe("prince");
  expect(lookups()).toBe(1);
});

test("invalid names, broadcast rooms, and missing configuration cannot mint call tokens", async () => {
  for (const roomName of [
    "short",
    "x".repeat(97),
    "room_bad",
    "room/name",
    "eventis-live-private",
  ]) {
    expect(groupCallTokenSchema.safeParse({ roomName }).success).toBe(false);
    await rejects(fixture().service.groupCallToken("user", { roomName }));
  }
  expect(
    groupCallTokenSchema.safeParse({
      roomName: "ev1-v-valid",
      conversationId: "bad",
    }).success,
  ).toBe(false);
  await rejects(
    fixture(true, false).service.groupCallToken("user", {
      roomName: "ev1-v-valid",
    }),
  );
});
