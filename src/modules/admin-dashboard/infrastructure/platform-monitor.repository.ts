import { Injectable } from "@nestjs/common";
import type {
  AccountType,
  EventStatus,
  OrganisationVerificationStatus,
  PosterKind,
  UserRole,
} from "@prisma/client";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { StorageService } from "../../../infrastructure/storage/storage.service.js";

export type ActivityCategory =
  | "all"
  | "auth"
  | "organisers"
  | "events"
  | "bookings"
  | "checkins"
  | "stories"
  | "live"
  | "chat"
  | "payments"
  | "reports"
  | "admin";

export interface PlatformActivityItem {
  id: string;
  at: string;
  category: Exclude<ActivityCategory, "all">;
  action: string;
  actorId: string | null;
  actorName: string;
  actorRole: string;
  target: string;
  detail: string;
  status?: string | undefined;
}

function userLabel(
  user:
    | {
        displayName?: string | null;
        firstName?: string | null;
        lastName?: string | null;
        email?: string | null;
        phone?: string | null;
      }
    | null
    | undefined,
): string {
  if (!user) return "Unknown user";
  const display = user.displayName?.trim();
  if (display) return display;
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  if (full) return full;
  if (user.email) return user.email;
  if (user.phone) return user.phone;
  return "Unknown user";
}

