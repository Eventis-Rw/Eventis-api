/**
 * MAPPERS LAYER — Pure domain-to-wire serializers for Multi-Gate Door Check-In.
 * Zero database or framework imports.
 */

import {
  buildGateInviteQrPayload,
  type EventGate,
  type EventGateInvite,
  type EventGateScannerSession,
  type EventGateTelemetry,
  type GateTelemetryItem,
  type SuggestedGateRef,
  type TicketCheckInLogEntry,
} from "../domain/gate-checkin.js";

export function toEventGateWire(gate: EventGate) {
  return {
    id: gate.id,
    event_id: gate.eventId,
    name: gate.name,
    code: gate.code,
    zone_label: gate.zoneLabel,
    allowed_tier_ids: [...gate.allowedTierIds],
    allow_reentry: gate.allowReentry,
    status: gate.status.toLowerCase(),
    position: gate.position,
    created_at: gate.createdAt.toISOString(),
    updated_at: gate.updatedAt.toISOString(),
  };
}

export function toEventGateInviteWire(invite: EventGateInvite) {
  return {
    id: invite.id,
    event_id: invite.eventId,
    gate_id: invite.gateId,
    allowed_gate_ids: [...invite.allowedGateIds],
    label: invite.label,
    invite_code: invite.inviteCode,
    qr_payload: buildGateInviteQrPayload(invite.inviteCode),
    max_devices: invite.maxDevices,
    claimed_count: invite.claimedCount,
    expires_at: invite.expiresAt.toISOString(),
    revoked_at: invite.revokedAt?.toISOString() ?? null,
    created_at: invite.createdAt.toISOString(),
  };
}

export function toScannerSessionWire(session: EventGateScannerSession) {
  return {
    id: session.id,
    event_id: session.eventId,
    invite_id: session.inviteId,
    gate_id: session.gateId,
    staff_name: session.staffName,
    device_label: session.deviceLabel,
    user_id: session.userId,
    scans_count: session.scansCount,
    last_seen_at: session.lastSeenAt?.toISOString() ?? null,
    expires_at: session.expiresAt.toISOString(),
    revoked_at: session.revokedAt?.toISOString() ?? null,
    created_at: session.createdAt.toISOString(),
  };
}

export function toSuggestedGateWire(gate: SuggestedGateRef) {
  return {
    id: gate.id,
    name: gate.name,
    code: gate.code,
    zone_label: gate.zoneLabel,
  };
}

export function toCheckInLogWire(log: TicketCheckInLogEntry) {
  return {
    id: log.id,
    event_id: log.eventId,
    pass_id: log.passId,
    gate_id: log.gateId,
    scanner_session_id: log.scannerSessionId,
    staff_name: log.staffName,
    action: log.action.toLowerCase(),
    ticket_code: log.ticketCode,
    synced_from_offline: log.syncedFromOffline,
    scanned_at: log.scannedAt.toISOString(),
  };
}

export function toGateTelemetryItemWire(item: GateTelemetryItem) {
  return {
    gate: toEventGateWire(item.gate),
    checked_in_count: item.checkedInCount,
    checked_out_count: item.checkedOutCount,
    currently_inside_count: item.currentlyInsideCount,
    duplicate_attempts: item.duplicateAttempts,
    wrong_gate_attempts: item.wrongGateAttempts,
    active_staff_count: item.activeStaffCount,
    last_scan_at: item.lastScanAt?.toISOString() ?? null,
  };
}

export function toEventGateTelemetryWire(telemetry: EventGateTelemetry) {
  return {
    event_id: telemetry.eventId,
    total_issued: telemetry.totalIssued,
    total_checked_in: telemetry.totalCheckedIn,
    total_currently_inside: telemetry.totalCurrentlyInside,
    total_duplicate_attempts: telemetry.totalDuplicateAttempts,
    total_wrong_gate_attempts: telemetry.totalWrongGateAttempts,
    active_staff_count: telemetry.activeStaffCount,
    gates: telemetry.gates.map(toGateTelemetryItemWire),
    recent_alerts: telemetry.recentAlerts.map(toCheckInLogWire),
  };
}
