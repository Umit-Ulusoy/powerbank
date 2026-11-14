
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import { prisma } from "../../../src/lib/prisma.js";
import {
  executeIdempotently,
  IdempotencyKeyReuseError,
} from "../../../src/services/idempotency.service.js";

const testRunId = randomUUID();
const scopePrefix = `integration:${testRunId}`;

function createScope(name: string): string {
  return `${scopePrefix}:${name}`;
}

function createOptions(name: string, payload: unknown) {
  return {
    scope: createScope(name),
    idempotencyKey: `key-${randomUUID()}`,
    payload,
  };
}

async function cleanupTestRecords(): Promise<void> {
  await prisma.idempotencyRecord.deleteMany({
    where: {
      scope: {
        startsWith: scopePrefix,
      },
    },
  });
}

describe("Idempotency Service - Integration", () => {
  beforeAll(async () => {
    // Verify that the configured PostgreSQL database is reachable.
    await prisma.$queryRaw`SELECT 1`;

    await cleanupTestRecords();
  });

  afterEach(async () => {
    await cleanupTestRecords();
  });

  afterAll(async () => {
    await cleanupTestRecords();
    await prisma.$disconnect();
  });

  describe("Successful execution", () => {
    it("should execute the operation and persist a completed record", async () => {
      const options = createOptions("create", {
        name: "John Doe",
        email: "john@example.com",
      });

      const result = await executeIdempotently(
        options,
        async () => ({
          statusCode: 201,
          body: {
            id: "customer-123",
            name: "John Doe",
          },
        }),
      );

      expect(result).toEqual({
        statusCode: 201,
        body: {
          id: "customer-123",
          name: "John Doe",
        },
        replayed: false,
      });

      const record = await prisma.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: options.scope,
            idempotencyKey: options.idempotencyKey,
          },
        },
      });

      expect(record).not.toBeNull();
      expect(record?.status).toBe("COMPLETED");
      expect(record?.responseStatus).toBe(201);
      expect(record?.responseBody).toEqual({
        id: "customer-123",
        name: "John Doe",
      });
      expect(record?.completedAt).not.toBeNull();
      expect(record?.expiresAt.getTime()).toBeGreaterThan(
        record!.completedAt!.getTime(),
      );
    });

    it("should replay the stored response without executing the operation again", async () => {
      const options = createOptions("replay", {
        name: "John Doe",
      });

      let executionCount = 0;

      const operation = async () => {
        executionCount++;

        return {
          statusCode: 201,
          body: {
            id: "customer-123",
          },
        };
      };

      const firstResult = await executeIdempotently(
        options,
        operation,
      );

      const secondResult = await executeIdempotently(
        options,
        operation,
      );

      expect(firstResult.replayed).toBe(false);
      expect(secondResult.replayed).toBe(true);

      expect(secondResult.statusCode).toBe(firstResult.statusCode);
      expect(secondResult.body).toEqual(firstResult.body);

      expect(executionCount).toBe(1);
    });

    it("should reject the same key when used with a different payload", async () => {
      const options = createOptions("payload-mismatch", {
        name: "John Doe",
      });

      await executeIdempotently(options, async () => ({
        statusCode: 201,
        body: {
          id: "customer-123",
        },
      }));

      await expect(
        executeIdempotently(
          {
            ...options,
            payload: {
              name: "Jane Doe",
            },
          },
          async () => ({
            statusCode: 201,
            body: {
              id: "customer-456",
            },
          }),
        ),
      ).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
    });
  });

  describe("Concurrency", () => {
    it("should execute only once when two concurrent requests use the same key", async () => {
      const options = createOptions("concurrency", {
        customerId: "customer-123",
      });

      let executionCount = 0;

      let releaseOperation!: () => void;
      let notifyOperationStarted!: () => void;

      const operationStarted = new Promise<void>((resolve) => {
        notifyOperationStarted = resolve;
      });

      const operationGate = new Promise<void>((resolve) => {
        releaseOperation = resolve;
      });

      const operation = async () => {
        executionCount++;

        notifyOperationStarted();

        await operationGate;

        return {
          statusCode: 200,
          body: {
            customerId: "customer-123",
            updated: true,
          },
        };
      };

      const firstRequest = executeIdempotently(
        options,
        operation,
      );

      // Wait until the first transaction has entered its operation.
      await operationStarted;

      // Start the second request while the first transaction is still open.
      const secondRequest = executeIdempotently(
        options,
        operation,
      );

      // Give the second request time to reach the database.
      await new Promise((resolve) => setTimeout(resolve, 100));

      releaseOperation();

      const [firstResult, secondResult] = await Promise.all([
        firstRequest,
        secondRequest,
      ]);

      expect(executionCount).toBe(1);

      expect(firstResult.statusCode).toBe(200);
      expect(secondResult.statusCode).toBe(200);

      expect(firstResult.body).toEqual(secondResult.body);

      expect(
        [firstResult.replayed, secondResult.replayed].sort(),
      ).toEqual([false, true]);
    });
  });

  describe("Transaction rollback", () => {
    it("should rollback the idempotency record and transactional writes when the operation fails", async () => {
      const options = createOptions("rollback", {
        name: "John Doe",
      });

      const sideEffectScope = createScope("rollback-side-effect");
      const sideEffectKey = `side-effect-${randomUUID()}`;

      await expect(
        executeIdempotently(options, async (tx) => {
          // Simulate a business-related database write.
          // This write must be rolled back together with the
          // idempotency record when the operation fails.
          await tx.idempotencyRecord.create({
            data: {
              scope: sideEffectScope,
              idempotencyKey: sideEffectKey,
              requestHash: "a".repeat(64),
              status: "PROCESSING",
              expiresAt: new Date(Date.now() + 60_000),
            },
          });

          throw new Error("Simulated business operation failure");
        }),
      ).rejects.toThrow("Simulated business operation failure");

      const primaryRecord = await prisma.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: options.scope,
            idempotencyKey: options.idempotencyKey,
          },
        },
      });

      const sideEffectRecord = await prisma.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: sideEffectScope,
            idempotencyKey: sideEffectKey,
          },
        },
      });

      expect(primaryRecord).toBeNull();
      expect(sideEffectRecord).toBeNull();

      // The same key should be usable after the failed transaction.
      const retryResult = await executeIdempotently(
        options,
        async () => ({
          statusCode: 201,
          body: {
            id: "customer-123",
          },
        }),
      );

      expect(retryResult.replayed).toBe(false);
      expect(retryResult.statusCode).toBe(201);
    });
  });

  describe("Expiration", () => {
    it("should allow reuse of an expired idempotency key", async () => {
      const options = createOptions("expired", {
        name: "John Doe",
      });

      await prisma.idempotencyRecord.create({
        data: {
          scope: options.scope,
          idempotencyKey: options.idempotencyKey,
          requestHash: "a".repeat(64),
          status: "COMPLETED",
          responseStatus: 201,
          responseBody: {
            id: "old-customer",
          },
          completedAt: new Date(Date.now() - 120_000),
          expiresAt: new Date(Date.now() - 60_000),
        },
      });

      const result = await executeIdempotently(
        options,
        async () => ({
          statusCode: 201,
          body: {
            id: "new-customer",
          },
        }),
      );

      expect(result.replayed).toBe(false);
      expect(result.body).toEqual({
        id: "new-customer",
      });

      const record = await prisma.idempotencyRecord.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: options.scope,
            idempotencyKey: options.idempotencyKey,
          },
        },
      });

      expect(record?.status).toBe("COMPLETED");
      expect(record?.responseBody).toEqual({
        id: "new-customer",
      });
    });
  });
});
