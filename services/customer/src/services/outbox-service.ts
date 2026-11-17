
import { Prisma } from "../generated/prisma/client.js";
import { getCorrelationId } from "../lib/request-context.js";

type SaveOutboxEventInput = {
  aggregateId: string;
  aggregateType: string;
  eventType: string;
  eventVersion?: number;
  payload: Prisma.InputJsonValue;
  metadata?: Prisma.InputJsonObject;
};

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
