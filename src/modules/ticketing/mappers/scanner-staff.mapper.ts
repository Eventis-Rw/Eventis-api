/**
 * MAPPERS LAYER — Pure serializers for Email-Based Scanner Staff & Organizer Check-In Dashboard.
 *
 * Notice strict RBAC serialization: scanner endpoints NEVER expose full attendee
 * lists, revenue, refunds, or other staff records — only minimal ticket details
 * for the ticket physically presented to the scanner.
 */

import type {
  EventScannerAssignment,
  EventScannerStaffWithStats,
  OrganiserCheckInActivityRow,
  OrganiserCheckInAttendeeRow,
  OrganiserCheckInDashboard,
  OrganiserStaffPerformanceRow,
} from "../domain/scanner-staff.js";

export function toScannerAssignmentWire(a: EventScannerAssignment) {
  return {
    id: a.id,
    event_id: a.eventId,
    event_title: a.eventTitle,
    event_start_date: a.eventStartDate.toISOString().slice(0, 10),
    event_time: a.eventTime,
    event_location: a.eventLocation,
    event_cover_image: a.eventCoverImage,
    gate_id: a.gateId,
    is_active: a.isActive,
    created_at: a.createdAt.toISOString(),
  };
}

export function toScannerStaffWire(staff: EventScannerStaffWithStats) {
  return {
    id: staff.id,
    organiser_id: staff.organiserId,
    user_id: staff.userId,
    email: staff.email,
    name: staff.name,
    role: staff.role,
    status: staff.status.toLowerCase(),
    has_password: staff.hasPassword,
    is_existing_eventis_user: Boolean(staff.userId),
    invite_expires_at: staff.inviteExpiresAt?.toISOString() ?? null,
    last_login_at: staff.lastLoginAt?.toISOString() ?? null,
    total_scans_count: staff.totalScansCount,
    assignments: staff.assignments.map(toScannerAssignmentWire),
    created_at: staff.createdAt.toISOString(),
    updated_at: staff.updatedAt.toISOString(),
  };
}

/** Restricted profile returned to the scanner staff themselves (no organiser internals). */
export function toScannerSelfProfileWire(staff: EventScannerStaffWithStats) {
  return {
    id: staff.id,
    email: staff.email,
    name: staff.name,
    role: staff.role,
    status: staff.status.toLowerCase(),
    assigned_events: staff.assignments
      .filter((a) => a.isActive)
      .map(toScannerAssignmentWire),
  };
}

export function toOrganiserAttendeeWire(row: OrganiserCheckInAttendeeRow) {
  return {
    pass_id: row.passId,
    order_id: row.orderId,
    order_code: row.orderCode,
    attendee_id: row.attendeeId,
    attendee_name: row.attendeeName,
    attendee_email: row.attendeeEmail,
    ticket_code: row.ticketCode,
    tier_name: row.tierName,
    table_label: row.tableLabel,
    unit_price_minor: row.unitPriceMinor.toString(10),
    currency: row.currency,
    payment_method: row.paymentMethod.toLowerCase(),
    payment_status: row.paymentStatus,
    ticket_status: row.ticketStatus,
    checked_in: row.checkedIn,
    checked_in_at: row.checkedInAt?.toISOString() ?? null,
    checked_in_by_name: row.checkedInByName,
    checked_in_by_email: row.checkedInByEmail,
    gate_name: row.gateName,
    purchased_at: row.purchasedAt.toISOString(),
  };
}

export function toOrganiserStaffPerfWire(row: OrganiserStaffPerformanceRow) {
  return {
    staff_id: row.staffId,
    staff_name: row.staffName,
    staff_email: row.staffEmail,
    successful_check_ins: row.successfulCheckIns,
    rejected_attempts: row.rejectedAttempts,
    last_scan_at: row.lastScanAt?.toISOString() ?? null,
  };
}

export function toOrganiserActivityWire(row: OrganiserCheckInActivityRow) {
  return {
    id: row.id,
    event_id: row.eventId,
    pass_id: row.passId,
    ticket_code: row.ticketCode,
    attendee_id: row.attendeeId,
    attendee_name: row.attendeeName,
    staff_id: row.staffId,
    staff_user_id: row.staffUserId,
    staff_name: row.staffName,
    staff_email: row.staffEmail,
    gate_name: row.gateName,
    action: row.action.toLowerCase(),
    synced_from_offline: row.syncedFromOffline,
    scanned_at: row.scannedAt.toISOString(),
  };
}

export function toOrganiserCheckInDashboardWire(dash: OrganiserCheckInDashboard) {
  return {
    event_id: dash.eventId,
    event_title: dash.eventTitle,
    stats: {
      total_valid_sold: dash.stats.totalValidSold,
      total_checked_in: dash.stats.totalCheckedIn,
      total_not_checked_in: dash.stats.totalNotCheckedIn,
      total_cancelled: dash.stats.totalCancelled,
      total_refunded: dash.stats.totalRefunded,
      check_in_percentage: dash.stats.checkInPercentage,
    },
    attendees: dash.attendees.map(toOrganiserAttendeeWire),
    staff_performance: dash.staffPerformance.map(toOrganiserStaffPerfWire),
    activity: dash.activity.map(toOrganiserActivityWire),
  };
}
