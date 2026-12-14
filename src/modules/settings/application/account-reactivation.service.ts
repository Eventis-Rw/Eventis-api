import { ERROR_CODES } from "@eventis/contracts";
import { Injectable } from "@nestjs/common";


import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { TokenService } from "../../identity/index.js";
import { SettingsRepository } from "../infrastructure/settings.repository.js";

import { maskEmail, maskPhone } from "./settings.service.js";

const INVALID_LINK = () =>
  new AppError(
    ERROR_CODES.NOT_FOUND,
    "This reactivation link is invalid or has already been used.",
    404,
  );

/**
 * Public, unauthenticated flow behind the "request to reopen my account" link
 * emailed at deletion time. It never reactivates anything by itself — it only
 * records the request for an admin to review and approve from the console.
 */
@Injectable()
export class AccountReactivationService {
  constructor(
    private readonly repository: SettingsRepository,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
  ) {}

  async describe(token: string) {
    const userId = await this.tokens.verifyReactivationToken(token);
    const user = await this.repository.getUser(userId);
    if (!user || user.status !== "PENDING_DELETION") throw INVALID_LINK();
    return {
      firstName: user.firstName,
      maskedEmail: user.email ? maskEmail(user.email) : null,
      maskedPhone: user.phone ? maskPhone(user.phone) : null,
      scheduledPurgeAt: user.scheduledPurgeAt?.toISOString() ?? null,
      alreadyRequested: Boolean(user.reactivationRequestedAt),
    };
  }

  async submit(token: string, message: string | undefined) {
    const userId = await this.tokens.verifyReactivationToken(token);
    const user = await this.repository.getUser(userId);
    if (!user || user.status !== "PENDING_DELETION") throw INVALID_LINK();
    await this.repository.recordReactivationRequest(
      userId,
      this.clock.now(),
      message?.trim() || undefined,
    );
    return { requested: true };
  }
}
