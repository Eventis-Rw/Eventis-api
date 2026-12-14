import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies Paypack's `X-Paypack-Signature` header: HMAC-SHA256 over the raw request
 * body, base64-encoded (NOT hex — this differs from the existing generic aggregator
 * provider's sha256=<hex> scheme, see docs/guides/paypack-integration.md §5.6).
 *
 * Paypack's own sample code in its docs is unsafe (it accepts non-HEAD requests
 * unconditionally due to a logic bug) and must not be copied — this is written from the
 * description (HMAC-SHA256, raw body, base64, constant-time compare), not their sample.
 */
export function verifyPaypackWebhookSignature(input: {
  rawBody: Buffer;
  signature: string | undefined;
  secret: string;
}): boolean {
  if (!input.signature || !input.secret) return false;

  const expected = createHmac("sha256", input.secret)
    .update(input.rawBody)
    .digest("base64");

  const expectedBuf = Buffer.from(expected, "utf8");
  const receivedBuf = Buffer.from(input.signature.trim(), "utf8");
  if (expectedBuf.length !== receivedBuf.length) return false;
  return timingSafeEqual(expectedBuf, receivedBuf);
}
