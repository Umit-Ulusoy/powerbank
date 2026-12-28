
type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === "object";
}

/**
 * Checks whether an error is a Prisma unique constraint violation.
 */
export function isPrismaUniqueConstraintError(
  error: unknown,
): boolean {
  return isRecord(error) && error.code === "P2002";
}

/**
 * Checks whether a Prisma unique constraint violation
 * originates from the customer_contacts table.
 */
export function isCustomerContactUniqueConstraintError(
  error: unknown,
): boolean {
  if (!isPrismaUniqueConstraintError(error) || !isRecord(error)) {
    return false;
  }

  const meta = error.meta;

  if (!isRecord(meta)) {
    return false;
  }

  const driverAdapterError = meta.driverAdapterError;

  if (!isRecord(driverAdapterError)) {
    return false;
  }

  const cause = driverAdapterError.cause;

  if (!isRecord(cause)) {
    return false;
  }

  return (
    cause.kind === "UniqueConstraintViolation" &&
    cause.table === "customer_contacts"
  );
}
