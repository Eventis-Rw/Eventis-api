import { z } from "zod";

export const submitHostRequestDto = z.object({
  reason: z.string().trim().min(20).max(1000),
});
export type SubmitHostRequestDto = z.infer<typeof submitHostRequestDto>;

export const listHostRequestsAdminDto = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "REVOKED"]).optional(),
  q: z.string().trim().min(1).max(160).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListHostRequestsAdminDto = z.infer<typeof listHostRequestsAdminDto>;

export const reviewHostRequestDto = z.object({
  action: z.enum(["approve", "reject", "revoke"]),
  adminNote: z.string().trim().min(1).max(1000).optional(),
});
export type ReviewHostRequestDto = z.infer<typeof reviewHostRequestDto>;

export const idParamDto = z.object({ id: z.uuid() });
