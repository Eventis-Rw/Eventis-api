import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/database/prisma.service.js";
import type {
  HostRequestUserRecord,
  LiveHostRequestRecord,
} from "../domain/live-host-request.js";

export interface EligibilitySnapshot {
  readonly displayName: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly accountCreatedAt: Date;
  readonly phoneVerifiedAt: Date | null;
  readonly organisationVerified: boolean;
  readonly hasActiveOrganiserSubscription: boolean;
  readonly publishedEventsCount: number;
  readonly totalEventViews: number;
}

export interface HostRequestListFilters {
  readonly status?: "PENDING" | "APPROVED" | "REJECTED" | "REVOKED" | undefined;
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

@Injectable()
export class LiveHostAccessRepository {
  constructor(private readonly db: PrismaService) {}

  async eligibilitySnapshot(userId: string): Promise<EligibilitySnapshot | null> {
    const now = new Date();
    const [user, organisation, activeSubscription, events] = await Promise.all([
      this.db.user.findUnique({
        where: { id: userId },
        select: {
          displayName: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          createdAt: true,
          phoneVerifiedAt: true,
        },
      }),
      this.db.organisation.findFirst({
        where: { ownerId: userId, verificationStatus: "VERIFIED", deletedAt: null },
        select: { id: true },
      }),
      this.db.organiserSubscription.findFirst({
        where: {
          userId,
          status: "ACTIVE",
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        select: { id: true },
      }),
      this.db.event.aggregate({
        where: { posterId: userId, status: "published" },
        _count: true,
        _sum: { viewsCount: true },
      }),
    ]);
    if (!user) return null;
    return {
      displayName:
        user.displayName || [user.firstName, user.lastName].filter(Boolean).join(" ") || "Eventis user",
      email: user.email,
      phone: user.phone,
      accountCreatedAt: user.createdAt,
      phoneVerifiedAt: user.phoneVerifiedAt,
      organisationVerified: Boolean(organisation),
      hasActiveOrganiserSubscription: Boolean(activeSubscription),
      publishedEventsCount: events._count,
      totalEventViews: events._sum.viewsCount ?? 0,
    };
  }

  findLatestForUser(userId: string): Promise<LiveHostRequestRecord | null> {
    return this.db.liveHostRequest.findFirst({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
  }

  findPendingForUser(userId: string): Promise<LiveHostRequestRecord | null> {
    return this.db.liveHostRequest.findFirst({ where: { userId, status: "PENDING" } });
  }

  create(userId: string, reason: string): Promise<LiveHostRequestRecord> {
    return this.db.liveHostRequest.create({ data: { userId, reason } });
  }

  findById(id: string): Promise<LiveHostRequestRecord | null> {
    return this.db.liveHostRequest.findUnique({ where: { id } });
  }

  async listPreviousForUser(userId: string, excludeId: string): Promise<LiveHostRequestRecord[]> {
    return this.db.liveHostRequest.findMany({
      where: { userId, id: { not: excludeId } },
      orderBy: { createdAt: "desc" },
    });
  }

  async listForAdmin(
    filters: HostRequestListFilters,
  ): Promise<{ items: LiveHostRequestRecord[]; total: number }> {
    const where: Prisma.LiveHostRequestWhereInput = {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.q
        ? {
            user: {
              OR: [
                { displayName: { contains: filters.q, mode: "insensitive" } },
                { firstName: { contains: filters.q, mode: "insensitive" } },
                { lastName: { contains: filters.q, mode: "insensitive" } },
                { email: { contains: filters.q, mode: "insensitive" } },
                { phone: { contains: filters.q } },
              ],
            },
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.db.liveHostRequest.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
      this.db.liveHostRequest.count({ where }),
    ]);
    return { items, total };
  }

  async usersById(userIds: string[]): Promise<HostRequestUserRecord[]> {
    return this.db.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, displayName: true, firstName: true, lastName: true, email: true, phone: true },
    });
  }

  /**
   * Validates the transition still holds, applies it, and writes the audit log —
   * all inside one serializable transaction so two admins reviewing the same
   * request concurrently can't both "win".
   */
  async transitionWithAudit(
    id: string,
    expectedStatus: "PENDING" | "APPROVED",
    data: Prisma.LiveHostRequestUpdateInput,
    audit: { actorId: string; action: string; changes: Prisma.InputJsonValue },
  ): Promise<LiveHostRequestRecord> {
    return this.db.$transaction(
      async (tx) => {
        const current = await tx.liveHostRequest.findUnique({ where: { id } });
        if (!current) throw new Error("LIVE_HOST_REQUEST_NOT_FOUND");
        if (current.status !== expectedStatus) throw new Error("LIVE_HOST_REQUEST_STALE");
        const updated = await tx.liveHostRequest.update({ where: { id }, data });
        await tx.auditLog.create({
          data: {
            actorId: audit.actorId,
            actorRole: "admin",
            action: audit.action,
            subjectType: "LiveHostRequest",
            subjectId: id,
            changes: audit.changes,
          },
        });
        return updated;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
}
