import { z } from "zod";

import type { GateScanMode } from "../../domain/gate-checkin.js";
import type { ScannerStaffStatus } from "../../domain/scanner-staff.js";

export const createScannerStaffDto = z
  .object({
    email: z.string().trim().email().max(255),
    name: z.string().trim().min(1).max(120).optional(),
    event_ids: z.array(z.string().uuid()).max(100).optional(),
    eventIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .transform((b) => ({
    email: b.email.toLowerCase(),
    name: b.name,
    eventIds: b.event_ids ?? b.eventIds ?? [],
  }));

export type CreateScannerStaffDto = z.infer<typeof createScannerStaffDto>;

const statusSchema = z
  .enum(["INVITED", "ACTIVE", "INACTIVE", "invited", "active", "inactive"])
  .transform((v): ScannerStaffStatus => v.toUpperCase() as ScannerStaffStatus);

export const updateScannerStaffDto = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    status: statusSchema.optional(),
    event_ids: z.array(z.string().uuid()).max(100).optional(),
    eventIds: z.array(z.string().uuid()).max(100).optional(),
  })
  .transform((b) => ({
    name: b.name,
    status: b.status,
    eventIds: b.event_ids ?? b.eventIds,
  }));

export type UpdateScannerStaffDto = z.infer<typeof updateScannerStaffDto>;

export const acceptStaffInviteDto = z
  .object({
    token: z.string().trim().min(16).max(200),
    password: z.string().min(8).max(200),
  });

export type AcceptStaffInviteDto = z.infer<typeof acceptStaffInviteDto>;

export const scannerStaffLoginDto = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(200),
});

export type ScannerStaffLoginDto = z.infer<typeof scannerStaffLoginDto>;

const modeSchema = z
  .enum(["CHECK_IN", "CHECK_OUT", "check_in", "check_out"])
  .default("CHECK_IN")
  .transform((v): GateScanMode =>
    v.toUpperCase() === "CHECK_OUT" ? "CHECK_OUT" : "CHECK_IN",
  );

export const scannerVerifyTicketDto = z
  .object({
    event_id: z.string().uuid().optional(),
    eventId: z.string().uuid().optional(),
    qr_payload: z.string().trim().min(1).max(2000).optional(),
    qrPayload: z.string().trim().min(1).max(2000).optional(),
    ticket_code: z.string().trim().min(1).max(80).optional(),
    ticketCode: z.string().trim().min(1).max(80).optional(),
    gate_id: z.string().uuid().nullable().optional(),
    gateId: z.string().uuid().nullable().optional(),
    mode: modeSchema,
    client_scan_id: z.string().trim().min(1).max(80).optional(),
    clientScanId: z.string().trim().min(1).max(80).optional(),
  })
  .transform((b) => ({
    eventId: b.event_id ?? b.eventId ?? "",
    rawQrOrCode:
      b.qr_payload ?? b.qrPayload ?? b.ticket_code ?? b.ticketCode ?? "",
    gateId: b.gate_id ?? b.gateId ?? null,
    mode: b.mode,
    clientScanId: b.client_scan_id ?? b.clientScanId,
  }))
  .refine((b) => b.eventId.length > 0, {
    message: "event_id is required",
    path: ["event_id"],
  })
  .refine((b) => b.rawQrOrCode.length > 0, {
    message: "qr_payload or ticket_code is required",
    path: ["qr_payload"],
  });

export type ScannerVerifyTicketDto = z.infer<typeof scannerVerifyTicketDto>;
