import type { CustomerStatus } from "@/generated/prisma/client.js";

export const CUSTOMER_STATUS_TRANSITIONS: Record<
  CustomerStatus,
  readonly CustomerStatus[]
> = {
  PENDING_VERIFICATION: ["ACTIVE", "CLOSED"],
  ACTIVE: ["SUSPENDED", "CLOSED"],
  SUSPENDED: ["ACTIVE", "CLOSED"],
  CLOSED: [],
};