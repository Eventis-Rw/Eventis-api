import { Injectable } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error.js";
import type { User } from "../domain/user.js";
import { UserRepository } from "../infrastructure/identity.repository.js";

const USER_ID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class AdminUsersService {
  constructor(private readonly users: UserRepository) {}

  list(): Promise<User[]> {
    return this.users.list();
  }

  async listAccountDeletions() {
    const [users, events] = await Promise.all([
      this.users.list(),
      this.users.listDeletionAuditEvents(100),
    ]);
    const pending = users
      .filter((user) => user.status === "PENDING_DELETION")
      .sort((a, b) => (a.scheduledPurgeAt?.getTime() ?? 0) - (b.scheduledPurgeAt?.getTime() ?? 0))
      .map((user) => ({
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        deletionRequestedAt: user.deletionRequestedAt?.toISOString() ?? null,
        scheduledPurgeAt: user.scheduledPurgeAt?.toISOString() ?? null,
        reactivationRequestedAt: user.reactivationRequestedAt?.toISOString() ?? null,
      }));
    return {
      pending,
      events: events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
    };
  }

  async updateStatus(
    id: string,
    actorUserId: string,
    status: "ACTIVE" | "INACTIVE",
    delegated = false,
  ): Promise<User> {
    if (!USER_ID_REGEX.test(id)) {
      throw AppError.validation({ id: ["id must be a valid UUID"] });
    }
    if (id === actorUserId && status === "INACTIVE") {
      throw AppError.validation({
        id: ["An administrator cannot suspend their own account"],
      });
    }
    return this.users.setStatus(id, status, delegated);
  }
}
