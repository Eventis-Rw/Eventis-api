import { z } from "zod";

export const groupCallTokenSchema = z.object({
  roomName: z
    .string()
    .min(6)
    .max(96)
    .regex(/^[A-Za-z0-9-]+$/)
    .refine(
      (name) => !name.toLowerCase().startsWith("eventis-live-"),
      "Broadcast rooms cannot be used for group calls",
    ),
  conversationId: z.string().uuid().optional(),
});
