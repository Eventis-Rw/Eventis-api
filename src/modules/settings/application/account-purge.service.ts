import { Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { StorageService } from "../../../infrastructure/storage/storage.service.js";
import { FindLoveService } from "../../findlove/index.js";
import { OrganisationsService } from "../../organisations/index.js";
import { SettingsRepository } from "../infrastructure/settings.repository.js";

const BATCH_SIZE = 50;

/**
 * The worker-process side of account deletion: finds every account whose
 * 30-day recovery window (User.scheduledPurgeAt) has elapsed and permanently
 * purges it. Safe to call on a timer — each account is only ever picked up
 * while `deletedAt` is still null, so a crash mid-batch just means the next
 * run retries whatever didn't finish; nothing is double-processed.
 */
@Injectable()
export class AccountPurgeService {
  private readonly logger = new Logger(AccountPurgeService.name);

  constructor(
    private readonly repository: SettingsRepository,
    private readonly organisations: OrganisationsService,
    private readonly findlove: FindLoveService,
    private readonly storage: StorageService,
    private readonly clock: Clock,
  ) {}

  async purgeExpiredDeletions(): Promise<number> {
    const now = this.clock.now();
    const due = await this.repository.findDuePendingDeletions(now, BATCH_SIZE);
    let purged = 0;
    for (const user of due) {
      try {
        // Billing first: a failure here should stop the purge, not leave a
        // paid plan running against an account that's about to vanish.
        await this.organisations.cancelAllSubscriptionsForUser(user.id);
        await this.findlove.revokeActiveSubscriptions(user.id, now);
        if (user.avatarUrl) {
          await this.storage.deleteFile(user.avatarUrl).catch((error: unknown) => {
            this.logger.warn(
              { err: error, userId: user.id },
              "Could not delete a purged account's avatar file",
            );
          });
        }
        await this.repository.purgeAccount(user.id, now);
        purged += 1;
      } catch (error) {
        this.logger.error(
          { err: error, userId: user.id },
          "Could not permanently delete account; will retry next run",
        );
      }
    }
    return purged;
  }
}
