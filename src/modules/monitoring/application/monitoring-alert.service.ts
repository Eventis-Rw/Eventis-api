import { Inject, Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import {
  formatRealtimeAlertMessage,
  formatResolvedAlertMessage,
  shouldSendAlertNotification,
} from "../domain/monitoring.rules.js";
import type {
  MonitoringEventCategory,
  MonitoringIncidentRecord,
  MonitoringSeverity,
} from "../domain/monitoring.types.js";
import { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import { TelegramClient } from "../infrastructure/telegram.client.js";

export interface ReportIssueInput {
  readonly fingerprint: string;
  readonly category: MonitoringEventCategory;
  readonly severity: MonitoringSeverity;
  readonly service: string;
  readonly endpoint?: string | null;
  readonly statusCode?: number | null;
  readonly title: string;
  readonly description: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Central deduplicated alerting & incident-lifecycle engine.
 *
 * Keeps a lightweight in-memory fallback map so critical alerts (like a
 * PostgreSQL outage) are still sent and deduplicated even when the database
 * itself cannot be reached. Monitoring failures are always caught and logged.
 */
@Injectable()
export class MonitoringAlertService {
  private readonly logger = new Logger(MonitoringAlertService.name);
  private readonly memoryOpenIncidents = new Map<
    string,
    MonitoringIncidentRecord
  >();

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly repo: MonitoringRepository,
    private readonly telegram: TelegramClient,
    private readonly clock: Clock,
  ) {}

  async reportIssue(input: ReportIssueInput): Promise<{
    readonly notified: boolean;
    readonly incident: MonitoringIncidentRecord | null;
  }> {
    if (!this.env.MONITORING_ENABLED) {
      return { notified: false, incident: null };
    }

    const now = this.clock.now();
    const cooldownMinutes = this.env.MONITORING_ALERT_COOLDOWN_MINUTES;

    try {
      let existing: MonitoringIncidentRecord | null = null;
      let dbAvailable = true;

      try {
        existing = await this.repo.findOpenIncidentByFingerprint(
          input.fingerprint,
        );
      } catch {
        dbAvailable = false;
        existing = this.memoryOpenIncidents.get(input.fingerprint) ?? null;
      }

      const decision = shouldSendAlertNotification({
        existingIncident: existing,
        incomingSeverity: input.severity,
        now,
        cooldownMinutes,
      });

      const nextOccurrences = existing ? existing.occurrences + 1 : 1;
      let notified = false;

      if (decision.send) {
        const message = formatRealtimeAlertMessage({
          severity: input.severity,
          service: input.service,
          endpoint: input.endpoint ?? null,
          title: input.title,
          description: input.description,
          occurrences: nextOccurrences,
          escalated: decision.escalated,
          timestamp: now,
          timeZone: this.env.MONITORING_TIMEZONE,
        });
        notified = await this.telegram.sendMessage(message, {
          disableNotification: input.severity === "INFO",
        });
      }

      let savedIncident: MonitoringIncidentRecord;
      if (dbAvailable) {
        try {
          savedIncident = existing
            ? await this.repo.touchOpenIncident({
                id: existing.id,
                severity: input.severity,
                description: input.description,
                now,
                notified,
                ...(input.metadata ? { metadata: input.metadata } : {}),
              })
            : await this.repo.createIncident({
                fingerprint: input.fingerprint,
                service: input.service,
                endpoint: input.endpoint ?? null,
                severity: input.severity,
                title: input.title,
                description: input.description,
                now,
                notified,
                ...(input.metadata ? { metadata: input.metadata } : {}),
              });

          await this.repo.insertEventLog({
            category: input.category,
            severity: input.severity,
            service: input.service,
            endpoint: input.endpoint ?? null,
            statusCode: input.statusCode ?? null,
            message: `${input.title}: ${input.description}`,
            ...(input.metadata ? { metadata: input.metadata } : {}),
            notified,
            createdAt: now,
          });
        } catch (dbErr) {
          this.logger.warn(
            `Could not persist monitoring incident ${input.fingerprint}: ${dbErr instanceof Error ? dbErr.message : "unknown"}`,
          );
          savedIncident = this.upsertMemoryIncident(
            existing,
            input,
            now,
            notified,
          );
        }
      } else {
        savedIncident = this.upsertMemoryIncident(
          existing,
          input,
          now,
          notified,
        );
      }

      this.memoryOpenIncidents.set(input.fingerprint, savedIncident);
      return { notified, incident: savedIncident };
    } catch (error) {
      this.logger.warn(
        `MonitoringAlertService.reportIssue error: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return { notified: false, incident: null };
    }
  }

  async resolveIssue(
    fingerprint: string,
    resolutionNote?: string,
  ): Promise<boolean> {
    if (!this.env.MONITORING_ENABLED) return false;

    const now = this.clock.now();
    try {
      let existing: MonitoringIncidentRecord | null = null;
      let fromDb = false;

      try {
        existing = await this.repo.findOpenIncidentByFingerprint(fingerprint);
        fromDb = Boolean(existing);
      } catch {
        existing = this.memoryOpenIncidents.get(fingerprint) ?? null;
      }

      if (!existing) {
        existing = this.memoryOpenIncidents.get(fingerprint) ?? null;
      }
      if (!existing || existing.status === "RESOLVED") {
        this.memoryOpenIncidents.delete(fingerprint);
        return false;
      }

      if (fromDb) {
        try {
          await this.repo.resolveIncident(existing.id, now);
          await this.repo.insertEventLog({
            category: "SYSTEM",
            severity: "INFO",
            service: existing.service,
            endpoint: existing.endpoint,
            message: `Resolved: ${existing.title}${resolutionNote ? ` (${resolutionNote})` : ""}`,
            notified: true,
            createdAt: now,
          });
        } catch (dbErr) {
          this.logger.warn(
            `Could not mark incident ${fingerprint} resolved in DB: ${dbErr instanceof Error ? dbErr.message : "unknown"}`,
          );
        }
      }

      this.memoryOpenIncidents.delete(fingerprint);

      const message = formatResolvedAlertMessage({
        incident: existing,
        resolvedAt: now,
        ...(resolutionNote ? { resolutionNote } : {}),
        timeZone: this.env.MONITORING_TIMEZONE,
      });
      await this.telegram.sendMessage(message);
      return true;
    } catch (error) {
      this.logger.warn(
        `MonitoringAlertService.resolveIssue error: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return false;
    }
  }

  async recordEvent(input: {
    readonly category: MonitoringEventCategory;
    readonly severity: MonitoringSeverity;
    readonly service: string;
    readonly endpoint?: string | null;
    readonly statusCode?: number | null;
    readonly title: string;
    readonly description: string;
    readonly notify?: boolean;
    readonly metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.env.MONITORING_ENABLED) return;
    const now = this.clock.now();
    try {
      let notified = false;
      if (input.notify) {
        const message = formatRealtimeAlertMessage({
          severity: input.severity,
          service: input.service,
          endpoint: input.endpoint ?? null,
          title: input.title,
          description: input.description,
          occurrences: 1,
          timestamp: now,
          timeZone: this.env.MONITORING_TIMEZONE,
        });
        notified = await this.telegram.sendMessage(message, {
          disableNotification: input.severity === "INFO",
        });
      }

      await this.repo.insertEventLog({
        category: input.category,
        severity: input.severity,
        service: input.service,
        endpoint: input.endpoint ?? null,
        statusCode: input.statusCode ?? null,
        message: `${input.title}: ${input.description}`,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        notified,
        createdAt: now,
      });
    } catch (error) {
      this.logger.warn(
        `MonitoringAlertService.recordEvent skipped: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }

  private upsertMemoryIncident(
    existing: MonitoringIncidentRecord | null,
    input: ReportIssueInput,
    now: Date,
    notified: boolean,
  ): MonitoringIncidentRecord {
    return {
      id: existing?.id ?? `mem:${input.fingerprint}`,
      fingerprint: input.fingerprint,
      service: input.service,
      endpoint: input.endpoint ?? null,
      severity: input.severity,
      status: "OPEN",
      title: input.title,
      description: input.description,
      occurrences: existing ? existing.occurrences + 1 : 1,
      firstSeenAt: existing?.firstSeenAt ?? now,
      lastSeenAt: now,
      lastNotifiedAt: notified ? now : (existing?.lastNotifiedAt ?? null),
      resolvedAt: null,
      metadata: input.metadata ?? existing?.metadata ?? null,
    };
  }
}
