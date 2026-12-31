import { statfs } from "node:fs/promises";
import os from "node:os";

import { Injectable } from "@nestjs/common";

import type { SystemResourceMetrics } from "../domain/monitoring.types.js";

interface CpuSample {
  readonly idle: number;
  readonly total: number;
}

@Injectable()
export class SystemMetricsCollector {
  private lastCpuSample: CpuSample | null = null;
  private readonly startedAtMs = Date.now();

  async collect(): Promise<SystemResourceMetrics> {
    const cpuPercent = this.sampleCpuPercent();
    const cpus = os.cpus();
    const [load1 = 0, load5 = 0, load15 = 0] = os.loadavg();

    const totalMemBytes = os.totalmem();
    const freeMemBytes = os.freemem();
    const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);
    const memoryTotalMb = Math.round(totalMemBytes / (1024 * 1024));
    const memoryUsedMb = Math.round(usedMemBytes / (1024 * 1024));
    const memoryPercent =
      totalMemBytes > 0
        ? Number(((usedMemBytes / totalMemBytes) * 100).toFixed(1))
        : 0;

    const procMem = process.memoryUsage();
    const heapUsedMb = Math.round(procMem.heapUsed / (1024 * 1024));
    const heapTotalMb = Math.round(procMem.heapTotal / (1024 * 1024));
    const rssMb = Math.round(procMem.rss / (1024 * 1024));

    const disk = await this.sampleDisk();

    return {
      cpuPercent,
      cpuCores: Math.max(1, cpus.length),
      loadAvg1m: Number(load1.toFixed(2)),
      loadAvg5m: Number(load5.toFixed(2)),
      loadAvg15m: Number(load15.toFixed(2)),
      memoryUsedMb,
      memoryTotalMb,
      memoryPercent,
      heapUsedMb,
      heapTotalMb,
      rssMb,
      diskUsedGb: disk.usedGb,
      diskTotalGb: disk.totalGb,
      diskPercent: disk.percent,
      processUptimeSeconds: Math.max(
        1,
        Math.floor(process.uptime() || (Date.now() - this.startedAtMs) / 1000),
      ),
      hostUptimeSeconds: Math.max(1, Math.floor(os.uptime())),
    };
  }

  private sampleCpuPercent(): number {
    const current = readCpuSample();
    if (!this.lastCpuSample) {
      this.lastCpuSample = current;
      const cores = Math.max(1, os.cpus().length);
      const load1 = os.loadavg()[0] ?? 0;
      const estimated = Math.min(100, Math.max(0, (load1 / cores) * 100));
      return Number(estimated.toFixed(1));
    }

    const idleDelta = current.idle - this.lastCpuSample.idle;
    const totalDelta = current.total - this.lastCpuSample.total;
    this.lastCpuSample = current;

    if (totalDelta <= 0) return 0;
    const busyPct = ((totalDelta - idleDelta) / totalDelta) * 100;
    return Number(Math.min(100, Math.max(0, busyPct)).toFixed(1));
  }

  private async sampleDisk(): Promise<{
    readonly usedGb: number | null;
    readonly totalGb: number | null;
    readonly percent: number | null;
  }> {
    try {
      const target = process.platform === "win32" ? process.cwd() : "/";
      const stats = await statfs(target);
      const blockSize = Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * blockSize;
      const availBytes = Number(stats.bavail) * blockSize;
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
        return { usedGb: null, totalGb: null, percent: null };
      }
      const usedBytes = Math.max(0, totalBytes - availBytes);
      const gb = 1024 * 1024 * 1024;
      return {
        usedGb: Number((usedBytes / gb).toFixed(2)),
        totalGb: Number((totalBytes / gb).toFixed(2)),
        percent: Number(((usedBytes / totalBytes) * 100).toFixed(1)),
      };
    } catch {
      return { usedGb: null, totalGb: null, percent: null };
    }
  }
}

function readCpuSample(): CpuSample {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total +=
      cpu.times.user +
      cpu.times.nice +
      cpu.times.sys +
      cpu.times.idle +
      cpu.times.irq;
  }
  return { idle, total };
}
