import { afterEach, describe, expect, it } from "bun:test";

import { FixedClock } from "../../common/clock.js";
import type { Env } from "../../config/env.js";

import { StorageService } from "./storage.service.js";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeService(withCloudinary: boolean): StorageService {
  const env = {
    STORAGE_ENDPOINT: "http://localhost:9000",
    STORAGE_BUCKET: "eventis",
    STORAGE_ACCESS_KEY_ID: "minio",
    STORAGE_SECRET_ACCESS_KEY: "miniosecret",
    ...(withCloudinary
      ? {
          CLOUDINARY_CLOUD_NAME: "demo-cloud",
          CLOUDINARY_API_KEY: "demo-key",
          CLOUDINARY_API_SECRET: "demo-secret",
        }
      : {}),
  } as Partial<Env> as Env;
  return new StorageService(env, new FixedClock(new Date("2026-12-21T10:00:00.000Z")));
}

describe("StorageService private receipt uploads", () => {
  it("uploads PAYMENT_RECEIPT images to Cloudinary when configured and retrieves them via getPrivateObject", async () => {
    const calls: string[] = [];
    const fakeUrl =
      "https://res.cloudinary.com/demo-cloud/image/upload/v1/private/payment_receipt/u1/receipt.png";

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(url);
      if (url.startsWith("https://api.cloudinary.com/")) {
        return new Response(JSON.stringify({ secure_url: fakeUrl }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === fakeUrl) {
        return new Response(VALID_PNG, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const storage = makeService(true);
    const key = await storage.uploadPrivateDocument("u1", "PAYMENT_RECEIPT", {
      filename: "payment_receipt.png",
      mimetype: "image/png",
      data: VALID_PNG,
    });

    expect(key).toBe(fakeUrl);
    expect(calls[0]).toContain("https://api.cloudinary.com/v1_1/demo-cloud/image/upload");

    const downloaded = await storage.getPrivateObject(key);
    expect(downloaded).not.toBeNull();
    expect(downloaded?.contentType).toBe("image/png");
    expect(downloaded?.data.equals(VALID_PNG)).toBe(true);
  });

  it("uploads PDF receipts to Cloudinary raw endpoint when configured", async () => {
    let calledUrl = "";
    const fakePdfUrl =
      "https://res.cloudinary.com/demo-cloud/raw/upload/v1/private/payment_receipt/u1/doc.pdf";

    globalThis.fetch = (async (input: string | URL | Request) => {
      calledUrl = typeof input === "string" ? input : input.toString();
      return new Response(JSON.stringify({ secure_url: fakePdfUrl }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const storage = makeService(true);
    const key = await storage.uploadPrivateDocument("u1", "PAYMENT_RECEIPT", {
      filename: "receipt.pdf",
      mimetype: "application/pdf",
      data: Buffer.from("%PDF-1.4\n"),
    });

    expect(key).toBe(fakePdfUrl);
    expect(calledUrl).toContain("https://api.cloudinary.com/v1_1/demo-cloud/raw/upload");
  });
});
