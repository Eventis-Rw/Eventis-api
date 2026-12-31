import { describe, expect, it } from "bun:test";

import {
  ASSISTANT_PLATFORMS,
  buildSystemPrompt,
  redactSensitive,
  toActions,
} from "./assistant.js";
import { KNOWLEDGE, otherPlatformName } from "./knowledge/index.js";

describe("redactSensitive", () => {
  it.each([
    ["mail me at jane.doe@example.com", "mail me at [email]"],
    ["call +250 700 000 000 please", "call [number] please"],
    ["my number is 0700000000", "my number is [number]"],
    ["card 4242 4242 4242 4242", "card [number]"],
    ["the code: 482913", "the code: [removed]"],
    ["my PIN is 1234", "my PIN is [removed]"],
    ["I got 482913 by SMS", "I got [number] by SMS"],
  ])("removes private details from %p", (input, expected) => {
    expect(redactSensitive(input)).toBe(expected);
  });

  it.each([
    "I paid 150000 RWF",
    "I paid RWF 150000",
    "The event is on 2026-12-30 at 18:00",
    "Ticket for 2 people, 10 minutes ago",
    "How do I reset my passcode?",
    "email info@eventis.today",
  ])("keeps %p readable", (input) => {
    expect(redactSensitive(input)).toBe(input);
  });
});

describe("toActions", () => {
  it("ignores unknown keys and repeated links, and caps them at two", () => {
    const actions = toActions(
      KNOWLEDGE.EVENTIS,
      ["refunds", "refunds", "constructor", "evil", "help", "terms"],
      "ANSWERED",
    );
    expect(actions.map((action) => action.label)).toEqual([
      "Cancellation & Refund Policy",
      "Help Center",
    ]);
  });

  it.each(["UNANSWERED", "NEEDS_SUPPORT", "UNAVAILABLE"] as const)(
    "offers support when the outcome is %s",
    (outcome) => {
      expect(toActions(KNOWLEDGE.FINDLOVE, [], outcome)).toEqual([
        { type: "contact_support", label: "Contact support" },
      ]);
    },
  );
});

describe("knowledge", () => {
  it("never puts one platform's facts in the other's prompt", () => {
    const eventis = buildSystemPrompt(KNOWLEDGE.EVENTIS, "FindLove");
    const findLove = buildSystemPrompt(KNOWLEDGE.FINDLOVE, "Eventis");
    expect(eventis).not.toContain("Private VIP");
    expect(eventis).not.toContain("connection request");
    expect(findLove).not.toContain("seat map");
    expect(findLove).not.toContain("door staff");
  });

  it.each(ASSISTANT_PLATFORMS)("only links %s to Eventis pages", (platform) => {
    for (const link of Object.values(KNOWLEDGE[platform].links)) {
      expect(link.url).toStartWith("https://eventis.today/");
    }
    expect(otherPlatformName(platform)).not.toBe(KNOWLEDGE[platform].name);
  });
});
