import { z } from "zod";

import {
  DEFAULT_INVITE_MAX_DEVICES,
  MAX_BULK_GATES_BATCH,
  type EventGateStatus,
  type GateScanMode,
} from "../../domain/gate-checkin.js";

const gateStatusSchema = z
  .enum(["OPEN", "PAUSED", "CLOSED", "open", "paused", "closed"])
  .transform((v): EventGateStatus => v.toUpperCase() as EventGateStatus);

const gateScanModeSchema = z
  .enum(["CHECK_IN", "CHECK_OUT", "check_in", "check_out", "in", "out"])
  .default("CHECK_IN")
  .transform((v): GateScanMode => {
    const upper = v.toUpperCase();
    return upper === "CHECK_OUT" || upper === "OUT" ? "CHECK_OUT" : "CHECK_IN";
  });

export const createGateDto = z
  .object({
    name: z.string().trim().min(1).max(80),
    code: z.string().trim().min(1).max(24).optional(),
    zone_label: z.string().trim().max(60).nullable().optional(),
    zoneLabel: z.string().trim().max(60).nullable().optional(),
    allowed_tier_ids: z.array(z.string().uuid()).max(30).optional(),
    allowedTierIds: z.array(z.string().uuid()).max(30).optional(),
    allow_reentry: z.boolean().optional(),
    allowReentry: z.boolean().optional(),
    status: gateStatusSchema.optional(),
  })
  .transform((b) => ({
    name: b.name,
    code: b.code,
    zoneLabel: b.zone_label ?? b.zoneLabel ?? null,
    allowedTierIds: b.allowed_tier_ids ?? b.allowedTierIds ?? [],
    allowReentry: b.allow_reentry ?? b.allowReentry ?? false,
    status: b.status ?? ("OPEN" as EventGateStatus),
  }));

export type CreateGateDto = z.infer<typeof createGateDto>;

export const bulkCreateGatesDto = z
  .object({
    prefix: z.string().trim().min(1).max(40).default("Gate"),
    start_number: z.number().int().min(1).max(999).optional(),
    startNumber: z.number().int().min(1).max(999).optional(),
    count: z.number().int().min(1).max(MAX_BULK_GATES_BATCH),
    zone_label: z.string().trim().max(60).nullable().optional(),
    zoneLabel: z.string().trim().max(60).nullable().optional(),
    allowed_tier_ids: z.array(z.string().uuid()).max(30).optional(),
    allowedTierIds: z.array(z.string().uuid()).max(30).optional(),
    allow_reentry: z.boolean().optional(),
    allowReentry: z.boolean().optional(),
  })
  .transform((b) => ({
    prefix: b.prefix,
    startNumber: b.start_number ?? b.startNumber ?? 1,
    count: b.count,
    zoneLabel: b.zone_label ?? b.zoneLabel ?? null,
    allowedTierIds: b.allowed_tier_ids ?? b.allowedTierIds ?? [],
    allowReentry: b.allow_reentry ?? b.allowReentry ?? false,
  }));

export type BulkCreateGatesDto = z.infer<typeof bulkCreateGatesDto>;

export const updateGateDto = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    code: z.string().trim().min(1).max(24).optional(),
    zone_label: z.string().trim().max(60).nullable().optional(),
    zoneLabel: z.string().trim().max(60).nullable().optional(),
    allowed_tier_ids: z.array(z.string().uuid()).max(30).optional(),
    allowedTierIds: z.array(z.string().uuid()).max(30).optional(),
    allow_reentry: z.boolean().optional(),
    allowReentry: z.boolean().optional(),
    status: gateStatusSchema.optional(),
    position: z.number().int().min(0).max(500).optional(),
  })
  .transform((b) => ({
    name: b.name,
    code: b.code,
    zoneLabel:
      b.zone_label !== undefined
        ? b.zone_label
        : b.zoneLabel !== undefined
          ? b.zoneLabel
          : undefined,
    allowedTierIds: b.allowed_tier_ids ?? b.allowedTierIds,
    allowReentry: b.allow_reentry ?? b.allowReentry,
    status: b.status,
    position: b.position,
  }));

export type UpdateGateDto = z.infer<typeof updateGateDto>;

