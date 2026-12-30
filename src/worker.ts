import "reflect-metadata";

import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { AppModule } from "./app.module.js";
import { ENV, type Env } from "./config/env.js";
import { EMAIL_PROVIDER, type EmailProvider } from "./infrastructure/email/email-provider.js";
import { startEmailWorker } from "./infrastructure/email/email-queue.js";
import {
  preferIpv4Dns,
  runtimeName,
  runtimeVersion,
} from "./infrastructure/runtime/runtime.js";
import { AssistantService } from "./modules/assistant/index.js";
import { EngagementService } from "./modules/engagement/index.js";
import { LiveCoinsReconciliationService } from "./modules/live/live-coins/application/live-coins-reconciliation.service.js";
import { PaymentReconciliationService } from "./modules/payments/application/payment-reconciliation.service.js";
import { AccountPurgeService, LocationNotificationService } from "./modules/settings/index.js";


async function bootstrap(): Promise<void> {
  preferIpv4Dns();
  const app = await NestFactory.createApplicationContext(AppModule, {
    bufferLogs: true,
  });
  app.enableShutdownHooks();

  const logger = new Logger("worker");
  logger.log(`Eventis worker started — ${runtimeName()} ${runtimeVersion()}`);

  const emailWorker = startEmailWorker(app.get<Env>(ENV), app.get<EmailProvider>(EMAIL_PROVIDER));
  process.on("beforeExit", () => void emailWorker.close());

  const engagement = app.get(EngagementService);
  const runReminders = async () => {
    try {
      const count = await engagement.createUpcomingEventReminders();
      if (count) logger.log(`Created ${count} saved event reminder(s)`);
    } catch (error) {
      logger.error("Could not create saved event reminders", error);
    }
  };
  await runReminders();
  setInterval(() => void runReminders(), 15 * 60 * 1000);

  const locations = app.get(LocationNotificationService);
  let scanningLocations = false;
  const runLocationScan = async () => {
    if (scanningLocations) return;
    scanningLocations = true;
    try {
      const count = await locations.scanRecentLocations();
      if (count) logger.log(`Checked ${count} recent user location(s)`);
    } catch (error) {
      logger.error("Could not run the location notification scan", error);
    } finally {
      // Single-threaded reentrancy guard, as with the account purge below.
      // eslint-disable-next-line require-atomic-updates
      scanningLocations = false;
    }
  };
  await runLocationScan();
  setInterval(() => void runLocationScan(), 15 * 60 * 1000);

  const accountPurge = app.get(AccountPurgeService);
  let purging = false;
  const runAccountPurge = async () => {
    if (purging) return;
    purging = true;
    try {
      const count = await accountPurge.purgeExpiredDeletions();
      if (count) logger.log(`Permanently deleted ${count} account(s) past their recovery window`);
    } catch (error) {
      logger.error("Could not run the account deletion purge", error);
    } finally {
      // Single-threaded reentrancy guard, not a real race: nothing else ever
      // writes `purging`, so there is no lost update across the prior await.
      // eslint-disable-next-line require-atomic-updates
      purging = false;
    }
  };
  await runAccountPurge();
  setInterval(() => void runAccountPurge(), 15 * 60 * 1000);

  const assistant = app.get(AssistantService);
  const runAssistantPurge = async () => {
    try {
      const count = await assistant.purgeExpired();
      if (count) logger.log(`Deleted ${count} expired assistant message(s)`);
    } catch (error) {
      logger.error("Could not delete expired assistant messages", error);
    }
  };
  await runAssistantPurge();
  setInterval(() => void runAssistantPurge(), 60 * 60 * 1000);

  const env = app.get<Env>(ENV);
  const reconciliation = app.get(LiveCoinsReconciliationService);
  let reconciling = false;
  const runReconciliationSweep = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      const cutoff = new Date(Date.now() - env.LIVE_COINS_RECONCILIATION_STALE_AFTER_MINUTES * 60 * 1000);
      await reconciliation.sweepStalePendingPurchases(cutoff);
    } catch (error) {
      logger.error("Could not run the live coin purchase reconciliation sweep", error);
    } finally {
      // Single-threaded reentrancy guard, not a real race: see the `purging` guard above.
      // eslint-disable-next-line require-atomic-updates
      reconciling = false;
    }
  };
  await runReconciliationSweep();
  setInterval(() => void runReconciliationSweep(), env.LIVE_COINS_RECONCILIATION_INTERVAL_MINUTES * 60 * 1000);

  const paymentsReconciliation = app.get(PaymentReconciliationService);
  let reconcilingPayments = false;
  const runPaymentsReconciliationSweep = async () => {
    if (reconcilingPayments) return;
    reconcilingPayments = true;
    try {
      const cutoff = new Date(Date.now() - env.PAYMENTS_RECONCILIATION_STALE_AFTER_MINUTES * 60 * 1000);
      await paymentsReconciliation.sweepStalePendingPayments(cutoff);
    } catch (error) {
      logger.error("Could not run the subscriptions payments reconciliation sweep", error);
    } finally {
      // Single-threaded reentrancy guard, not a real race: see the `purging` guard above.
      // eslint-disable-next-line require-atomic-updates
      reconcilingPayments = false;
    }
  };
  await runPaymentsReconciliationSweep();
  setInterval(
    () => void runPaymentsReconciliationSweep(),
    env.PAYMENTS_RECONCILIATION_INTERVAL_MINUTES * 60 * 1000,
  );
}

void bootstrap();
