
import { Prisma } from "../generated/prisma/client.js";
import type { OutboxEvent } from "../generated/prisma/client.js";
import { getCorrelationId } from "../lib/request-context.js";
import { prisma } from "../lib/prisma.js";

const MAX_ERROR_MESSAGE_LENGTH = 2000;

type SaveOutboxEventInput = {
  aggregateId: string;
  aggregateType: string;
  eventType: string;
  eventVersion?: number;
  payload: Prisma.InputJsonValue;
  metadata?: Prisma.InputJsonObject;
};

type LockedOutboxEvent = {
  attemptCount: number;
  status: string;
  lockedBy: string | null;
  leaseValid: boolean;
};

/**
 * Returns the PostgreSQL wall-clock timestamp.
 *
 * Unlike NOW(), clock_timestamp() returns the actual current time
 * rather than the transaction start time.
 */
function databaseNowSql(): Prisma.Sql {
  return Prisma.sql`clock_timestamp()`;
}

/**
 * Validates a worker ID.
 */
function validateWorkerId(workerId: string): void {
  if (
    typeof workerId !== "string" ||
    workerId.trim().length === 0 ||
    workerId.length > 100
  ) {
    throw new TypeError(
      "Worker ID must contain between 1 and 100 characters.",
    );
  }
}

/**
 * Validates an event ID.
 */
function validateEventId(eventId: string): void {
  if (typeof eventId !== "string" || eventId.trim().length === 0) {
    throw new TypeError("Event ID must be a non-empty string.");
  }
}

/**
 * Converts an unknown error into a safe, bounded message.
 *
 * Stack traces are intentionally excluded.
 */
function getErrorMessage(error: unknown): string {
  let message: string;

  if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === "string") {
    message = error;
  } else if (error === null || error === undefined) {
    message = "Unknown error";
  } else {
    try {
      message = JSON.stringify(error) ?? String(error);
    } catch {
      message = String(error);
    }
  }

  if (message.trim().length === 0) {
    message = "Unknown error";
  }

  return message.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function validateInput(input: SaveOutboxEventInput): void {
  const fields = [
    { name: "aggregateId", value: input.aggregateId, maxLength: 100 },
    { name: "aggregateType", value: input.aggregateType, maxLength: 100 },
    { name: "eventType", value: input.eventType, maxLength: 150 },
  ];

  for (const field of fields) {
    if (
      typeof field.value !== "string" ||
      field.value.trim().length === 0 ||
      field.value.length > field.maxLength
    ) {
      throw new TypeError(
        `${field.name} must contain between 1 and ${field.maxLength} characters.`,
      );
    }
  }

  if (
    input.eventVersion !== undefined &&
    (!Number.isSafeInteger(input.eventVersion) || input.eventVersion < 1)
  ) {
    throw new TypeError("Event version must be a positive safe integer.");
  }
}

export async function saveOutboxEvent(
  tx: Prisma.TransactionClient,
  input: SaveOutboxEventInput,
): Promise<string> {
  validateInput(input);

  const correlationId = getCorrelationId();

  const metadata: Prisma.InputJsonObject = {
    ...(input.metadata ?? {}),
    ...(correlationId ? { correlationId } : {}),
  };

  const event = await tx.outboxEvent.create({
    data: {
      aggregateId: input.aggregateId,
      aggregateType: input.aggregateType,
      eventType: input.eventType,
      eventVersion: input.eventVersion ?? 1,
      payload: input.payload,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    },
    select: {
      id: true,
    },
  });

  return event.id;
}

/**
 * Atomically claims available events for processing.
 *
 * Uses FOR UPDATE SKIP LOCKED to safely support concurrent workers.
 * Only selects events that are:
 * - PENDING status
 * - Ready for retry (nextRetryAt IS NULL OR nextRetryAt <= current time)
 * - Not currently locked or lease expired
 *
 * Increments attemptCount and sets lease ownership.
 * Uses database wall-clock time for temporal operations.
 */
