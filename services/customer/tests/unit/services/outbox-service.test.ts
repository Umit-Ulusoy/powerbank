
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "../../../src/generated/prisma/client.js";
import { requestContext } from "../../../src/lib/request-context.js";
import { saveOutboxEvent } from "../../../src/services/outbox-service.js";

const validInput = {
  aggregateId: "customer-123",
  aggregateType: "Customer",
  eventType: "customer.created",
  eventVersion: 1,
  payload: {
    customerId: "customer-123",
    email: "umit@example.com",
  },
};

function createMockTransaction() {
  const create = vi.fn().mockResolvedValue({
    id: "event-123",
  });

  const tx = {
    outboxEvent: {
      create,
    },
  } as unknown as Prisma.TransactionClient;

  return { tx, create };
}

describe("saveOutboxEvent", () => {
  it("should create an outbox event and return its ID", async () => {
    const { tx, create } = createMockTransaction();

    const eventId = await saveOutboxEvent(tx, validInput);

    expect(eventId).toBe("event-123");
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({
      data: {
        aggregateId: "customer-123",
        aggregateType: "Customer",
        eventType: "customer.created",
        eventVersion: 1,
        payload: validInput.payload,
      },
      select: {
        id: true,
      },
    });
  });

  it("should use event version 1 by default", async () => {
    const { tx, create } = createMockTransaction();

    const { eventVersion: _, ...input } = validInput;

    await saveOutboxEvent(tx, input);

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventVersion: 1,
        }),
      }),
    );
  });

  it("should include correlation ID in metadata", async () => {
    const { tx, create } = createMockTransaction();

    await requestContext.run(
      { correlationId: "correlation-123" },
      () => saveOutboxEvent(tx, validInput),
    );

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: {
            correlationId: "correlation-123",
          },
        }),
      }),
    );
  });

  it.each([
    ["empty aggregate ID", { aggregateId: "" }],
    ["whitespace aggregate ID", { aggregateId: "   " }],
    ["empty aggregate type", { aggregateType: "" }],
    ["empty event type", { eventType: "" }],
    ["aggregate ID exceeding maximum length", { aggregateId: "a".repeat(101) }],
    ["aggregate type exceeding maximum length", { aggregateType: "a".repeat(101) }],
    ["event type exceeding maximum length", { eventType: "a".repeat(151) }],
    ["zero event version", { eventVersion: 0 }],
    ["negative event version", { eventVersion: -1 }],
    ["decimal event version", { eventVersion: 1.5 }],
  ])("should reject invalid input: %s", async (_, overrides) => {
    const { tx, create } = createMockTransaction();

    await expect(
      saveOutboxEvent(tx, {
        ...validInput,
        ...overrides,
      }),
    ).rejects.toThrow(TypeError);

    expect(create).not.toHaveBeenCalled();
  });
});