export const createGateInviteDto = z
  .object({
    label: z.string().trim().min(1).max(100).default("Door Staff"),
    gate_id: z.string().uuid().nullable().optional(),
    gateId: z.string().uuid().nullable().optional(),
    allowed_gate_ids: z.array(z.string().uuid()).max(150).optional(),
    allowedGateIds: z.array(z.string().uuid()).max(150).optional(),
    max_devices: z.number().int().min(1).max(200).optional(),
    maxDevices: z.number().int().min(1).max(200).optional(),
    expires_in_hours: z.number().int().min(1).max(168).optional(),
    expiresInHours: z.number().int().min(1).max(168).optional(),
  })
  .transform((b) => ({
    label: b.label,
    gateId: b.gate_id ?? b.gateId ?? null,
    allowedGateIds: b.allowed_gate_ids ?? b.allowedGateIds ?? [],
    maxDevices: b.max_devices ?? b.maxDevices ?? DEFAULT_INVITE_MAX_DEVICES,
    expiresInHours: b.expires_in_hours ?? b.expiresInHours,
  }));

export type CreateGateInviteDto = z.infer<typeof createGateInviteDto>;

export const joinGateScannerDto = z
  .object({
    invite_code: z.string().trim().min(4).max(200).optional(),
    inviteCode: z.string().trim().min(4).max(200).optional(),
    code: z.string().trim().min(4).max(200).optional(),
    staff_name: z.string().trim().min(1).max(80).optional(),
    staffName: z.string().trim().min(1).max(80).optional(),
    device_label: z.string().trim().max(120).nullable().optional(),
    deviceLabel: z.string().trim().max(120).nullable().optional(),
    gate_id: z.string().uuid().optional(),
    gateId: z.string().uuid().optional(),
  })
  .transform((b) => ({
    inviteCode: b.invite_code ?? b.inviteCode ?? b.code ?? "",
    staffName: b.staff_name ?? b.staffName ?? "Door Usher",
    deviceLabel: b.device_label ?? b.deviceLabel ?? null,
    preferredGateId: b.gate_id ?? b.gateId,
  }))
  .refine((b) => b.inviteCode.length >= 4, {
    message: "invite_code is required",
    path: ["invite_code"],
  });

export type JoinGateScannerDto = z.infer<typeof joinGateScannerDto>;

export const switchScannerGateDto = z
  .object({
    gate_id: z.string().uuid().nullable().optional(),
    gateId: z.string().uuid().nullable().optional(),
  })
  .transform((b) => ({
    gateId: b.gate_id ?? b.gateId ?? null,
  }));

export type SwitchScannerGateDto = z.infer<typeof switchScannerGateDto>;

export const gateScanDto = z
  .object({
    qr_payload: z.string().trim().min(1).max(2000).optional(),
    qrPayload: z.string().trim().min(1).max(2000).optional(),
    ticket_code: z.string().trim().min(1).max(80).optional(),
    ticketCode: z.string().trim().min(1).max(80).optional(),
    gate_id: z.string().uuid().nullable().optional(),
    gateId: z.string().uuid().nullable().optional(),
    mode: gateScanModeSchema,
    client_scan_id: z.string().trim().min(1).max(80).optional(),
    clientScanId: z.string().trim().min(1).max(80).optional(),
    scanned_at: z.coerce.date().optional(),
    scannedAt: z.coerce.date().optional(),
  })
  .transform((b) => ({
    rawQrOrCode:
      b.qr_payload ?? b.qrPayload ?? b.ticket_code ?? b.ticketCode ?? "",
    gateId: b.gate_id ?? b.gateId ?? undefined,
    mode: b.mode,
    clientScanId: b.client_scan_id ?? b.clientScanId,
    scannedAt: b.scanned_at ?? b.scannedAt,
  }))
  .refine((b) => b.rawQrOrCode.length > 0, {
    message: "qr_payload or ticket_code is required",
    path: ["qr_payload"],
  });

export type GateScanDto = z.infer<typeof gateScanDto>;

export const syncOfflineScansDto = z.object({
  scans: z.array(gateScanDto).min(1).max(200),
});

export type SyncOfflineScansDto = z.infer<typeof syncOfflineScansDto>;