export async function claimAvailableEvents(
  workerId: string,
  batchSize: number,
  leaseDurationMs: number,
): Promise<OutboxEvent[]> {
  validateWorkerId(workerId);

  if (!Number.isSafeInteger(batchSize) || batchSize <= 0 || batchSize > 1000) {
    throw new TypeError("Batch size must be between 1 and 1000.");
  }

  if (
    !Number.isSafeInteger(leaseDurationMs) ||
    leaseDurationMs <= 0 ||
    leaseDurationMs > 300000
  ) {
    throw new TypeError("Lease duration must be between 1 and 300000 ms.");
  }

  return await prisma.$transaction(async (tx) => {
    const eligibleEvents = await tx.$queryRaw<{ id: string }[]>`
      SELECT id
      FROM outbox_events
      WHERE status = 'PENDING'
        AND (
          next_retry_at IS NULL
          OR next_retry_at <= ${databaseNowSql()}
        )
        AND (
          locked_until IS NULL
          OR locked_until <= ${databaseNowSql()}
        )
      ORDER BY created_at ASC, id ASC
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `;

    if (eligibleEvents.length === 0) {
      return [];
    }

    const eventIds = eligibleEvents.map((event) => event.id);

    const updateResult = await tx.$executeRaw`
      UPDATE outbox_events
      SET
        locked_by = ${workerId},
        locked_until = ${databaseNowSql()}
          + (${leaseDurationMs} * INTERVAL '1 millisecond'),
        attempt_count = attempt_count + 1,
        updated_at = ${databaseNowSql()}
      WHERE id IN (${Prisma.join(
        eventIds.map((id) => Prisma.sql`${id}::uuid`),
      )})
        AND status = 'PENDING'
    `;

    if (updateResult !== eventIds.length) {
      throw new Error(
        `Expected to claim ${eventIds.length} events, but only ${updateResult} were updated.`,
      );
    }

    const claimedEvents = await tx.outboxEvent.findMany({
      where: {
        id: {
          in: eventIds,
        },
      },
      orderBy: [
        { createdAt: "asc" },
        { id: "asc" },
      ],
    });

    return claimedEvents;
  });
}

/**
 * Marks an event as successfully published.
 *
 * Verifies the event is PENDING, owned by the specified worker,
 * and the lease has not expired before transitioning to PUBLISHED.
 */
export async function markAsPublished(
  eventId: string,
  workerId: string,
): Promise<void> {
  validateEventId(eventId);
  validateWorkerId(workerId);

  const result = await prisma.$executeRaw`
    UPDATE outbox_events
    SET
      status = 'PUBLISHED',
      published_at = ${databaseNowSql()},
      locked_by = NULL,
      locked_until = NULL,
      updated_at = ${databaseNowSql()}
    WHERE id = ${eventId}::uuid
      AND status = 'PENDING'
      AND locked_by = ${workerId}
      AND locked_until > ${databaseNowSql()}
  `;

  if (result === 0) {
    throw new Error(
      `Event ${eventId} not found, not PENDING, not owned by worker ${workerId}, or lease expired.`,
    );
  }
}

/**
 * Records a failed publishing attempt.
 *
 * If retry limit not reached:
 * - Keeps status as PENDING.
 * - Schedules the next retry.
 * - Releases the current lease.
 *
 * If retry limit reached:
 * - Transitions to DEAD.
 * - Releases the current lease.
 *
 * Does NOT increment attemptCount because it was already incremented
 * during claimAvailableEvents.
 *
 * Uses SELECT FOR UPDATE to prevent concurrent state transitions
 * while reading the current attempt count.
 */
export async function markAsFailed(
  eventId: string,
  workerId: string,
  error: unknown,
  maxAttempts: number,
  nextRetryAt: Date,
): Promise<void> {
  validateEventId(eventId);
  validateWorkerId(workerId);

  if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
    throw new TypeError("Max attempts must be a positive integer.");
  }

  if (!(nextRetryAt instanceof Date) || Number.isNaN(nextRetryAt.getTime())) {
    throw new TypeError("Next retry time must be a valid Date.");
  }

  const errorMessage = getErrorMessage(error);

  await prisma.$transaction(async (tx) => {
    const events = await tx.$queryRaw<LockedOutboxEvent[]>`
      SELECT
        attempt_count AS "attemptCount",
        status,
        locked_by AS "lockedBy",
        COALESCE(
          locked_until > ${databaseNowSql()},
          FALSE
        ) AS "leaseValid"
      FROM outbox_events
      WHERE id = ${eventId}::uuid
      FOR UPDATE
    `;

    const event = events[0];

    if (!event) {
      throw new Error(`Event ${eventId} not found.`);
    }

    if (event.status !== "PENDING") {
      throw new Error(
        `Event ${eventId} is not PENDING (current status: ${event.status}).`,
      );
    }

    if (event.lockedBy !== workerId) {
      throw new Error(
        `Event ${eventId} is not owned by worker ${workerId}.`,
      );
    }

    if (!event.leaseValid) {
      throw new Error(`Event ${eventId} lease has expired.`);
    }

    const shouldRetry = event.attemptCount < maxAttempts;

    const updateResult = await tx.$executeRaw`
      UPDATE outbox_events
      SET
        status = ${shouldRetry ? "PENDING" : "DEAD"}::"OutboxStatus",
        last_error = ${errorMessage},
        next_retry_at = ${shouldRetry ? nextRetryAt : null},
        locked_by = NULL,
        locked_until = NULL,
        updated_at = ${databaseNowSql()}
      WHERE id = ${eventId}::uuid
        AND status = 'PENDING'
        AND locked_by = ${workerId}
        AND locked_until > ${databaseNowSql()}
    `;

    if (updateResult === 0) {
      throw new Error(
        `Event ${eventId} could not be updated. Ownership or lease may have changed.`,
      );
    }
  });
}
