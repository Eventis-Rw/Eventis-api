import { Injectable } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error.js";
import { evaluateRateLimit } from "../domain/rate-limit.js";

const MAX_REQUESTS = 3;
const WINDOW_MS = 24 * 3_600_000;

/**
 * Guards POST /live/host-requests: at most 3 submissions per user per rolling
 * 24h, independent of the cooldown-after-rejection business rule (which governs
 * whether a submission is even allowed at all, not how fast they can retry).
 */
@Injectable()
export class HostAccessRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  consume(userId: string, now: Date): void {
    const current = this.buckets.get(userId) ?? [];
    const result = evaluateRateLimit(current, now.getTime(), MAX_REQUESTS, WINDOW_MS);
    this.buckets.set(userId, result.next);
    if (result.limited) {
      throw AppError.rateLimited(result.retryAfterSeconds);
    }
  }
}
