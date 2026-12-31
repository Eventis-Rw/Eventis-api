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
import {
  MonitoringDashboardService,
  MonitoringHealthService,
  MonitoringReportService,
  TelegramBotService,
} from "./modules/monitoring/index.js";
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

  const env = app.get<Env>(ENV);
  const monitoringHealth = app.get(MonitoringHealthService);
  const monitoringReports = app.get(MonitoringReportService);
  const monitoringDashboard = app.get(MonitoringDashboardService);
  const telegramBot = app.get(TelegramBotService);

  const runMonitoredJob = async (
    jobName: string,
    fn: () => Promise<void>,
  ): Promise<void> => {
    const started = Date.now();
    try {
      await fn();
      await monitoringHealth.recordWorkerJobResult({
        jobName,
        ok: true,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      logger.error(`Background job ${jobName} failed`, error);
      await monitoringHealth.recordWorkerJobResult({
        jobName,
        ok: false,
        durationMs: Date.now() - started,
        error,
      });
    }
  };

  const engagement = app.get(EngagementService);
  const runReminders = async () =>
    runMonitoredJob("saved-event-reminders", async () => {
      const count = await engagement.createUpcomingEventReminders();
      if (count) logger.log(`Created ${count} saved event reminder(s)`);
    });
  await runReminders();
  setInterval(() => void runReminders(), 15 * 60 * 1000);

  const locations = app.get(LocationNotificationService);
  let scanningLocations = false;
  const runLocationScan = async () => {
    if (scanningLocations) return;
    scanningLocations = true;
    try {
      await runMonitoredJob("location-notification-scan", async () => {
        const count = await locations.scanRecentLocations();
        if (count) logger.log(`Checked ${count} recent user location(s)`);
      });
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
      await runMonitoredJob("account-deletion-purge", async () => {
        const count = await accountPurge.purgeExpiredDeletions();
        if (count) logger.log(`Permanently deleted ${count} account(s) past their recovery window`);
      });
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
  const runAssistantPurge = async () =>
    runMonitoredJob("assistant-message-purge", async () => {
      const count = await assistant.purgeExpired();
      if (count) logger.log(`Deleted ${count} expired assistant message(s)`);
    });
  await runAssistantPurge();
  setInterval(() => void runAssistantPurge(), 60 * 60 * 1000);

  const reconciliation = app.get(LiveCoinsReconciliationService);
  let reconciling = false;
  const runReconciliationSweep = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await runMonitoredJob("live-coins-reconciliation", async () => {
        const cutoff = new Date(Date.now() - env.LIVE_COINS_RECONCILIATION_STALE_AFTER_MINUTES * 60 * 1000);
        await reconciliation.sweepStalePendingPurchases(cutoff);
      });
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
      await runMonitoredJob("payments-reconciliation", async () => {
        const cutoff = new Date(Date.now() - env.PAYMENTS_RECONCILIATION_STALE_AFTER_MINUTES * 60 * 1000);
        await paymentsReconciliation.sweepStalePendingPayments(cutoff);
      });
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

  if (env.MONITORING_ENABLED) {
    void telegramBot.registerBotCommands().catch(() => undefined);

    let runningHealthSweep = false;
    const runHealthSweep = async () => {
      if (runningHealthSweep) return;
      runningHealthSweep = true;
      try {
        await monitoringHealth.runHealthSweep();
      } catch (error) {
        logger.error("Monitoring health sweep failed", error);
      } finally {
        // eslint-disable-next-line require-atomic-updates
        runningHealthSweep = false;
      }
    };
    void runHealthSweep();
    setInterval(
      () => void runHealthSweep(),
      env.MONITORING_CHECK_INTERVAL_SECONDS * 1000,
    );

    let checkingDailyReport = false;
    const checkDailyReport = async () => {
      if (checkingDailyReport) return;
      checkingDailyReport = true;
      try {
        await monitoringReports.checkAndSendScheduledDailyReport();
      } catch (error) {
        logger.error("Monitoring daily report check failed", error);
      } finally {
        // eslint-disable-next-line require-atomic-updates
        checkingDailyReport = false;
      }
    };
    void checkDailyReport();
    setInterval(() => void checkDailyReport(), 60 * 1000);

    setInterval(
      () => void monitoringDashboard.pruneOldData().catch(() => undefined),
      6 * 60 * 60 * 1000,
    );

    const stopPolling = telegramBot.startPollingLoop();
    process.on("beforeExit", stopPolling);

    logger.log(
      `Platform monitoring active — health sweep every ${env.MONITORING_CHECK_INTERVAL_SECONDS}s, daily report at ${String(env.MONITORING_DAILY_REPORT_HOUR).padStart(2, "0")}:${String(env.MONITORING_DAILY_REPORT_MINUTE).padStart(2, "0")} ${env.MONITORING_TIMEZONE}`,
    );
  }
}

void bootstrap();
