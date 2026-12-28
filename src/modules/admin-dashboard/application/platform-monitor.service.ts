import { Injectable } from "@nestjs/common";
import type {
  AccountType,
  EventStatus,
  OrganisationVerificationStatus,
  PosterKind,
  UserRole,
} from "@prisma/client";

import { TicketCheckoutService } from "../../ticketing/index.js";
import {
  PlatformMonitorRepository,
  type ActivityCategory,
} from "../infrastructure/platform-monitor.repository.js";

@Injectable()
export class PlatformMonitorService {
  constructor(
    private readonly repo: PlatformMonitorRepository,
    private readonly ticketCheckout: TicketCheckoutService,
  ) {}

  listEnrichedUsers() {
    return this.repo.listEnrichedUsers();
  }

  getUserOverview(userId: string) {
    return this.repo.getUserOverview(userId);
  }

  updateUserRole(
    userId: string,
    actorId: string,
    input: {
      accountType?: AccountType | undefined;
      posterKind?: PosterKind | undefined;
      role?: UserRole | undefined;
    },
    actorUnrestricted: boolean,
  ) {
    return this.repo.updateUserRole(userId, actorId, input, actorUnrestricted);
  }

  revokeUserSessions(userId: string, actorId: string) {
    return this.repo.revokeUserSessions(userId, actorId);
  }

  listOrganisations() {
    return this.repo.listOrganisations();
  }

  setOrganisationVerification(
    orgId: string,
    verificationStatus: OrganisationVerificationStatus,
    actorId: string,
    reason?: string,
  ) {
    return this.repo.setOrganisationVerification(
      orgId,
      verificationStatus,
      actorId,
      reason,
    );
  }

  updateEventStatus(
    eventId: string,
    status: EventStatus,
    actorId: string,
    reason: string,
  ) {
    return this.repo.updateEventStatus(eventId, status, actorId, reason);
  }

  deleteEvent(eventId: string, actorId: string, reason: string) {
    return this.repo.deleteEvent(eventId, actorId, reason);
  }

  listEventComments(eventId: string) {
    return this.repo.listEventComments(eventId);
  }

  getEventInsights(eventId: string) {
    return this.repo.getEventInsights(eventId);
  }

  deleteEventComment(
    eventId: string,
    commentId: string,
    actorId: string,
    reason: string,
  ) {
    return this.repo.deleteEventComment(eventId, commentId, actorId, reason);
  }

  listBookings(limit?: number) {
    return this.repo.listBookings(limit);
  }

  refundBooking(orderId: string, actorId: string, reason: string) {
    return this.repo.refundBooking(orderId, actorId, reason);
  }

  async resendBookingTickets(
    orderId: string,
    actorId: string,
    email?: string | undefined,
  ) {
    const result = await this.ticketCheckout.resendOrderTicketsByAdmin(orderId, email);
    await this.repo.recordBookingTicketsResent({
      orderId: result.orderId,
      orderCode: result.orderCode,
      actorId,
      sentTo: result.sentTo,
      passCount: result.passCount,
    });
    return result;
  }

  listStories(includeExpired?: boolean, limit?: number) {
    return this.repo.listStories(includeExpired, limit);
  }

  getStoryInsights(storyId: string) {
    return this.repo.getStoryInsights(storyId);
  }

  deleteStory(storyId: string, actorId: string, reason: string) {
    return this.repo.deleteStory(storyId, actorId, reason);
  }

  listChatExtras(limit?: number) {
    return this.repo.listChatExtras(limit);
  }

  listPlatformActivity(filters: {
    category?: ActivityCategory | undefined;
    userId?: string | undefined;
    search?: string | undefined;
    limit?: number | undefined;
  }) {
    return this.repo.listPlatformActivity(filters);
  }

  getModerationSummary(limit?: number) {
    return this.repo.getModerationSummary(limit);
  }

  updateSupportReportStatus(
    id: string,
    status: "OPEN" | "IN_PROGRESS" | "RESOLVED",
    actorId: string,
    reason?: string,
  ) {
    return this.repo.updateSupportReportStatus(id, status, actorId, reason);
  }
}
