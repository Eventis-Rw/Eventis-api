import type { LiveHostRequestStatus } from "./live-eligibility.js";

/** Plain, Prisma-free shape of a host request row, for use above the infrastructure layer. */
export interface LiveHostRequestRecord {
  readonly id: string;
  readonly userId: string;
  readonly reason: string;
  readonly status: LiveHostRequestStatus;
  readonly adminNote: string | null;
  readonly reviewedById: string | null;
  readonly reviewedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Plain, Prisma-free shape of the user fields host-access needs to render. */
export interface HostRequestUserRecord {
  readonly id: string;
  readonly displayName: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}