@Injectable()
export class PlatformMonitorRepository {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
    private readonly clock: Clock,
  ) {}

  private resolveUrl(raw: string | null | undefined): string | null {
    if (!raw) return null;
    if (/^https?:\/\//i.test(raw)) return raw;
    return this.storage.getPublicUrl(raw);
  }

  async listEnrichedUsers() {
    const [users, scannerRows] = await Promise.all([
      this.db.user.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        include: {
          externalIdentities: { select: { provider: true } },
          activeOrganisation: {
            select: {
              id: true,
              name: true,
              description: true,
              verificationStatus: true,
              deletedAt: true,
            },
          },
          ownedOrganisations: {
            where: { deletedAt: null },
            select: {
              id: true,
              name: true,
              description: true,
              verificationStatus: true,
            },
            orderBy: { createdAt: "asc" },
          },
          loveProfile: { select: { id: true, username: true } },
          liveHostRequests: {
            where: { status: "APPROVED" },
            select: { id: true },
            take: 1,
          },
          _count: {
            select: {
              events: true,
              ticketOrders: true,
              statuses: true,
            },
          },
        },
      }),
      this.db.eventScannerStaff.findMany({
        where: { status: { in: ["ACTIVE", "INVITED"] } },
        select: { userId: true, email: true },
      }),
    ]);

    const scannerUserIds = new Set(
      scannerRows.map((row) => row.userId).filter((v): v is string => Boolean(v)),
    );
    const scannerEmails = new Set(
      scannerRows.map((row) => row.email.toLowerCase()),
    );

    return users.map((user) => {
      const activeOrg =
        user.activeOrganisation && !user.activeOrganisation.deletedAt
          ? user.activeOrganisation
          : user.ownedOrganisations[0];
      const authProviders = new Set<string>(
        user.externalIdentities.map((ext) => ext.provider.toLowerCase()),
      );
      if (user.email) authProviders.add("email");
      if (user.phone) authProviders.add("phone");

      const isScannerStaff =
        scannerUserIds.has(user.id) ||
        (user.email ? scannerEmails.has(user.email.toLowerCase()) : false);

      return {
        id: user.id,
        phone: user.phone ?? "",
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        accountType: user.accountType,
        posterKind: user.posterKind,
        displayName: user.displayName,
        avatarUrl: this.resolveUrl(user.avatarUrl),
        organizationName: activeOrg?.name ?? user.organizationName,
        organizationDescription:
          activeOrg?.description ?? user.organizationDescription,
        dateOfBirth: user.dateOfBirth?.toISOString().slice(0, 10) ?? null,
        gender: user.gender,
        bio: user.bio,
        location: user.location,
        interestedIn: user.interestedIn,
        role: user.role,
        status: user.status,
        lastSeenAt: user.lastSeenAt?.toISOString() ?? null,
        emailVerified: Boolean(user.emailVerifiedAt),
        phoneVerified: Boolean(user.phoneVerifiedAt),
        authProviders: [...authProviders],
        organisationsCount: user.ownedOrganisations.length,
        verifiedOrganisationsCount: user.ownedOrganisations.filter(
          (o) => o.verificationStatus === "VERIFIED",
        ).length,
        isScannerStaff,
        hasLoveProfile: Boolean(user.loveProfile),
        liveHostApproved: user.liveHostRequests.length > 0,
        eventsCount: user._count.events,
        bookingsCount: user._count.ticketOrders,
        storiesCount: user._count.statuses,
        createdAt: user.createdAt.toISOString(),
        updatedAt: user.updatedAt.toISOString(),
      };
    });
  }

  async getUserOverview(userId: string) {
    const now = this.clock.now();
    const user = await this.db.user.findUnique({
      where: { id: userId },
      include: {
        externalIdentities: { select: { provider: true, subject: true } },
        ownedOrganisations: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          include: {
            _count: { select: { events: true, statuses: true, members: true } },
          },
        },
        organiserApplications: {
          orderBy: { createdAt: "desc" },
          take: 10,
        },
        organiserSubscriptions: {
          orderBy: { createdAt: "desc" },
          take: 10,
          include: { plan: { select: { name: true, interval: true } } },
        },
        loveProfile: {
          select: {
            id: true,
            username: true,
            city: true,
            country: true,
            isHidden: true,
            lastActiveAt: true,
          },
        },
        liveHostRequests: {
          orderBy: { createdAt: "desc" },
          take: 5,
        },
        liveCoinWallet: true,
        events: {
          orderBy: { createdAt: "desc" },
          take: 10,
          select: {
            eventId: true,
            title: true,
            status: true,
            startDate: true,
            location: true,
            viewsCount: true,
            createdAt: true,
          },
        },
        ticketOrders: {
          orderBy: { createdAt: "desc" },
          take: 10,
          include: { event: { select: { title: true } } },
        },
        statuses: {
          orderBy: { createdAt: "desc" },
          take: 10,
          include: { _count: { select: { views: true } } },
        },
        _count: {
          select: {
            events: true,
            ticketOrders: true,
            statuses: true,
            reportsReceived: true,
            sentMessages: true,
          },
        },
      },
    });
    if (!user) throw AppError.notFound("User");

    const [activeSessions, scannerStaff, auditEntries] = await Promise.all([
      this.db.refreshSession.count({
        where: { userId, revokedAt: null, expiresAt: { gt: now } },
      }),
      this.db.eventScannerStaff.findMany({
        where: {
          OR: [
            { userId },
            ...(user.email
              ? [{ email: { equals: user.email, mode: "insensitive" as const } }]
              : []),
          ],
        },
        include: {
          assignments: {
            where: { isActive: true },
            include: { event: { select: { eventId: true, title: true } } },
          },
          _count: { select: { checkInLogs: true } },
        },
      }),
      this.db.auditLog.findMany({
        where: { OR: [{ actorId: userId }, { subjectId: userId }] },
        orderBy: { id: "desc" },
        take: 25,
      }),
    ]);

    const authProviders = new Set<string>(
      user.externalIdentities.map((ext) => ext.provider.toLowerCase()),
    );
    if (user.email) authProviders.add("email");
    if (user.phone) authProviders.add("phone");

    return {
      user: {
        id: user.id,
        phone: user.phone,
        email: user.email,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        displayName: user.displayName,
        avatarUrl: this.resolveUrl(user.avatarUrl),
        bio: user.bio,
        location: user.location,
        gender: user.gender,
        dateOfBirth: user.dateOfBirth?.toISOString().slice(0, 10) ?? null,
        accountType: user.accountType,
        posterKind: user.posterKind,
        role: user.role,
        status: user.status,
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
        phoneVerifiedAt: user.phoneVerifiedAt?.toISOString() ?? null,
        termsVersion: user.termsVersion,
        termsAcceptedAt: user.termsAcceptedAt?.toISOString() ?? null,
        lastSeenAt: user.lastSeenAt?.toISOString() ?? null,
        createdAt: user.createdAt.toISOString(),
        updatedAt: user.updatedAt.toISOString(),
      },
      authProviders: [...authProviders],
      activeSessions,
      counts: user._count,
      organisations: user.ownedOrganisations.map((org) => ({
        id: org.id,
        name: org.name,
        description: org.description,
        location: org.location,
        businessType: org.businessType,
        verificationStatus: org.verificationStatus,
        eventsCount: org._count.events,
        storiesCount: org._count.statuses,
        membersCount: org._count.members,
        createdAt: org.createdAt.toISOString(),
      })),
      organiserApplications: user.organiserApplications.map((app) => ({
        id: app.id,
        name: app.name,
        status: app.status,
        location: app.location,
        submittedAt: app.submittedAt?.toISOString() ?? null,
        rejectionReason: app.rejectionReason,
        createdAt: app.createdAt.toISOString(),
      })),
      organiserSubscriptions: user.organiserSubscriptions.map((sub) => ({
        id: sub.id,
        planName: sub.plan.name,
        interval: sub.plan.interval,
        status: sub.status,
        startsAt: sub.startsAt?.toISOString() ?? null,
        expiresAt: sub.expiresAt?.toISOString() ?? null,
        postsRemaining: sub.postsRemaining,
      })),
      scannerStaff: scannerStaff.map((staff) => ({
        id: staff.id,
        email: staff.email,
        name: staff.name,
        status: staff.status,
        lastLoginAt: staff.lastLoginAt?.toISOString() ?? null,
        scansCount: staff._count.checkInLogs,
        assignedEvents: staff.assignments.map((a) => ({
          eventId: a.event.eventId,
          title: a.event.title,
        })),
      })),
      loveProfile: user.loveProfile
        ? {
            ...user.loveProfile,
            lastActiveAt: user.loveProfile.lastActiveAt?.toISOString() ?? null,
          }
        : null,
      liveHostRequests: user.liveHostRequests.map((req) => ({
        id: req.id,
        status: req.status,
        reason: req.reason,
        createdAt: req.createdAt.toISOString(),
        reviewedAt: req.reviewedAt?.toISOString() ?? null,
      })),
      liveWallet: user.liveCoinWallet
        ? {
            balance: user.liveCoinWallet.balance.toString(),
            earningsMinor: user.liveCoinWallet.earningsMinor.toString(),
            pendingEarningsMinor:
              user.liveCoinWallet.pendingEarningsMinor.toString(),
          }
        : null,
      recentEvents: user.events.map((ev) => ({
        id: ev.eventId,
        title: ev.title,
        status: ev.status,
        startDate: ev.startDate.toISOString().slice(0, 10),
        location: ev.location,
        viewsCount: ev.viewsCount,
        createdAt: ev.createdAt.toISOString(),
      })),
      recentTicketOrders: user.ticketOrders.map((order) => ({
        id: order.id,
        orderCode: order.orderCode,
        eventTitle: order.event.title,
        tierName: order.tierName,
        quantity: order.quantity,
        totalPriceMinor: order.totalPriceMinor.toString(),
        currency: order.currency,
        status: order.status,
        createdAt: order.createdAt.toISOString(),
      })),
      recentStories: user.statuses.map((st) => ({
        id: st.id,
        mediaType: st.mediaType,
        caption: st.caption,
        viewsCount: st._count.views,
        expiresAt: st.expiresAt.toISOString(),
        createdAt: st.createdAt.toISOString(),
      })),
      auditTrail: auditEntries.map((entry) => ({
        id: entry.id.toString(),
        action: entry.action,
        subjectType: entry.subjectType,
        subjectId: entry.subjectId,
        createdAt: entry.createdAt.toISOString(),
      })),
    };
  }

  async updateUserRole(
    userId: string,
    actorId: string,
    input: {
      accountType?: AccountType | undefined;
      posterKind?: PosterKind | undefined;
      role?: UserRole | undefined;
    },
    actorUnrestricted: boolean,
  ) {
    if (userId === actorId && input.role && input.role !== "ADMIN") {
      throw AppError.validation({
        role: ["You cannot remove your own administrator role"],
      });
    }
    if (input.role !== undefined && !actorUnrestricted) {
      throw AppError.forbidden(
        "Only an unrestricted administrator can grant or revoke administrator roles.",
      );
    }
    return this.db.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { id: userId } });
      if (!existing || existing.deletedAt) throw AppError.notFound("User");

      const updated = await tx.user.update({
        where: { id: userId },
        data: {
          ...(input.accountType ? { accountType: input.accountType } : {}),
          ...(input.posterKind ? { posterKind: input.posterKind } : {}),
          ...(input.role ? { role: input.role } : {}),
        },
      });
      if (input.posterKind && input.posterKind !== existing.posterKind) {
        await tx.organisation.updateMany({
          where: {
            ownerId: userId,
            deletedAt: null,
            OR: [
              { businessType: null },
              { businessType: { in: ["INDIVIDUAL", "BUSINESS"] } },
            ],
          },
          data: { businessType: input.posterKind },
        });
      }
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "user.role.update",
          subjectType: "User",
          subjectId: userId,
          changes: {
            accountType: { from: existing.accountType, to: updated.accountType },
            posterKind: { from: existing.posterKind, to: updated.posterKind },
            role: { from: existing.role, to: updated.role },
          },
        },
      });
      return {
        id: updated.id,
        accountType: updated.accountType,
        posterKind: updated.posterKind,
        role: updated.role,
      };
    });
  }

  async revokeUserSessions(userId: string, actorId: string) {
    const now = this.clock.now();
    return this.db.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true },
      });
      if (!existing) throw AppError.notFound("User");
      const { count } = await tx.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "user.sessions.revoke",
          subjectType: "User",
          subjectId: userId,
          changes: { revokedCount: count },
        },
      });
      return { revokedCount: count };
    });
  }

  async listOrganisations() {
    const orgs = await this.db.organisation.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: "desc" },
      include: {
        owner: {
          select: {
            id: true,
            displayName: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            posterKind: true,
            status: true,
            organiserSubscriptions: {
              where: { status: "ACTIVE" },
              orderBy: { expiresAt: "desc" },
              take: 1,
              include: { plan: { select: { name: true } } },
            },
          },
        },
        _count: {
          select: { events: true, statuses: true, members: true },
        },
      },
    });
    return orgs.map((org) => ({
      id: org.id,
      name: org.name,
      description: org.description,
      activities: org.activities,
      location: org.location,
      website: org.website,
      businessType: org.businessType,
      logoUrl: this.resolveUrl(org.logoKey),
      verificationStatus: org.verificationStatus,
      eventsCount: org._count.events,
      storiesCount: org._count.statuses,
      membersCount: org._count.members,
      createdAt: org.createdAt.toISOString(),
      owner: {
        id: org.owner.id,
        name: userLabel(org.owner),
        email: org.owner.email,
        phone: org.owner.phone,
        posterKind: org.owner.posterKind,
        status: org.owner.status,
        activePlan: org.owner.organiserSubscriptions[0]?.plan.name ?? null,
      },
    }));
  }

  async setOrganisationVerification(
    orgId: string,
    verificationStatus: OrganisationVerificationStatus,
    actorId: string,
    reason?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.organisation.findFirst({
        where: { id: orgId, deletedAt: null },
      });
      if (!existing) throw AppError.notFound("Organisation");
      const updated = await tx.organisation.update({
        where: { id: orgId },
        data: { verificationStatus },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "organisation.verification.update",
          subjectType: "Organisation",
          subjectId: orgId,
          changes: {
            from: existing.verificationStatus,
            to: verificationStatus,
            ...(reason ? { reason } : {}),
          },
        },
      });
      return { id: updated.id, verificationStatus: updated.verificationStatus };
    });
  }

  async updateEventStatus(
    eventId: string,
    status: EventStatus,
    actorId: string,
    reason: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.event.findUnique({ where: { eventId } });
      if (!existing) throw AppError.notFound("Event");
      const updated = await tx.event.update({
        where: { eventId },
        data: { status },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "event.status.update",
          subjectType: "Event",
          subjectId: eventId,
          changes: {
            title: existing.title,
            from: existing.status,
            to: status,
            reason,
          },
        },
      });
      return { id: updated.eventId, status: updated.status };
    });
  }

  async deleteEvent(eventId: string, actorId: string, reason: string) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.event.findUnique({ where: { eventId } });
      if (!existing) throw AppError.notFound("Event");
      await tx.event.delete({ where: { eventId } });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "event.delete",
          subjectType: "Event",
          subjectId: eventId,
          changes: {
            title: existing.title,
            posterId: existing.posterId,
            reason,
          },
        },
      });
      return { deleted: true, id: eventId };
    });
  }

  async listEventComments(eventId: string) {
    const comments = await this.db.eventComment.findMany({
      where: { eventId },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            avatarUrl: true,
          },
        },
      },
    });
    return comments.map((c) => ({
      id: c.id,
      eventId: c.eventId,
      userId: c.userId,
      authorName: userLabel(c.user),
      authorAvatarUrl: this.resolveUrl(c.user.avatarUrl),
      body: c.body,
      deletedAt: c.deletedAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
    }));
  }

  async getEventInsights(eventId: string) {
    const event = await this.db.event.findUnique({
      where: { eventId },
      select: {
        eventId: true,
        viewsCount: true,
        ratingAvg: true,
        reviewCount: true,
      },
    });
    if (!event) throw AppError.notFound("Event");

    const userSelect = {
      id: true,
      displayName: true,
      firstName: true,
      lastName: true,
      username: true,
      email: true,
      phone: true,
      avatarUrl: true,
    } as const;

    const [
      likes,
      likesCount,
      comments,
      commentsCount,
      saves,
      savesCount,
      analyticsShares,
      analyticsSharesCount,
      chatShareMessages,
      dailyStats,
      reviews,
      reports,
    ] = await Promise.all([
      this.db.eventLike.findMany({
        where: { eventId },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: { user: { select: userSelect } },
      }),
      this.db.eventLike.count({ where: { eventId } }),
      this.db.eventComment.findMany({
        where: { eventId },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: { user: { select: userSelect } },
      }),
      this.db.eventComment.count({ where: { eventId, deletedAt: null } }),
      this.db.savedEvent.findMany({
        where: { eventId },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: { user: { select: userSelect } },
      }),
      this.db.savedEvent.count({ where: { eventId } }),
      this.db.analyticsEvent.findMany({
        where: { eventId, type: "SHARE" },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: { user: { select: userSelect } },
      }),
      this.db.analyticsEvent.count({ where: { eventId, type: "SHARE" } }),
      this.db.message.findMany({
        where: {
          deletedAt: null,
          content: { contains: `/event/${eventId}` },
          conversation: { service: "EVENTIS" },
        },
        orderBy: { createdAt: "desc" },
        take: 200,
        include: {
          sender: { select: userSelect },
          conversation: {
            select: {
              id: true,
              type: true,
              title: true,
              participants: {
                where: { status: "ACTIVE" },
                take: 10,
                include: { user: { select: userSelect } },
              },
            },
          },
        },
      }),
      this.db.eventStatDaily.findMany({
        where: { eventId },
        orderBy: { date: "asc" },
        take: 60,
      }),
      this.db.review.findMany({
        where: { eventId, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: { user: { select: userSelect } },
      }),
      this.db.eventReport.findMany({
        where: { eventId },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: { reporter: { select: userSelect } },
      }),
    ]);

    const chatShares = chatShareMessages.map((msg) => {
      const isGroup = msg.conversation.type === "GROUP";
      const otherParticipant = !isGroup
        ? msg.conversation.participants.find((p) => p.userId !== msg.senderId)?.user
        : undefined;
      return {
        id: `chat:${msg.id}`,
        channel: isGroup ? ("GROUP_CHAT" as const) : ("DIRECT_CHAT" as const),
        sharerId: msg.senderId,
        sharerName: userLabel(msg.sender),
        sharerAvatarUrl: this.resolveUrl(msg.sender.avatarUrl),
        sharedWithId: isGroup ? msg.conversation.id : (otherParticipant?.id ?? null),
        sharedWithName: isGroup
          ? (msg.conversation.title || "Group chat")
          : otherParticipant
            ? userLabel(otherParticipant)
            : "Direct chat",
        sharedWithType: isGroup ? ("GROUP" as const) : ("USER" as const),
        source: isGroup ? "Eventis group chat" : "Eventis direct chat",
        createdAt: msg.createdAt.toISOString(),
      };
    });

    // Avoid double-counting analytics SHARE pings that happened within 15s of an in-chat share by the same user.
    const externalShares = analyticsShares
      .filter((entry) => {
        if (!entry.userId) return true;
        const ts = entry.createdAt.getTime();
        return !chatShareMessages.some(
          (msg) =>
            msg.senderId === entry.userId &&
            Math.abs(msg.createdAt.getTime() - ts) <= 15_000,
        );
      })
      .map((entry) => ({
        id: `share:${entry.id}`,
        channel: "EXTERNAL" as const,
        sharerId: entry.userId,
        sharerName: entry.user ? userLabel(entry.user) : "Guest / Unauthenticated",
        sharerAvatarUrl: entry.user ? this.resolveUrl(entry.user.avatarUrl) : null,
        sharedWithId: null as string | null,
        sharedWithName: entry.source ? `External (${entry.source})` : "External share sheet",
        sharedWithType: "EXTERNAL" as const,
        source: entry.source ?? "share_sheet",
        createdAt: entry.createdAt.toISOString(),
      }));

    const combinedShares = [...chatShares, ...externalShares].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );

    const dailyAgg = dailyStats.reduce(
      (acc, row) => ({
        impressions: acc.impressions + row.impressions,
        views: acc.views + row.views,
        clicks: acc.clicks + row.clicks,
        saves: acc.saves + row.saves,
        shares: acc.shares + row.shares,
        websiteClicks: acc.websiteClicks + row.websiteClicks,
      }),
      { impressions: 0, views: 0, clicks: 0, saves: 0, shares: 0, websiteClicks: 0 },
    );

    return {
      eventId,
      totals: {
        views: Math.max(event.viewsCount, dailyAgg.views),
        impressions: dailyAgg.impressions,
        clicks: dailyAgg.clicks,
        websiteClicks: dailyAgg.websiteClicks,
        likes: likesCount,
        comments: commentsCount,
        saves: Math.max(savesCount, dailyAgg.saves),
        shares: Math.max(combinedShares.length, analyticsSharesCount, dailyAgg.shares),
        reviews: reviews.length,
        ratingAvg: Number(event.ratingAvg ?? 0),
        reports: reports.length,
      },
      daily: dailyStats.map((row) => ({
        date: row.date.toISOString().slice(0, 10),
        impressions: row.impressions,
        views: row.views,
        clicks: row.clicks,
        saves: row.saves,
        shares: row.shares,
        websiteClicks: row.websiteClicks,
      })),
      likes: likes.map((l) => ({
        id: l.id,
        userId: l.userId,
        name: userLabel(l.user),
        username: l.user.username,
        avatarUrl: this.resolveUrl(l.user.avatarUrl),
        createdAt: l.createdAt.toISOString(),
      })),
      comments: comments.map((c) => ({
        id: c.id,
        eventId: c.eventId,
        userId: c.userId,
        authorName: userLabel(c.user),
        authorAvatarUrl: this.resolveUrl(c.user.avatarUrl),
        body: c.body,
        deletedAt: c.deletedAt?.toISOString() ?? null,
        createdAt: c.createdAt.toISOString(),
      })),
      saves: saves.map((s) => ({
        userId: s.userId,
        name: userLabel(s.user),
        username: s.user.username,
        avatarUrl: this.resolveUrl(s.user.avatarUrl),
        createdAt: s.createdAt.toISOString(),
      })),
      shares: combinedShares,
      reviews: reviews.map((r) => ({
        id: r.id,
        userId: r.userId,
        authorName: userLabel(r.user),
        authorAvatarUrl: this.resolveUrl(r.user.avatarUrl),
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt.toISOString(),
      })),
      reports: reports.map((r) => ({
        id: r.id,
        reporterId: r.reporterId,
        reporterName: userLabel(r.reporter),
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async deleteEventComment(
    eventId: string,
    commentId: string,
    actorId: string,
    reason: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.eventComment.findFirst({
        where: { id: commentId, eventId },
      });
      if (!existing) throw AppError.notFound("Comment");
      await tx.eventComment.update({
        where: { id: commentId },
        data: { deletedAt: this.clock.now() },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "event.comment.delete",
          subjectType: "EventComment",
          subjectId: commentId,
          changes: { eventId, userId: existing.userId, reason },
        },
      });
      return { deleted: true, id: commentId };
    });
  }

  async listBookings(limit = 200) {
    const [
      orders,
      passCounts,
      activeGates,
      scannerStaffRows,
      recentCheckIns,
    ] = await Promise.all([
      this.db.ticketOrder.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          event: { select: { eventId: true, title: true, startDate: true, location: true } },
          user: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
            },
          },
          passes: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              ticketCode: true,
              tierName: true,
              attendeeName: true,
              seatLabel: true,
              tableLabel: true,
              status: true,
              checkedInAt: true,
              isInside: true,
            },
          },
        },
      }),
      this.db.ticketPass.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.db.eventGate.count({ where: { status: "OPEN" } }),
      this.db.eventScannerStaff.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          assignments: {
            where: { isActive: true },
            include: { event: { select: { title: true } } },
          },
          _count: { select: { checkInLogs: true } },
        },
      }),
      this.db.ticketCheckInLog.findMany({
        orderBy: { scannedAt: "desc" },
        take: 60,
        include: {
          event: { select: { title: true } },
          gate: { select: { name: true, code: true } },
        },
      }),
    ]);

    let totalRevenueMinor = 0n;
    let confirmedOrders = 0;
    let pendingOrders = 0;
    let cancelledOrders = 0;
    let refundedOrders = 0;

    for (const order of orders) {
      if (order.status === "CONFIRMED") {
        confirmedOrders += 1;
        totalRevenueMinor += order.totalPriceMinor;
      } else if (order.status === "PENDING_PAYMENT") {
        pendingOrders += 1;
      } else if (order.status === "REFUNDED") {
        refundedOrders += 1;
      } else {
        cancelledOrders += 1;
      }
    }

    const totalPasses = passCounts.reduce((acc, row) => acc + row._count._all, 0);
    const checkedInPasses =
      passCounts.find((row) => row.status === "CHECKED_IN")?._count._all ?? 0;

    return {
      summary: {
        totalOrders: orders.length,
        confirmedOrders,
        pendingOrders,
        cancelledOrders,
        refundedOrders,
        totalRevenueMinor: totalRevenueMinor.toString(),
        currency: orders[0]?.currency ?? "RWF",
        totalPasses,
        checkedInPasses,
        activeGates,
        scannerStaffCount: scannerStaffRows.length,
      },
      orders: orders.map((order) => ({
        id: order.id,
        reference: order.orderCode,
        eventId: order.eventId,
        eventTitle: order.event.title,
        userId: order.userId,
        userName: userLabel(order.user),
        userEmail: order.deliveryEmail ?? order.user.email,
        userPhone: order.attendeePhone ?? order.user.phone,
        tierName: order.tierName,
        sectionName: order.sectionName,
        tableLabel: order.tableLabel,
        quantity: order.quantity,
        totalAmountMinor: order.totalPriceMinor.toString(),
        currency: order.currency,
        paymentMethod: order.paymentMethod,
        status: order.status,
        paidAt: order.paidAt?.toISOString() ?? null,
        refundedAt: order.refundedAt?.toISOString() ?? null,
        refundReason: order.refundReason,
        createdAt: order.createdAt.toISOString(),
        tickets: order.passes.map((pass) => ({
          id: pass.id,
          code: pass.ticketCode,
          tier: pass.tierName,
          attendeeName: pass.attendeeName,
          seatLabel: pass.seatLabel,
          tableLabel: pass.tableLabel,
          status: pass.status,
          checkedInAt: pass.checkedInAt?.toISOString() ?? null,
          isInside: pass.isInside,
        })),
      })),
      recentCheckIns: recentCheckIns.map((log) => ({
        id: log.id,
        eventId: log.eventId,
        eventTitle: log.event.title,
        ticketCode: log.ticketCode,
        gateName: log.gate ? `${log.gate.name} (${log.gate.code})` : "Main",
        staffName: log.staffName ?? log.staffEmail ?? "Staff",
        action: log.action,
        syncedFromOffline: log.syncedFromOffline,
        scannedAt: log.scannedAt.toISOString(),
      })),
      scannerStaff: scannerStaffRows.map((staff) => ({
        id: staff.id,
        name: staff.name,
        email: staff.email,
        status: staff.status,
        lastLoginAt: staff.lastLoginAt?.toISOString() ?? null,
        scansCount: staff._count.checkInLogs,
        events: staff.assignments.map((a) => a.event.title),
      })),
    };
  }

  async refundBooking(orderId: string, actorId: string, reason: string) {
    const now = this.clock.now();
    return this.db.$transaction(async (tx) => {
      const existing = await tx.ticketOrder.findUnique({
        where: { id: orderId },
        include: { passes: { select: { id: true } } },
      });
      if (!existing) throw AppError.notFound("Ticket order");
      if (existing.status === "REFUNDED" || existing.status === "CANCELLED") {
        throw AppError.validation({
          status: ["This order has already been cancelled or refunded"],
        });
      }
      const nextStatus = existing.status === "CONFIRMED" ? "REFUNDED" : "CANCELLED";
      await tx.ticketOrder.update({
        where: { id: orderId },
        data: {
          status: nextStatus,
          ...(nextStatus === "REFUNDED" ? { refundedAt: now } : {}),
          refundReason: reason,
        },
      });
      await tx.ticketPass.updateMany({
        where: { orderId },
        data: { status: "CANCELLED" },
      });
      await tx.venueBookingAuditLog.create({
        data: {
          eventId: existing.eventId,
          orderId,
          actorUserId: actorId,
          action: nextStatus === "REFUNDED" ? "ADMIN_REFUND" : "ADMIN_CANCEL",
          details: { reason, previousStatus: existing.status },
        },
      });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: nextStatus === "REFUNDED" ? "booking.refund" : "booking.cancel",
          subjectType: "TicketOrder",
          subjectId: orderId,
          changes: {
            orderCode: existing.orderCode,
            from: existing.status,
            to: nextStatus,
            reason,
          },
        },
      });
      return { id: orderId, status: nextStatus };
    });
  }

  async recordBookingTicketsResent(input: {
    orderId: string;
    orderCode: string;
    actorId: string;
    sentTo: string;
    passCount: number;
  }) {
    await this.db.auditLog.create({
      data: {
        actorId: input.actorId,
        actorRole: "admin",
        action: "booking.tickets.resend",
        subjectType: "TicketOrder",
        subjectId: input.orderId,
        changes: {
          orderCode: input.orderCode,
          sentTo: input.sentTo,
          passCount: input.passCount,
        },
      },
    });
  }

  async listStories(includeExpired = true, limit = 150) {
    const now = this.clock.now();
    const rows = await this.db.status.findMany({
      ...(includeExpired ? {} : { where: { expiresAt: { gt: now } } }),
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            avatarUrl: true,
          },
        },
        organisation: { select: { id: true, name: true } },
        event: { select: { eventId: true, title: true } },
        _count: { select: { views: true } },
      },
    });
    const activeCount = rows.filter((r) => r.expiresAt > now).length;
    return {
      summary: {
        total: rows.length,
        active: activeCount,
        expired: rows.length - activeCount,
        totalViews: rows.reduce((sum, r) => sum + r._count.views, 0),
      },
      items: rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        authorName: userLabel(row.user),
        authorAvatarUrl: this.resolveUrl(row.user.avatarUrl),
        organisationName: row.organisation?.name ?? null,
        eventId: row.event?.eventId ?? null,
        eventTitle: row.event?.title ?? null,
        mediaUrl: this.resolveUrl(row.mediaUrl),
        mediaType: row.mediaType,
        caption: row.caption,
        background: row.background,
        viewsCount: row._count.views,
        isExpired: row.expiresAt <= now,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async getStoryInsights(storyId: string) {
    const now = this.clock.now();
    const story = await this.db.status.findUnique({
      where: { id: storyId },
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            firstName: true,
            lastName: true,
            username: true,
            email: true,
            phone: true,
            avatarUrl: true,
          },
        },
        organisation: { select: { id: true, name: true } },
        event: { select: { eventId: true, title: true } },
      },
    });
    if (!story) throw AppError.notFound("Story");

    const [viewRows, replyMessages] = await Promise.all([
      this.db.statusView.findMany({
        where: { statusId: storyId },
        orderBy: { viewedAt: "desc" },
        take: 1000,
        include: {
          viewer: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              username: true,
              email: true,
              phone: true,
              avatarUrl: true,
            },
          },
        },
      }),
      this.db.message.findMany({
        where: {
          deletedAt: null,
          OR: [
            { storyReply: { path: ["storyId"], equals: storyId } },
            { content: { contains: `"storyId":"${storyId}"` } },
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 300,
        include: {
          sender: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              username: true,
              email: true,
              phone: true,
              avatarUrl: true,
            },
          },
        },
      }),
    ]);

    const replies = replyMessages.map((msg) => {
      const snap =
        msg.storyReply && typeof msg.storyReply === "object"
          ? (msg.storyReply as Record<string, unknown>)
          : null;
      const reaction =
        typeof snap?.reaction === "string" && snap.reaction.trim()
          ? snap.reaction.trim()
          : null;
      // Strip any legacy encoded prefix from text content if present
      let text = (msg.content ?? "").trim();
      const markerIdx = text.indexOf("\n");
      if (text.startsWith("__EVENTIS_STORY_REPLY__") && markerIdx !== -1) {
        text = text.slice(markerIdx + 1).trim();
      } else if (text.startsWith("__EVENTIS_STORY_REPLY__")) {
        text = "";
      }
      return {
        id: msg.id,
        userId: msg.senderId,
        senderName: userLabel(msg.sender),
        senderAvatarUrl: this.resolveUrl(msg.sender.avatarUrl),
        reaction,
        text: text || null,
        createdAt: msg.createdAt.toISOString(),
      };
    });

    const reactionsCount = replies.filter((r) => Boolean(r.reaction)).length;
    const textRepliesCount = replies.filter((r) => Boolean(r.text)).length;

    return {
      story: {
        id: story.id,
        userId: story.userId,
        authorName: userLabel(story.user),
        authorAvatarUrl: this.resolveUrl(story.user.avatarUrl),
        organisationId: story.organisation?.id ?? null,
        organisationName: story.organisation?.name ?? null,
        eventId: story.event?.eventId ?? null,
        eventTitle: story.event?.title ?? null,
        mediaUrl: this.resolveUrl(story.mediaUrl),
        mediaType: story.mediaType,
        caption: story.caption,
        background: story.background,
        fit: story.fit,
        viewsCount: viewRows.length,
        isExpired: story.expiresAt <= now,
        expiresAt: story.expiresAt.toISOString(),
        createdAt: story.createdAt.toISOString(),
      },
      totals: {
        views: viewRows.length,
        replies: textRepliesCount,
        reactions: reactionsCount,
        interactions: replies.length,
      },
      viewers: viewRows.map((row) => ({
        userId: row.viewerId,
        name: userLabel(row.viewer),
        username: row.viewer.username,
        avatarUrl: this.resolveUrl(row.viewer.avatarUrl),
        viewedAt: row.viewedAt.toISOString(),
      })),
      replies,
    };
  }

  async deleteStory(storyId: string, actorId: string, reason: string) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.status.findUnique({ where: { id: storyId } });
      if (!existing) throw AppError.notFound("Story");
      await tx.status.delete({ where: { id: storyId } });
      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "story.delete",
          subjectType: "Status",
          subjectId: storyId,
          changes: { userId: existing.userId, mediaType: existing.mediaType, reason },
        },
      });
      return { deleted: true, id: storyId };
    });
  }

  async listChatExtras(limit = 60) {
    const [calls, polls, lists] = await Promise.all([
      this.db.call.findMany({
        where: { conversation: { service: "EVENTIS" } },
        orderBy: { startedAt: "desc" },
        take: limit,
        include: {
          caller: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              phone: true,
              email: true,
            },
          },
          conversation: { select: { id: true, title: true, type: true } },
        },
      }),
      this.db.poll.findMany({
        where: { message: { conversation: { service: "EVENTIS" } } },
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          message: {
            select: {
              conversation: { select: { id: true, title: true, type: true } },
              sender: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          },
          options: {
            orderBy: { position: "asc" },
            include: { _count: { select: { votes: true } } },
          },
          _count: { select: { votes: true } },
        },
      }),
      this.db.chatList.findMany({
        where: { conversation: { service: "EVENTIS" } },
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          conversation: { select: { id: true, title: true, type: true } },
          createdBy: {
            select: {
              displayName: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
            },
          },
          entries: { select: { status: true, amount: true } },
        },
      }),
    ]);

    return {
      calls: calls.map((call) => ({
        id: call.id,
        conversationId: call.conversationId,
        conversationTitle:
          call.conversation.title ??
          (call.conversation.type === "DIRECT" ? "Direct chat" : "Group"),
        conversationType: call.conversation.type,
        callerId: call.callerId,
        callerName: userLabel(call.caller),
        type: call.type,
        status: call.status,
        startedAt: call.startedAt.toISOString(),
        answeredAt: call.answeredAt?.toISOString() ?? null,
        endedAt: call.endedAt?.toISOString() ?? null,
      })),
      polls: polls.map((poll) => ({
        id: poll.id,
        question: poll.question,
        conversationId: poll.message.conversation.id,
        conversationTitle:
          poll.message.conversation.title ??
          (poll.message.conversation.type === "DIRECT" ? "Direct chat" : "Group"),
        creatorName: userLabel(poll.message.sender),
        totalVotes: poll._count.votes,
        options: poll.options.map((opt) => ({
          id: opt.id,
          text: opt.text,
          votes: opt._count.votes,
        })),
        createdAt: poll.createdAt.toISOString(),
      })),
      lists: lists.map((list) => {
        const paidEntries = list.entries.filter((e) => e.status === "PAID");
        const totalCollected = paidEntries.reduce(
          (sum, e) => sum + (e.amount ?? 0),
          0,
        );
        return {
          id: list.id,
          title: list.title,
          conversationId: list.conversationId,
          conversationTitle:
            list.conversation.title ??
            (list.conversation.type === "DIRECT" ? "Direct chat" : "Group"),
          creatorName: userLabel(list.createdBy),
          currency: list.currency,
          targetAmount: list.targetAmount,
          totalEntries: list.entries.length,
          paidEntries: paidEntries.length,
          totalCollected,
          createdAt: list.createdAt.toISOString(),
        };
      }),
    };
  }

  async listPlatformActivity(filters: {
    category?: ActivityCategory | undefined;
    userId?: string | undefined;
    search?: string | undefined;
    limit?: number | undefined;
  }): Promise<PlatformActivityItem[]> {
    const category = filters.category ?? "all";
    const limit = Math.min(Math.max(filters.limit ?? 120, 10), 300);
    const takeEach = category === "all" ? 30 : Math.min(limit, 120);
    const userFilter = filters.userId;

    const want = (c: Exclude<ActivityCategory, "all">) =>
      category === "all" || category === c;

    const [
      users,
      applications,
      events,
      orders,
      checkIns,
      stories,
      liveHostRequests,
      coinPurchases,
      liveGifts,
      payments,
      manualPayments,
      groups,
      calls,
      reports,
      auditLogs,
    ] = await Promise.all([
      want("auth")
        ? this.db.user.findMany({
            ...(userFilter ? { where: { id: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: { externalIdentities: { select: { provider: true } } },
          })
        : Promise.resolve([]),
      want("organisers")
        ? this.db.organiserApplication.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              user: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("events")
        ? this.db.event.findMany({
            ...(userFilter ? { where: { posterId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              poster: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("bookings")
        ? this.db.ticketOrder.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              event: { select: { title: true } },
              user: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("checkins")
        ? this.db.ticketCheckInLog.findMany({
            ...(userFilter ? { where: { actorUserId: userFilter } } : {}),
            orderBy: { scannedAt: "desc" },
            take: takeEach,
            include: {
              event: { select: { title: true } },
              gate: { select: { name: true } },
            },
          })
        : Promise.resolve([]),
      want("stories")
        ? this.db.status.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              user: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("live")
        ? this.db.liveHostRequest.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              user: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("live")
        ? this.db.liveCoinPurchaseIntent.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              user: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("live")
        ? this.db.liveGiftDistribution.findMany({
            ...(userFilter ? { where: { senderId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
          })
        : Promise.resolve([]),
      want("payments")
        ? this.db.paymentIntent.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              user: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("payments")
        ? this.db.manualPaymentSubmission.findMany({
            ...(userFilter ? { where: { userId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
          })
        : Promise.resolve([]),
      want("chat")
        ? this.db.conversation.findMany({
            where: {
              type: "GROUP",
              ...(userFilter ? { createdBy: userFilter } : {}),
            },
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              creator: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("chat")
        ? this.db.call.findMany({
            ...(userFilter ? { where: { callerId: userFilter } } : {}),
            orderBy: { startedAt: "desc" },
            take: takeEach,
            include: {
              caller: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
              conversation: { select: { title: true, type: true } },
            },
          })
        : Promise.resolve([]),
      want("reports")
        ? this.db.eventReport.findMany({
            ...(userFilter ? { where: { reporterId: userFilter } } : {}),
            orderBy: { createdAt: "desc" },
            take: takeEach,
            include: {
              event: { select: { title: true } },
              reporter: {
                select: {
                  displayName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      want("admin")
        ? this.db.auditLog.findMany({
            ...(userFilter
              ? { where: { OR: [{ actorId: userFilter }, { subjectId: userFilter }] } }
              : {}),
            orderBy: { id: "desc" },
            take: takeEach,
          })
        : Promise.resolve([]),
    ]);

    const items: PlatformActivityItem[] = [];

    for (const u of users) {
      const via =
        u.externalIdentities.length > 0
          ? u.externalIdentities.map((e) => e.provider).join(", ")
          : u.email
            ? "email"
            : "phone";
      items.push({
        id: `reg-${u.id}`,
        at: u.createdAt.toISOString(),
        category: "auth",
        action: "User registered",
        actorId: u.id,
        actorName: userLabel(u),
        actorRole: u.role === "ADMIN" ? "admin" : u.accountType.toLowerCase(),
        target: u.email ?? u.phone ?? u.id,
        detail: `Signed up via ${via} · ${u.accountType === "POSTER" ? (u.posterKind === "INDIVIDUAL" ? "Individual Host" : "Business Organiser") : u.accountType}`,
        status: u.status,
      });
    }

    for (const app of applications) {
      items.push({
        id: `orgapp-${app.id}`,
        at: app.createdAt.toISOString(),
        category: "organisers",
        action: "Organiser application submitted",
        actorId: app.userId,
        actorName: userLabel(app.user),
        actorRole: "applicant",
        target: app.name,
        detail: `${app.location} · ${app.activities.slice(0, 80)}`,
        status: app.status,
      });
    }

    for (const ev of events) {
      items.push({
        id: `evt-${ev.eventId}`,
        at: ev.createdAt.toISOString(),
        category: "events",
        action: "Event created",
        actorId: ev.posterId,
        actorName: userLabel(ev.poster),
        actorRole: "organiser",
        target: ev.title,
        detail: `${ev.location} · ${ev.startDate.toISOString().slice(0, 10)}`,
        status: ev.status,
      });
    }

    for (const order of orders) {
      items.push({
        id: `ord-${order.id}`,
        at: order.createdAt.toISOString(),
        category: "bookings",
        action: "Ticket order placed",
        actorId: order.userId,
        actorName: userLabel(order.user),
        actorRole: "customer",
        target: `${order.event.title} (${order.orderCode})`,
        detail: `${order.quantity}× ${order.tierName} · ${order.totalPriceMinor.toString()} ${order.currency}`,
        status: order.status,
      });
    }

    for (const log of checkIns) {
      items.push({
        id: `scan-${log.id}`,
        at: log.scannedAt.toISOString(),
        category: "checkins",
        action: `Gate scan (${log.action})`,
        actorId: log.actorUserId,
        actorName: log.staffName ?? log.staffEmail ?? "Gate scanner",
        actorRole: "scanner_staff",
        target: `${log.event.title}${log.ticketCode ? ` · ${log.ticketCode}` : ""}`,
        detail: log.gate ? `Gate ${log.gate.name}` : "Main gate",
        status: log.action,
      });
    }

    for (const st of stories) {
      items.push({
        id: `story-${st.id}`,
        at: st.createdAt.toISOString(),
        category: "stories",
        action: `Story posted (${st.mediaType})`,
        actorId: st.userId,
        actorName: userLabel(st.user),
        actorRole: "organiser",
        target: st.caption?.slice(0, 60) || `${st.mediaType} story`,
        detail: `Expires ${st.expiresAt.toISOString().slice(0, 16).replace("T", " ")}`,
      });
    }

    for (const req of liveHostRequests) {
      items.push({
        id: `livehost-${req.id}`,
        at: req.createdAt.toISOString(),
        category: "live",
        action: "Go-live host request",
        actorId: req.userId,
        actorName: userLabel(req.user),
        actorRole: "user",
        target: "Live streaming access",
        detail: req.reason.slice(0, 100),
        status: req.status,
      });
    }

    for (const purchase of coinPurchases) {
      items.push({
        id: `coin-${purchase.id}`,
        at: purchase.createdAt.toISOString(),
        category: "live",
        action: "Live coin purchase",
        actorId: purchase.userId,
        actorName: userLabel(purchase.user),
        actorRole: "user",
        target: `${purchase.coins} coins`,
        detail: `${purchase.amountMinor.toString()} ${purchase.currency}`,
        status: purchase.status,
      });
    }

    for (const gift of liveGifts) {
      items.push({
        id: `gift-${gift.id}`,
        at: gift.createdAt.toISOString(),
        category: "live",
        action: "Live virtual gift sent",
        actorId: gift.senderId,
        actorName: gift.senderId.slice(0, 8),
        actorRole: "viewer",
        target: gift.liveRoomId,
        detail: `${gift.coinCost} coins · ${gift.totalAmountMinor.toString()} ${gift.currency}`,
      });
    }

    for (const pay of payments) {
      items.push({
        id: `pay-${pay.id}`,
        at: pay.createdAt.toISOString(),
        category: "payments",
        action: `Payment (${pay.purpose})`,
        actorId: pay.userId,
        actorName: userLabel(pay.user),
        actorRole: "user",
        target: pay.reference,
        detail: `${pay.amountMinor.toString()} ${pay.currency} via ${pay.paymentMethod}`,
        status: pay.status,
      });
    }

    for (const mp of manualPayments) {
      items.push({
        id: `mpay-${mp.id}`,
        at: mp.createdAt.toISOString(),
        category: "payments",
        action: `Manual payment (${mp.platform})`,
        actorId: mp.userId,
        actorName: mp.userId.slice(0, 8),
        actorRole: "user",
        target: mp.reference,
        detail: `${mp.amountMinor.toString()} ${mp.currency}`,
        status: mp.status,
      });
    }

    for (const grp of groups) {
      items.push({
        id: `grp-${grp.id}`,
        at: grp.createdAt.toISOString(),
        category: "chat",
        action: "Chat group created",
        actorId: grp.createdBy,
        actorName: userLabel(grp.creator),
        actorRole: "user",
        target: grp.title ?? "Untitled group",
        detail: grp.isPublic ? "Public group" : "Private group",
        status: grp.status,
      });
    }

    for (const call of calls) {
      items.push({
        id: `call-${call.id}`,
        at: call.startedAt.toISOString(),
        category: "chat",
        action: `${call.type} call started`,
        actorId: call.callerId,
        actorName: userLabel(call.caller),
        actorRole: "user",
        target:
          call.conversation.title ??
          (call.conversation.type === "DIRECT" ? "Direct chat" : "Group"),
        detail: `Call status: ${call.status}`,
        status: call.status,
      });
    }

    for (const rep of reports) {
      items.push({
        id: `rep-${rep.id}`,
        at: rep.createdAt.toISOString(),
        category: "reports",
        action: "Event reported",
        actorId: rep.reporterId,
        actorName: userLabel(rep.reporter),
        actorRole: "user",
        target: rep.event.title,
        detail: rep.reason,
        status: rep.status,
      });
    }

    for (const log of auditLogs) {
      items.push({
        id: `audit-${log.id.toString()}`,
        at: log.createdAt.toISOString(),
        category: "admin",
        action: log.action,
        actorId: log.actorId,
        actorName: log.actorRole === "admin" ? "Administrator" : log.actorRole,
        actorRole: log.actorRole,
        target: `${log.subjectType}${log.subjectId ? ` · ${log.subjectId.slice(0, 8)}` : ""}`,
        detail: "Recorded audit action",
      });
    }

    const needle = filters.search?.trim().toLowerCase();
    const filtered = needle
      ? items.filter((item) =>
          [item.action, item.actorName, item.target, item.detail, item.status]
            .filter(Boolean)
            .some((v) => v!.toLowerCase().includes(needle)),
        )
      : items;

    filtered.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return filtered.slice(0, limit);
  }

  async getModerationSummary(limit = 200) {
    const [blocks, blockCounts, supportTickets] = await Promise.all([
      this.db.userBlock.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          blocker: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
            },
          },
          blocked: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              status: true,
            },
          },
        },
      }),
      this.db.userBlock.groupBy({
        by: ["blockedId"],
        _count: { _all: true },
      }),
      this.db.supportReport.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              displayName: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
            },
          },
        },
      }),
    ]);

    const blockedCountMap = new Map(
      blockCounts.map((row) => [row.blockedId, row._count._all]),
    );

    return {
      blocks: blocks.map((b) => ({
        id: b.id,
        blockerId: b.blockerId,
        blockerName: userLabel(b.blocker),
        blockedId: b.blockedId,
        blockedName: userLabel(b.blocked),
        blockedEmail: b.blocked.email,
        blockedPhone: b.blocked.phone,
        blockedUserStatus: b.blocked.status,
        blockedByCount: blockedCountMap.get(b.blockedId) ?? 1,
        createdAt: b.createdAt.toISOString(),
      })),
      supportTickets: supportTickets.map((t) => ({
        id: t.id,
        userId: t.userId,
        userName: userLabel(t.user),
        contactEmail: t.contactEmail,
        category: t.category,
        description: t.description,
        reference: t.reference,
        status: t.status,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      })),
    };
  }

  async updateSupportReportStatus(
    id: string,
    status: "OPEN" | "IN_PROGRESS" | "RESOLVED",
    actorId: string,
    reason?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.supportReport.findUnique({ where: { id } });
      if (!existing) throw AppError.notFound("Support report");

      const updated = await tx.supportReport.update({
        where: { id },
        data: { status },
      });

      await tx.auditLog.create({
        data: {
          actorId,
          actorRole: "admin",
          action: "eventis.admin.support_status",
          subjectType: "SupportReport",
          subjectId: id,
          changes: {
            from: existing.status,
            to: status,
            ...(reason?.trim() ? { reason: reason.trim() } : {}),
          },
        },
      });

      return { id: updated.id, status: updated.status };
    });
  }
}
