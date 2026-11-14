
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "../../../src/generated/prisma/client.js";
import { prisma } from "../../../src/lib/prisma.js";

import {
  executeIdempotently,
  IdempotencyKeyReuseError,
  IdempotencyRequestInProgressError,
} from "../../../src/services/idempotency.service.js";

vi.mock("../../../src/lib/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(),
    idempotencyRecord: {
      findUnique: vi.fn(),
    },
  },
}));

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

const transactionMock = prisma.$transaction as unknown as ReturnType<
  typeof vi.fn
>;

const findUniqueMock = prisma.idempotencyRecord
  .findUnique as unknown as ReturnType<typeof vi.fn>;

const tx = {
  idempotencyRecord: {
    deleteMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
};

const validOptions = {
  scope: "customer:create",
  idempotencyKey: "test-key-123",
  payload: {
    firstName: "John",
    lastName: "Doe",
    email: "john@example.com",
  },
};

const successfulResponse = {
  statusCode: 201,
  body: {
    id: "customer-123",
    email: "john@example.com",
  },
};

const successfulOperation = vi.fn(async () => successfulResponse);

function createUniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Unique constraint failed",
    {
      code: "P2002",
      clientVersion: "test",
    },
  );
}

function createExistingRecord(
  overrides: Record<string, unknown> = {},
) {
  return {
    id: "record-123",
    scope: validOptions.scope,
    idempotencyKey: validOptions.idempotencyKey,
    requestHash: "some-request-hash",
    status: "COMPLETED",
    responseStatus: successfulResponse.statusCode,
    responseBody: successfulResponse.body,
    createdAt: new Date(),
    updatedAt: new Date(),
    completedAt: new Date(),
    expiresAt: new Date(Date.now() + DEFAULT_TTL_MS),
    ...overrides,
  };
}

/**
 * Generates a real request fingerprint through the service itself.
 *
 * This avoids duplicating the fingerprint implementation inside tests.
 * Mock call history is cleared afterwards, while mock implementations
 * remain intact.
 */
async function getValidRequestHash(): Promise<string> {
  const operation = vi.fn(async () => successfulResponse);

  await executeIdempotently(validOptions, operation);

  const createCall = tx.idempotencyRecord.create.mock.calls[0]?.[0] as
    | { data?: { requestHash?: string } }
    | undefined;

  const requestHash = createCall?.data?.requestHash;

  if (!requestHash) {
    throw new Error("Failed to retrieve the generated request fingerprint.");
  }

  vi.clearAllMocks();

  return requestHash;
}

