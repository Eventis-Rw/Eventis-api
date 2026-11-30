import { describe, expect, it } from "bun:test";

import {
  buildAccountDeletionCodeEmail,
  buildAccountDeletionScheduledEmail,
} from "./deletion-email.js";

describe("buildAccountDeletionCodeEmail", () => {
  it("rejects a code that isn't exactly six digits", () => {
    expect(() => buildAccountDeletionCodeEmail("123")).toThrow();
  });

  it("renders the code with expiry and an irreversibility warning", () => {
    const { subject, htmlContent, textContent } = buildAccountDeletionCodeEmail("654321");
    expect(subject).toContain("deletion code");
    expect(htmlContent).toContain("654321");
    expect(htmlContent).toContain("10 minutes");
    expect(htmlContent).toContain("permanent");
    expect(textContent).toContain("654321");
  });
});

describe("buildAccountDeletionScheduledEmail", () => {
  it("includes the purge date and the reactivation link", () => {
    const purgeAt = new Date("2026-12-30T10:00:00.000Z");
    const { subject, htmlContent, textContent } = buildAccountDeletionScheduledEmail(
      purgeAt,
      "https://admin.example.com/reactivate?token=abc.def.ghi",
    );
    expect(subject).toContain("December 30, 2026");
    expect(htmlContent).toContain("https://admin.example.com/reactivate?token=abc.def.ghi");
    expect(htmlContent).toContain("December 30, 2026");
    expect(htmlContent).toContain("automatically restored");
    expect(textContent).toContain("https://admin.example.com/reactivate?token=abc.def.ghi");
  });
});
