/**
 * A tiny sliding-window rate limit, evaluated purely (no I/O, no clock reads).
 * Duplicated rather than imported from host-access's equivalent: module boundaries
 * forbid reaching into another module's internals for a shared algorithm this small.
 */
export function evaluateRateLimit(
  timestamps: number[],
  nowMs: number,
  max: number,
  windowMs: number,
): { limited: boolean; retryAfterSeconds: number; next: number[] } {
  const windowStart = nowMs - windowMs;
  const next = timestamps.filter((stamp) => stamp > windowStart);
  if (next.length >= max) {
    const oldest = next[0] ?? nowMs;
    return {
      limited: true,
      retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000)),
      next,
    };
  }
  next.push(nowMs);
  return { limited: false, retryAfterSeconds: 0, next };
}