describe("Idempotency Service", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    successfulOperation.mockImplementation(
      async () => successfulResponse,
    );

    tx.idempotencyRecord.deleteMany.mockResolvedValue({ count: 0 });
    tx.idempotencyRecord.create.mockResolvedValue({});
    tx.idempotencyRecord.update.mockResolvedValue({});

    findUniqueMock.mockResolvedValue(null);

    transactionMock.mockImplementation(
      async (callback: (transaction: unknown) => Promise<unknown>) =>
        callback(tx),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });


  describe("successful execution", () => {
    it("should execute the operation and return its response", async () => {
      const operation = vi.fn(async () => successfulResponse);

      const result = await executeIdempotently(
        validOptions,
        operation,
      );

      expect(result).toEqual({
        ...successfulResponse,
        replayed: false,
      });

      expect(operation).toHaveBeenCalledOnce();
    });

    it("should create an idempotency record before executing the operation", async () => {
      const operation = vi.fn(async () => successfulResponse);

      const executionOrder: string[] = [];

      tx.idempotencyRecord.create.mockImplementation(async () => {
        executionOrder.push("create");
        return {};
      });

      tx.idempotencyRecord.update.mockImplementation(async () => {
        executionOrder.push("complete");
        return {};
      });

      operation.mockImplementation(async () => {
        executionOrder.push("operation");
        return successfulResponse;
      });

      await executeIdempotently(validOptions, operation);

      expect(executionOrder).toEqual([
        "create",
        "operation",
        "complete",
      ]);
    });

    it("should pass the Prisma transaction client to the operation", async () => {
      const operation = vi.fn(async () => successfulResponse);

      await executeIdempotently(validOptions, operation);

      expect(operation).toHaveBeenCalledWith(tx);
    });

    it("should persist the successful response and mark the record as completed", async () => {
      await executeIdempotently(
        validOptions,
        successfulOperation,
      );

      expect(tx.idempotencyRecord.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            scope_idempotencyKey: {
              scope: validOptions.scope,
              idempotencyKey: validOptions.idempotencyKey,
            },
          },
          data: expect.objectContaining({
            status: "COMPLETED",
            responseStatus: 201,
            responseBody: successfulResponse.body,
            completedAt: expect.any(Date),
            expiresAt: expect.any(Date),
          }),
        }),
      );
    });

    it("should return replayed false for a newly executed operation", async () => {
      const result = await executeIdempotently(
        validOptions,
        successfulOperation,
      );

      expect(result.replayed).toBe(false);
    });
  });


  describe("response replay", () => {
    it("should return the stored response for an existing key", async () => {
      const requestHash = await getValidRequestHash();

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({ requestHash }),
      );

      const operation = vi.fn(async () => successfulResponse);

      const result = await executeIdempotently(
        validOptions,
        operation,
      );

      expect(result).toEqual({
        statusCode: successfulResponse.statusCode,
        body: successfulResponse.body,
        replayed: true,
      });

      expect(operation).not.toHaveBeenCalled();
    });

    it("should not execute the operation when replaying a completed request", async () => {
      const requestHash = await getValidRequestHash();

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({ requestHash }),
      );

      const operation = vi.fn(async () => successfulResponse);

      await executeIdempotently(validOptions, operation);

      expect(operation).not.toHaveBeenCalled();
      expect(tx.idempotencyRecord.update).not.toHaveBeenCalled();
    });

    it("should throw when the same key is reused with a different payload", async () => {
      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash: "different-hash",
        }),
      );

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toBeInstanceOf(IdempotencyKeyReuseError);

      expect(successfulOperation).not.toHaveBeenCalled();
    });

    it("should throw when an existing record is unexpectedly still processing", async () => {
      const requestHash = await getValidRequestHash();

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash,
          status: "PROCESSING",
          responseStatus: null,
          responseBody: null,
        }),
      );

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toBeInstanceOf(IdempotencyRequestInProgressError);
    });

    it("should throw when the stored response status is missing", async () => {
      const requestHash = await getValidRequestHash();

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash,
          responseStatus: null,
        }),
      );

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toBeInstanceOf(IdempotencyRequestInProgressError);
    });

    it("should throw when the stored response body is missing", async () => {
      const requestHash = await getValidRequestHash();

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash,
          responseBody: null,
        }),
      );

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toBeInstanceOf(IdempotencyRequestInProgressError);
    });
  });


  describe("expiration", () => {
    it("should delete an expired record before claiming the key", async () => {
      await executeIdempotently(
        validOptions,
        successfulOperation,
      );

      expect(tx.idempotencyRecord.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            scope: validOptions.scope,
            idempotencyKey: validOptions.idempotencyKey,
            expiresAt: expect.objectContaining({
              lte: expect.any(Date),
            }),
          }),
        }),
      );
    });

    it("should retry when the existing record expires before replay", async () => {
      const expiredRecord = createExistingRecord({
        expiresAt: new Date(Date.now() - 1000),
      });

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(expiredRecord);

      const result = await executeIdempotently(
        validOptions,
        successfulOperation,
      );

      expect(result.replayed).toBe(false);
      expect(successfulOperation).toHaveBeenCalledOnce();
      expect(transactionMock).toHaveBeenCalledTimes(2);
    });

    it("should stop retrying after the maximum number of expiration races", async () => {
      const expiredRecord = createExistingRecord({
        expiresAt: new Date(Date.now() - 1000),
      });

      tx.idempotencyRecord.create.mockRejectedValue(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValue(expiredRecord);

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toThrow(
        "Unable to claim the idempotency key after repeated expiration races.",
      );

      expect(transactionMock).toHaveBeenCalledTimes(3);
      expect(successfulOperation).not.toHaveBeenCalled();
    });
  });


  describe("TTL handling", () => {
    it("should use the default 24-hour TTL", async () => {
      const now = new Date("2026-11-13T10:00:00.000Z");

      vi.useFakeTimers();
      vi.setSystemTime(now);

      await executeIdempotently(
        validOptions,
        successfulOperation,
      );

      const updateCall = tx.idempotencyRecord.update.mock.calls[0][0];
      const { completedAt, expiresAt } = updateCall.data;

      expect(expiresAt.getTime() - completedAt.getTime()).toBe(
        DEFAULT_TTL_MS,
      );
    });

    it("should use a custom TTL when provided", async () => {
      const customTtlMs = 48 * 60 * 60 * 1000;

      const now = new Date("2026-11-13T10:00:00.000Z");

      vi.useFakeTimers();
      vi.setSystemTime(now);

      await executeIdempotently(
        {
          ...validOptions,
          ttlMs: customTtlMs,
        },
        successfulOperation,
      );

      const updateCall = tx.idempotencyRecord.update.mock.calls[0][0];
      const { completedAt, expiresAt } = updateCall.data;

      expect(expiresAt.getTime() - completedAt.getTime()).toBe(
        customTtlMs,
      );
    });

    it("should start the expiration period after the operation completes", async () => {
      const startTime = new Date("2026-11-13T10:00:00.000Z");

      vi.useFakeTimers();
      vi.setSystemTime(startTime);

      const operation = vi.fn(async () => {
        vi.setSystemTime(
          new Date(startTime.getTime() + 5000),
        );

        return successfulResponse;
      });

      await executeIdempotently(validOptions, operation);

      const updateCall = tx.idempotencyRecord.update.mock.calls[0][0];
      const { completedAt, expiresAt } = updateCall.data;

      expect(completedAt.getTime()).toBe(
        startTime.getTime() + 5000,
      );

      expect(expiresAt.getTime() - completedAt.getTime()).toBe(
        DEFAULT_TTL_MS,
      );
    });

    it("should reject a zero TTL", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, ttlMs: 0 },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);

      expect(transactionMock).not.toHaveBeenCalled();
    });

    it("should reject a negative TTL", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, ttlMs: -1000 },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject a fractional TTL", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, ttlMs: 1000.5 },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject an unsafe integer TTL", async () => {
      await expect(
        executeIdempotently(
          {
            ...validOptions,
            ttlMs: Number.MAX_SAFE_INTEGER + 1,
          },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });
  });


  describe("request fingerprint", () => {
    it("should produce the same fingerprint for different object property orders", async () => {
      await executeIdempotently(
        {
          ...validOptions,
          payload: {
            firstName: "John",
            lastName: "Doe",
            email: "john@example.com",
          },
        },
        successfulOperation,
      );

      const firstCreateCall = tx.idempotencyRecord.create.mock.calls[0][0];
      const firstRequestHash = firstCreateCall.data.requestHash;

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash: firstRequestHash,
        }),
      );

      const result = await executeIdempotently(
        {
          ...validOptions,
          payload: {
            email: "john@example.com",
            lastName: "Doe",
            firstName: "John",
          },
        },
        successfulOperation,
      );

      expect(result.replayed).toBe(true);
    });

    it("should treat undefined object properties as omitted", async () => {
      await executeIdempotently(
        {
          ...validOptions,
          payload: {
            firstName: "John",
            optionalField: undefined,
          },
        },
        successfulOperation,
      );

      const firstRequestHash =
        tx.idempotencyRecord.create.mock.calls[0][0].data.requestHash;

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash: firstRequestHash,
        }),
      );

      const result = await executeIdempotently(
        {
          ...validOptions,
          payload: {
            firstName: "John",
          },
        },
        successfulOperation,
      );

      expect(result.replayed).toBe(true);
    });

    it("should preserve array order when generating fingerprints", async () => {
      await executeIdempotently(
        {
          ...validOptions,
          payload: {
            items: ["A", "B"],
          },
        },
        successfulOperation,
      );

      const firstRequestHash =
        tx.idempotencyRecord.create.mock.calls[0][0].data.requestHash;

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        createUniqueConstraintError(),
      );

      findUniqueMock.mockResolvedValueOnce(
        createExistingRecord({
          requestHash: firstRequestHash,
        }),
      );

      await expect(
        executeIdempotently(
          {
            ...validOptions,
            payload: {
              items: ["B", "A"],
            },
          },
          successfulOperation,
        ),
      ).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
    });

    it("should normalize Date values to ISO strings", async () => {
      await executeIdempotently(
        {
          ...validOptions,
          payload: {
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
          },
        },
        successfulOperation,
      );

      expect(tx.idempotencyRecord.create).toHaveBeenCalledOnce();
    });

    it.each([
      ["undefined", undefined],
      ["BigInt", BigInt(123)],
      ["function", () => "unsupported"],
      ["symbol", Symbol("unsupported")],
      ["NaN", Number.NaN],
      ["positive Infinity", Number.POSITIVE_INFINITY],
      ["negative Infinity", Number.NEGATIVE_INFINITY],
      ["Map", new Map([["key", "value"]])],
      ["Set", new Set(["value"])],
    ])("should reject unsupported payload values: %s", async (_, payload) => {
      await expect(
        executeIdempotently(
          {
            ...validOptions,
            payload,
          },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);

      expect(transactionMock).not.toHaveBeenCalled();
    });

    it("should reject invalid Date values", async () => {
      await expect(
        executeIdempotently(
          {
            ...validOptions,
            payload: {
              createdAt: new Date("invalid"),
            },
          },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject circular references", async () => {
      const payload: Record<string, unknown> = {};
      payload.self = payload;

      await expect(
        executeIdempotently(
          {
            ...validOptions,
            payload,
          },
          successfulOperation,
        ),
      ).rejects.toThrow("Payload contains a circular reference.");
    });

    it("should reject sparse arrays", async () => {
      const payload = new Array(2);
      payload[0] = "value";

      await expect(
        executeIdempotently(
          {
            ...validOptions,
            payload,
          },
          successfulOperation,
        ),
      ).rejects.toThrow("Payload contains a sparse array.");
    });

    it("should reject objects containing symbol properties", async () => {
      const payload = {
        firstName: "John",
        [Symbol("secret")]: "value",
      };

      await expect(
        executeIdempotently(
          {
            ...validOptions,
            payload,
          },
          successfulOperation,
        ),
      ).rejects.toThrow("Payload contains symbol properties.");
    });
  });


  describe("input validation", () => {
    it("should reject an empty scope", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, scope: "" },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject a whitespace-only scope", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, scope: "   " },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject a scope longer than 200 characters", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, scope: "a".repeat(201) },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject an empty idempotency key", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, idempotencyKey: "" },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject a whitespace-only idempotency key", async () => {
      await expect(
        executeIdempotently(
          { ...validOptions, idempotencyKey: "   " },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });

    it("should reject an idempotency key longer than 255 characters", async () => {
      await expect(
        executeIdempotently(
          {
            ...validOptions,
            idempotencyKey: "a".repeat(256),
          },
          successfulOperation,
        ),
      ).rejects.toThrow(TypeError);
    });
  });


  describe("operation failures", () => {
    it("should propagate business operation errors", async () => {
      const operationError = new Error("Customer creation failed");

      const operation = vi.fn(async () => {
        throw operationError;
      });

      await expect(
        executeIdempotently(validOptions, operation),
      ).rejects.toBe(operationError);
    });

    it("should not complete the idempotency record when the operation fails", async () => {
      const operation = vi.fn(async () => {
        throw new Error("Business operation failed");
      });

      await expect(
        executeIdempotently(validOptions, operation),
      ).rejects.toThrow("Business operation failed");

      expect(tx.idempotencyRecord.update).not.toHaveBeenCalled();
    });

    it("should propagate a business unique constraint error when no idempotency record exists", async () => {
      const uniqueError = createUniqueConstraintError();

      const operation = vi.fn(async () => {
        throw uniqueError;
      });

      await expect(
        executeIdempotently(validOptions, operation),
      ).rejects.toBe(uniqueError);

      expect(findUniqueMock).toHaveBeenCalledOnce();
    });

    it("should reject invalid HTTP response status codes", async () => {
      const operation = vi.fn(async () => ({
        statusCode: 99,
        body: {
          message: "Invalid status",
        },
      }));

      await expect(
        executeIdempotently(validOptions, operation),
      ).rejects.toThrow("Invalid HTTP response status code.");

      expect(tx.idempotencyRecord.update).not.toHaveBeenCalled();
    });

    it("should propagate database errors other than unique constraint violations", async () => {
      const databaseError = new Error("Database connection failed");

      tx.idempotencyRecord.create.mockRejectedValueOnce(
        databaseError,
      );

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toBe(databaseError);

      expect(findUniqueMock).not.toHaveBeenCalled();
    });
  });


  describe("database interaction", () => {
    it("should use scope and idempotency key together when updating the record", async () => {
      await executeIdempotently(
        validOptions,
        successfulOperation,
      );

      expect(tx.idempotencyRecord.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            scope_idempotencyKey: {
              scope: validOptions.scope,
              idempotencyKey: validOptions.idempotencyKey,
            },
          },
        }),
      );
    });

    it("should not query an existing record for non-unique database errors", async () => {
      tx.idempotencyRecord.create.mockRejectedValueOnce(
        new Error("Unexpected database error"),
      );

      await expect(
        executeIdempotently(validOptions, successfulOperation),
      ).rejects.toThrow("Unexpected database error");

      expect(findUniqueMock).not.toHaveBeenCalled();
    });
  });
});
