import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  normalizeRwandaPhone,
  PhoneNormalizationError,
} from "../domain/phone.js";
import type { User } from "../domain/user.js";
import { UserRepository } from "../infrastructure/identity.repository.js";
import { TokenService } from "../infrastructure/token.service.js";
import {
  toAuthRoles,
  toAuthSession,
  toAuthTokens,
} from "../mappers/auth.mapper.js";
import type { AuthSessionResponse } from "../mappers/auth.mapper.js";

@Injectable()
export class LoginService {
  constructor(
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    phone: string;
    pin: string;
  }): Promise<AuthSessionResponse> {
    let phone: string;
    try {
      phone = normalizeRwandaPhone(input.phone);
    } catch (error) {
      if (error instanceof PhoneNormalizationError) {
        throw AppError.validation({ phone: [error.message] });
      }
      throw error;
    }

    let user = await this.users.findByPhone(phone);
    if (
      !user ||
      user.role === "ADMIN" ||
      !user.pinHash ||
      !this.tokens.pinMatches(input.pin, user.pinHash)
    ) {
      throw AppError.unauthenticated(
        "Unable to sign in with these credentials",
      );
    }
    if (user.status !== "ACTIVE") {
      const recovered =
        user.status === "PENDING_DELETION" &&
        (await this.users.reactivateIfRecoverable(user.id, this.clock.now()));
      if (!recovered) {
        throw AppError.unauthenticated(
          "Unable to sign in with these credentials",
        );
      }
      user = {
        ...user,
        status: "ACTIVE",
        deletionRequestedAt: null,
        scheduledPurgeAt: null,
      } satisfies User;
    }

    const refresh = this.tokens.issueRefreshToken();
    await this.users.createLoginSession({
      userId: user.id,
      refresh: {
        tokenHash: refresh.tokenHash,
        familyId: randomUUID(),
        expiresAt: refresh.expiresAt,
      },
    });
    const access = await this.tokens.issueAccessToken({
      sub: user.id,
      role: toAuthRoles(user)[0] ?? "customer",
      roles: toAuthRoles(user),
    });
    return toAuthSession({
      user,
      tokens: toAuthTokens({
        accessToken: access.token,
        accessTokenExpiresAt: access.expiresAt,
        refreshToken: refresh.token,
        refreshTokenExpiresAt: refresh.expiresAt,
      }),
    });
  }
}
