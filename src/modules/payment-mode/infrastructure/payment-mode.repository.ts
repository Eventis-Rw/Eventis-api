import { Injectable } from "@nestjs/common";
import type { PaymentModeConfig as PrismaPaymentModeConfig } from "@prisma/client";

import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import type {
  PaymentModeCode,
  PaymentModeConfig,
  PaymentPlatformCode,
} from "../domain/payment-mode.js";

function toDomain(row: PrismaPaymentModeConfig): PaymentModeConfig {
  return {
    platform: row.platform,
    mode: row.mode,
    updatedAt: row.updatedAt,
    updatedById: row.updatedById,
  };
}

@Injectable()
export class PaymentModeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async get(platform: PaymentPlatformCode): Promise<PaymentModeConfig> {
    const row = await this.prisma.paymentModeConfig.findUniqueOrThrow({
      where: { platform },
    });
    return toDomain(row);
  }

  async getAll(): Promise<PaymentModeConfig[]> {
    const rows = await this.prisma.paymentModeConfig.findMany({
      orderBy: { platform: "asc" },
    });
    return rows.map(toDomain);
  }

  /**
   * Updates a platform's mode and writes an audit log entry with the before/after value —
   * same convention as LiveWithdrawalSettings' admin-editable settings.
   */
  async setMode(
    platform: PaymentPlatformCode,
    mode: PaymentModeCode,
    adminId: string,
  ): Promise<PaymentModeConfig> {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.paymentModeConfig.findUniqueOrThrow({
        where: { platform },
      });
      const updated = await tx.paymentModeConfig.update({
        where: { platform },
        data: { mode, updatedById: adminId },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          actorRole: "admin",
          action: "payments.mode_changed",
          subjectType: "PaymentModeConfig",
          changes: { platform, from: before.mode, to: mode },
        },
      });
      return toDomain(updated);
    });
  }
}
