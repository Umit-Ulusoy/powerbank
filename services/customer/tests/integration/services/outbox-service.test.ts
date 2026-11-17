
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "../../../src/lib/prisma.js";
import { saveOutboxEvent } from "../../../src/services/outbox-service.js";

const createdEventIds: string[] = [];

afterEach(async () => {
  for (const id of createdEventIds) {
    await prisma.outboxEvent.delete({
      where: { id },
    });
  }

  createdEventIds.length = 0;
});

describe("saveOutboxEvent integration", () => {
  it("should persist an outbox event in PostgreSQL", async () => {
    const payload = {
      customerId: randomUUID(),
      email: "integration@example.com",
    };

    const eventId = await prisma.$transaction(async (tx) => {
      return saveOutboxEvent(tx, {
        aggregateId: payload.customerId,
        aggregateType: "Customer",
        eventType: "customer.created",
        payload,
      });
    });

    createdEventIds.push(eventId);

    const event = await prisma.outboxEvent.findUnique({
      where: { id: eventId },
    });

    expect(event).not.toBeNull();

    expect(event).toMatchObject({
      id: eventId,
      aggregateId: payload.customerId,
      aggregateType: "Customer",
      eventType: "customer.created",
      eventVersion: 1,
      payload,
      status: "PENDING",
      attemptCount: 0,
    });
  });

  it("should rollback the outbox event when the transaction fails", async () => {
    const aggregateId = randomUUID();
    const rollbackError = new Error("ROLLBACK_TEST");

    await expect(
      prisma.$transaction(async (tx) => {
        await saveOutboxEvent(tx, {
          aggregateId,
          aggregateType: "Customer",
          eventType: "customer.created",
          payload: {
            customerId: aggregateId,
          },
        });

        throw rollbackError;
      }),
    ).rejects.toThrow("ROLLBACK_TEST");

    const event = await prisma.outboxEvent.findFirst({
      where: {
        aggregateId,
        eventType: "customer.created",
      },
    });

    expect(event).toBeNull();
  });
});
