
import { createHash } from "node:crypto";

import { Prisma } from "@/generated/prisma/client.js";
import { AppError } from "@errors/app-error.js";
import { prisma } from "@lib/prisma.js";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EXPIRED_KEY_RETRIES = 3;

type IdempotencyResponse = {
  statusCode: number;
  body: Prisma.InputJsonObject;
};

type ExecuteIdempotentlyOptions = {
  scope: string;
  idempotencyKey: string;
  payload: unknown;
  ttlMs?: number;
};

type IdempotentResult<T extends Prisma.InputJsonObject> = {
  statusCode: number;
  body: T;
  replayed: boolean;
};

type IdempotentOperation<T extends Prisma.InputJsonObject> = (
  tx: Prisma.TransactionClient,
) => Promise<IdempotencyResponse & { body: T }>;

/**
 * Thrown when an existing idempotency key is reused
 * with a different request payload.
 */
export class IdempotencyKeyReuseError extends AppError {
  constructor() {
    super(
      "The idempotency key has already been used with a different request.",
      409,
      "IDEMPOTENCY_KEY_REUSED",
    );
    this.name = "IdempotencyKeyReuseError";
  }
}

/**
 * Thrown when a committed idempotency record
 * is unexpectedly found in PROCESSING state.
 */
export class IdempotencyRequestInProgressError extends AppError {
  constructor() {
    super(
      "A request with this idempotency key is currently being processed.",
      409,
      "IDEMPOTENCY_REQUEST_IN_PROGRESS",
    );
    this.name = "IdempotencyRequestInProgressError";
  }
}

/**
 * Converts supported payload values into a deterministic representation.
 *
 * Object keys are sorted recursively.
 * Undefined object properties are omitted.
 * Unsupported values and circular references are rejected.
 */
function normalizePayload(
  value: unknown,
  ancestors = new WeakSet<object>(),
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Payload contains a non-finite number.");
    }

    return value;
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError("Payload contains an invalid date.");
    }

    return value.toISOString();
  }

  if (typeof value !== "object" || value === null) {
    throw new TypeError("Payload contains an unsupported value.");
  }

  if (ancestors.has(value)) {
    throw new TypeError("Payload contains a circular reference.");
  }

  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const normalizedArray: unknown[] = [];

      for (let index = 0; index < value.length; index++) {
        if (!(index in value)) {
          throw new TypeError("Payload contains a sparse array.");
        }

        normalizedArray.push(
          normalizePayload(value[index], ancestors),
        );
      }

      return normalizedArray;
    }

    const prototype = Object.getPrototypeOf(value);

    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Payload contains an unsupported object type.");
    }

    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new TypeError("Payload contains symbol properties.");
    }

    const object = value as Record<string, unknown>;
    const normalizedObject: Record<string, unknown> = Object.create(null);

    for (const key of Object.keys(object).sort()) {
      const item = object[key];

      if (item !== undefined) {
        normalizedObject[key] = normalizePayload(item, ancestors);
      }
    }

    return normalizedObject;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Creates a SHA-256 fingerprint from the normalized request payload.
 */
function createRequestFingerprint(payload: unknown): string {
  const normalizedPayload = normalizePayload(payload);
  const serializedPayload = JSON.stringify(normalizedPayload);

  if (serializedPayload === undefined) {
    throw new TypeError("Payload could not be serialized.");
  }

  return createHash("sha256")
    .update(serializedPayload)
    .digest("hex");
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

/**
 * Executes an operation exactly once for a given scope and idempotency key.
 *
 * The idempotency record, business operation and response are committed
 * within the same database transaction.
 */
export async function executeIdempotently<
  T extends Prisma.InputJsonObject,
>(
  options: ExecuteIdempotentlyOptions,
  operation: IdempotentOperation<T>,
): Promise<IdempotentResult<T>> {
  const {
    scope,
    idempotencyKey,
    payload,
    ttlMs = DEFAULT_TTL_MS,
  } = options;

  if (
    typeof scope !== "string" ||
    scope.trim().length === 0 ||
    scope.length > 200
  ) {
    throw new TypeError("Scope must contain between 1 and 200 characters.");
  }

  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > 255
  ) {
    throw new TypeError(
      "Idempotency key must contain between 1 and 255 characters.",
    );
  }

  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
    throw new TypeError("TTL must be a positive safe integer.");
  }

  const requestHash = createRequestFingerprint(payload);

  for (let attempt = 0; attempt < MAX_EXPIRED_KEY_RETRIES; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        // Remove an expired record before claiming the key again.
        await tx.idempotencyRecord.deleteMany({
          where: {
            scope,
            idempotencyKey,
            expiresAt: {
              lte: new Date(),
            },
          },
        });

        // Claim the idempotency key.
        await tx.idempotencyRecord.create({
          data: {
            scope,
            idempotencyKey,
            requestHash,
            status: "PROCESSING",
            expiresAt: new Date(8640000000000000),
          },
        });

        // Execute the actual business operation.
        const result = await operation(tx);

        if (
          !Number.isInteger(result.statusCode) ||
          result.statusCode < 100 ||
          result.statusCode > 599
        ) {
          throw new TypeError("Invalid HTTP response status code.");
        }

        // Start the TTL after the business operation completes.
        const completedAt = new Date();
        const expiresAt = new Date(completedAt.getTime() + ttlMs);

        // Persist the successful response.
        await tx.idempotencyRecord.update({
          where: {
            scope_idempotencyKey: {
              scope,
              idempotencyKey,
            },
          },
          data: {
            status: "COMPLETED",
            responseStatus: result.statusCode,
            responseBody: result.body,
            completedAt,
            expiresAt,
          },
        });

        return {
          statusCode: result.statusCode,
          body: result.body,
          replayed: false,
        };
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }

      // A concurrent request may have already claimed this key.
      const existingRecord = await prisma.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope,
            idempotencyKey,
          },
        },
      });

      // The unique constraint may have originated from the business operation.
      // In that case, the transaction rolled back and no idempotency record exists.
      if (!existingRecord) {
        throw error;
      }

      // The record expired before it could be replayed.
      // Retry the transaction.
      if (existingRecord.expiresAt <= new Date()) {
        continue;
      }

      // The same key cannot represent two different requests.
      if (existingRecord.requestHash !== requestHash) {
        throw new IdempotencyKeyReuseError();
      }

      if (
        existingRecord.status !== "COMPLETED" ||
        existingRecord.responseStatus === null ||
        existingRecord.responseBody === null
      ) {
        throw new IdempotencyRequestInProgressError();
      }

      return {
        statusCode: existingRecord.responseStatus,
        body: existingRecord.responseBody as T,
        replayed: true,
      };
    }
  }

  throw new Error(
    "Unable to claim the idempotency key after repeated expiration races.",
  );
}
