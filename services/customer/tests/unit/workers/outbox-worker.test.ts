
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { EventEmitter } from "node:events";
import type { ConfirmChannel } from "amqplib/callback_api";
import type { OutboxEvent } from "../../../src/generated/prisma/client.js";

import { OutboxWorker } from "../../../src/workers/outbox-worker.js";
import * as outboxService from "../../../src/services/outbox-service.js";
import { channelManager } from "../../../src/lib/rabbitmq/channels.js";
import { env } from "../../../src/config/env.js";

vi.mock("../../../src/services/outbox-service.js");

vi.mock("../../../src/lib/rabbitmq/channels.js", () => ({
  channelManager: {
    getPublisherChannel: vi.fn(),
  },
}));

vi.mock("../../../src/lib/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const claimAvailableEventsMock =
  outboxService.claimAvailableEvents as Mock;

const markAsPublishedMock =
  outboxService.markAsPublished as Mock;

const markAsFailedMock =
  outboxService.markAsFailed as Mock;

const getPublisherChannelMock =
  channelManager.getPublisherChannel as Mock;

type PublishCallback = (error: Error | null) => void;

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;

  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

interface MockChannelOptions {
  publishReturnValue?: boolean;
  autoConfirm?: boolean;
  confirmCallback?: (callback: PublishCallback) => void;
}

function createMockChannel(
  options: MockChannelOptions = {},
): ConfirmChannel & EventEmitter {
  const emitter = new EventEmitter();

  const channel = Object.assign(emitter, {
    publish: vi.fn(
      (
        _exchange: string,
        _routingKey: string,
        _content: Buffer,
        _options: unknown,
        callback?: PublishCallback,
      ) => {
        if (callback) {
          if (options.confirmCallback) {
            options.confirmCallback(callback);
          } else if (options.autoConfirm !== false) {
            callback(null);
          }
        }

        return options.publishReturnValue ?? true;
      },
    ),
  });

  return channel as ConfirmChannel & EventEmitter;
}

function createMockEvent(
  overrides: Partial<OutboxEvent> = {},
): OutboxEvent {
  const now = new Date();

  return {
    id: "event-123",
    aggregateId: "customer-456",
    aggregateType: "Customer",
    eventType: "CustomerCreated",
    eventVersion: 1,
    payload: { name: "John Doe" },
    metadata: null,
    status: "PENDING",
    attemptCount: 1,
    lastError: null,
    nextRetryAt: null,
    publishedAt: null,
    lockedBy: "worker-789",
    lockedUntil: new Date(now.getTime() + 30_000),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as OutboxEvent;
}

describe("OutboxWorker", () => {
  let worker: OutboxWorker | undefined;
  let mockChannel: ConfirmChannel & EventEmitter;

  const pendingReleases: Array<() => void> = [];

  function registerRelease(deferred: Deferred): void {
    pendingReleases.push(deferred.resolve);
  }

  async function advancePollInterval(): Promise<void> {
    await vi.advanceTimersByTimeAsync(env.OUTBOX_POLL_INTERVAL_MS);
  }

  beforeEach(() => {
    vi.useFakeTimers();

    worker = undefined;
    pendingReleases.length = 0;

    mockChannel = createMockChannel();

    claimAvailableEventsMock.mockResolvedValue([]);
    markAsPublishedMock.mockResolvedValue(undefined);
    markAsFailedMock.mockResolvedValue(undefined);
    getPublisherChannelMock.mockResolvedValue(mockChannel);
  });

  afterEach(async () => {
    for (const release of pendingReleases) {
      release();
    }

    pendingReleases.length = 0;

    if (worker) {
      await worker.stop();
      worker = undefined;
    }

    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  describe("lifecycle", () => {
    it("should start without polling immediately", async () => {
      worker = new OutboxWorker();

      await worker.start();

      expect(claimAvailableEventsMock).not.toHaveBeenCalled();

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledOnce();

      expect(claimAvailableEventsMock).toHaveBeenCalledWith(
        expect.any(String),
        env.OUTBOX_BATCH_SIZE,
        env.OUTBOX_LEASE_DURATION_MS,
      );
    });

    it("should not start polling more than once", async () => {
      worker = new OutboxWorker();

      await worker.start();
      await worker.start();
      await worker.start();

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledOnce();
    });

    it("should not poll after stopping", async () => {
      worker = new OutboxWorker();

      await worker.start();
      await worker.stop();

      await vi.advanceTimersByTimeAsync(
        env.OUTBOX_POLL_INTERVAL_MS * 3,
      );

      expect(claimAvailableEventsMock).not.toHaveBeenCalled();
    });

    it("should cancel the next scheduled poll when stopping", async () => {
      worker = new OutboxWorker();

      await worker.start();

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledOnce();

      await worker.stop();

      await vi.advanceTimersByTimeAsync(
        env.OUTBOX_POLL_INTERVAL_MS * 2,
      );

      expect(claimAvailableEventsMock).toHaveBeenCalledOnce();
    });

    it("should make stop idempotent", async () => {
      worker = new OutboxWorker();

      await worker.start();

      const firstStop = worker.stop();
      const secondStop = worker.stop();
      const thirdStop = worker.stop();

      await Promise.all([
        firstStop,
        secondStop,
        thirdStop,
      ]);

      expect(claimAvailableEventsMock).not.toHaveBeenCalled();

      await worker.stop();
    });

    it("should continue polling after a claim failure", async () => {
      claimAvailableEventsMock
        .mockRejectedValueOnce(new Error("Database unavailable"))
        .mockResolvedValueOnce([]);

      worker = new OutboxWorker();

      await worker.start();

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledTimes(1);
      expect(mockChannel.publish).not.toHaveBeenCalled();

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledTimes(2);
    });

    it("should poll at the configured interval", async () => {
      worker = new OutboxWorker();

      await worker.start();

      await vi.advanceTimersByTimeAsync(
        env.OUTBOX_POLL_INTERVAL_MS - 1,
      );

      expect(claimAvailableEventsMock).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);

      expect(claimAvailableEventsMock).toHaveBeenCalledTimes(1);

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("event processing", () => {
    it("should claim and publish an event", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledOnce();
      expect(mockChannel.publish).toHaveBeenCalledOnce();

      expect(markAsPublishedMock).toHaveBeenCalledWith(
        event.id,
        expect.any(String),
      );

      expect(markAsFailedMock).not.toHaveBeenCalled();
    });

    it("should publish to the configured exchange", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(mockChannel.publish).toHaveBeenCalledWith(
        env.RABBITMQ_EXCHANGE,
        expect.any(String),
        expect.any(Buffer),
        expect.any(Object),
        expect.any(Function),
      );
    });

    it("should build the routing key from aggregateType and eventType", async () => {
      const event = createMockEvent({
        aggregateType: "Order",
        eventType: "OrderPlaced",
      });

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(mockChannel.publish).toHaveBeenCalledWith(
        env.RABBITMQ_EXCHANGE,
        "Order.OrderPlaced",
        expect.any(Buffer),
        expect.any(Object),
        expect.any(Function),
      );
    });

    it("should serialize the event payload as JSON", async () => {
      const event = createMockEvent({
        payload: {
          customerId: "customer-123",
          amount: 150.75,
        },
      });

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      const publishCall = (mockChannel.publish as Mock).mock.calls[0];
      const messageBuffer = publishCall[2] as Buffer;

      expect(JSON.parse(messageBuffer.toString())).toEqual({
        customerId: "customer-123",
        amount: 150.75,
      });
    });

    it("should publish persistent JSON messages with the correct headers", async () => {
      const event = createMockEvent({
        metadata: {
          correlationId: "correlation-123",
        },
      });

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(mockChannel.publish).toHaveBeenCalledWith(
        env.RABBITMQ_EXCHANGE,
        "Customer.CustomerCreated",
        expect.any(Buffer),
        expect.objectContaining({
          persistent: true,
          contentType: "application/json",
          messageId: event.id,
          timestamp: event.createdAt.getTime(),
          headers: {
            eventType: event.eventType,
            eventVersion: event.eventVersion,
            aggregateType: event.aggregateType,
            aggregateId: event.aggregateId,
            correlationId: "correlation-123",
          },
        }),
        expect.any(Function),
      );
    });

    it("should omit correlationId when metadata does not contain it", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      const publishCall = (mockChannel.publish as Mock).mock.calls[0];
      const options = publishCall[3] as {
        headers: Record<string, unknown>;
      };

      expect(options.headers).not.toHaveProperty("correlationId");
    });

    it("should process events sequentially", async () => {
      const firstEvent = createMockEvent({ id: "event-1" });
      const secondEvent = createMockEvent({ id: "event-2" });

      const firstMarkStarted = createDeferred();
      const firstMarkGate = createDeferred();

      registerRelease(firstMarkGate);

      claimAvailableEventsMock.mockResolvedValueOnce([
        firstEvent,
        secondEvent,
      ]);

      markAsPublishedMock.mockImplementation(
        async (eventId: string) => {
          if (eventId === firstEvent.id) {
            firstMarkStarted.resolve();
            await firstMarkGate.promise;
          }
        },
      );

      worker = new OutboxWorker();

      await worker.start();

      const pollPromise = advancePollInterval();

      await firstMarkStarted.promise;

      expect(mockChannel.publish).toHaveBeenCalledOnce();

      firstMarkGate.resolve();

      await pollPromise;

      expect(mockChannel.publish).toHaveBeenCalledTimes(2);

      expect(markAsPublishedMock).toHaveBeenNthCalledWith(
        1,
        firstEvent.id,
        expect.any(String),
      );

      expect(markAsPublishedMock).toHaveBeenNthCalledWith(
        2,
        secondEvent.id,
        expect.any(String),
      );
    });

    it("should continue processing the remaining events after one fails", async () => {
      const firstEvent = createMockEvent({ id: "event-1" });
      const secondEvent = createMockEvent({ id: "event-2" });

      claimAvailableEventsMock.mockResolvedValueOnce([
        firstEvent,
        secondEvent,
      ]);

      let publishCount = 0;

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          publishCount++;

          if (publishCount === 1) {
            callback(new Error("First event failed"));
            return;
          }

          callback(null);
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(channel.publish).toHaveBeenCalledTimes(2);

      expect(markAsFailedMock).toHaveBeenCalledWith(
        firstEvent.id,
        expect.any(String),
        expect.any(Error),
        env.OUTBOX_MAX_ATTEMPTS,
        expect.any(Date),
      );

      expect(markAsPublishedMock).toHaveBeenCalledWith(
        secondEvent.id,
        expect.any(String),
      );
    });
  });

  describe("publisher confirmation", () => {
    it("should mark an event as published after successful confirmation", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).toHaveBeenCalledOnce();
      expect(markAsFailedMock).not.toHaveBeenCalled();
    });

    it("should not mark an event as published when confirmation fails", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Publisher confirmation failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).not.toHaveBeenCalled();

      expect(markAsFailedMock).toHaveBeenCalledWith(
        event.id,
        expect.any(String),
        expect.any(Error),
        env.OUTBOX_MAX_ATTEMPTS,
        expect.any(Date),
      );
    });

    it("should handle synchronous publisher confirmation", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(null);
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).toHaveBeenCalledOnce();
    });

    it("should handle a synchronous publish exception", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel();

      (channel.publish as Mock).mockImplementation(() => {
        throw new Error("Publish threw an exception");
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).not.toHaveBeenCalled();
      expect(markAsFailedMock).toHaveBeenCalledOnce();
    });
  });

  describe("channel failures", () => {
    it("should handle channel errors during confirmation", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        autoConfirm: false,
      });

      (channel.publish as Mock).mockImplementation(() => {
        channel.emit("error", new Error("Channel error"));

        return true;
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).not.toHaveBeenCalled();
      expect(markAsFailedMock).toHaveBeenCalledOnce();
    });

    it("should handle channel closure during confirmation", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        autoConfirm: false,
      });

      (channel.publish as Mock).mockImplementation(() => {
        channel.emit("close");

        return true;
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).not.toHaveBeenCalled();
      expect(markAsFailedMock).toHaveBeenCalledOnce();
    });

    it("should handle publisher channel acquisition failures", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      getPublisherChannelMock.mockRejectedValueOnce(
        new Error("Publisher channel unavailable"),
      );

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(mockChannel.publish).not.toHaveBeenCalled();
      expect(markAsPublishedMock).not.toHaveBeenCalled();

      expect(markAsFailedMock).toHaveBeenCalledOnce();
    });

    it("should not leave confirmation listeners after successful publishing", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(mockChannel.listenerCount("error")).toBe(0);
      expect(mockChannel.listenerCount("close")).toBe(0);
      expect(mockChannel.listenerCount("drain")).toBe(0);
    });

    it("should remove listeners after confirmation failure", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Confirmation failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(channel.listenerCount("error")).toBe(0);
      expect(channel.listenerCount("close")).toBe(0);
      expect(channel.listenerCount("drain")).toBe(0);
    });
  });

  describe("backpressure handling", () => {
    it("should wait for both confirmation and drain when publish returns false", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const publishStarted = createDeferred();
      const channel = createMockChannel({
        autoConfirm: false,
      });

      let confirmationCallback: PublishCallback | undefined;

      (channel.publish as Mock).mockImplementation(
        (
          _exchange: string,
          _routingKey: string,
          _content: Buffer,
          _options: unknown,
          callback: PublishCallback,
        ) => {
          confirmationCallback = callback;
          publishStarted.resolve();

          return false;
        },
      );

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();

      const pollPromise = advancePollInterval();

      await publishStarted.promise;

      expect(markAsPublishedMock).not.toHaveBeenCalled();

      confirmationCallback!(null);

      await Promise.resolve();

      expect(markAsPublishedMock).not.toHaveBeenCalled();

      channel.emit("drain");

      await pollPromise;

      expect(markAsPublishedMock).toHaveBeenCalledWith(
        event.id,
        expect.any(String),
      );
    });

    it("should not wait for drain when publish returns true", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        publishReturnValue: true,
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).toHaveBeenCalledOnce();
      expect(channel.listenerCount("drain")).toBe(0);
    });

    it("should fail when channel emits an error during backpressure", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        autoConfirm: false,
      });

      (channel.publish as Mock).mockImplementation(() => {
        channel.emit("error", new Error("Backpressure channel error"));

        return false;
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).not.toHaveBeenCalled();
      expect(markAsFailedMock).toHaveBeenCalledOnce();

      expect(channel.listenerCount("error")).toBe(0);
      expect(channel.listenerCount("close")).toBe(0);
      expect(channel.listenerCount("drain")).toBe(0);
    });

    it("should fail when channel closes during backpressure", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        autoConfirm: false,
      });

      (channel.publish as Mock).mockImplementation(() => {
        channel.emit("close");

        return false;
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsPublishedMock).not.toHaveBeenCalled();
      expect(markAsFailedMock).toHaveBeenCalledOnce();

      expect(channel.listenerCount("error")).toBe(0);
      expect(channel.listenerCount("close")).toBe(0);
      expect(channel.listenerCount("drain")).toBe(0);
    });
  });

  describe("retry handling", () => {
    it("should calculate exponential backoff using the attempt count", async () => {
      const event = createMockEvent({
        attemptCount: 3,
      });

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Publish failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      vi.spyOn(Math, "random").mockReturnValue(0);

      const initialTime = new Date("2026-11-29T10:00:00.000Z");
      vi.setSystemTime(initialTime);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsFailedMock).toHaveBeenCalledOnce();

      const retryAt = markAsFailedMock.mock.calls[0][4] as Date;

      const expectedDelay =
        env.OUTBOX_RETRY_BASE_DELAY_MS * Math.pow(2, 2);

      const expectedCalculationTime =
  initialTime.getTime() + env.OUTBOX_POLL_INTERVAL_MS;

expect(retryAt.getTime()).toBe(
  expectedCalculationTime + expectedDelay,
);
    });

    it("should add jitter to the retry delay", async () => {
      const event = createMockEvent({
        attemptCount: 1,
      });

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Publish failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      const initialTime = new Date("2026-11-29T10:00:00.000Z");
      vi.setSystemTime(initialTime);

      vi.spyOn(Math, "random").mockReturnValue(0.5);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      const retryAt = markAsFailedMock.mock.calls[0][4] as Date;

      const expectedDelay =
        env.OUTBOX_RETRY_BASE_DELAY_MS +
        env.OUTBOX_RETRY_BASE_DELAY_MS * 0.05;

      const expectedCalculationTime =
  initialTime.getTime() + env.OUTBOX_POLL_INTERVAL_MS;

expect(retryAt.getTime()).toBe(
  expectedCalculationTime + expectedDelay,
);
    });

    it("should cap retry delay at the configured maximum", async () => {
      const event = createMockEvent({
        attemptCount: 30,
      });

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Publish failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      vi.spyOn(Math, "random").mockReturnValue(1);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      const retryAt = markAsFailedMock.mock.calls[0][4] as Date;
      const delay = retryAt.getTime() - Date.now();

      expect(delay).toBeLessThanOrEqual(
        env.OUTBOX_RETRY_MAX_DELAY_MS,
      );
    });

    it("should pass the configured maximum attempts to markAsFailed", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Publish failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsFailedMock).toHaveBeenCalledWith(
        event.id,
        expect.any(String),
        expect.any(Error),
        env.OUTBOX_MAX_ATTEMPTS,
        expect.any(Date),
      );
    });

    it("should handle markAsFailed database errors gracefully", async () => {
      const event = createMockEvent();

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      const channel = createMockChannel({
        confirmCallback: (callback) => {
          callback(new Error("Publish failed"));
        },
      });

      getPublisherChannelMock.mockResolvedValue(channel);

      markAsFailedMock.mockRejectedValueOnce(
        new Error("Database update failed"),
      );

      worker = new OutboxWorker();

      await worker.start();
      await advancePollInterval();

      expect(markAsFailedMock).toHaveBeenCalledOnce();

      await advancePollInterval();

      expect(claimAvailableEventsMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("graceful shutdown", () => {
    it("should wait for active processing before stopping", async () => {
      const event = createMockEvent();

      const markStarted = createDeferred();
      const processingGate = createDeferred();

      registerRelease(processingGate);

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      markAsPublishedMock.mockImplementation(async () => {
        markStarted.resolve();
        await processingGate.promise;
      });

      worker = new OutboxWorker();

      await worker.start();

      const pollPromise = advancePollInterval();

      await markStarted.promise;

      const stopPromise = worker.stop();

      let stopped = false;

      void stopPromise.then(() => {
        stopped = true;
      });

      await Promise.resolve();

      expect(stopped).toBe(false);

      processingGate.resolve();

      await pollPromise;
      await stopPromise;

      expect(stopped).toBe(true);
      expect(markAsPublishedMock).toHaveBeenCalledOnce();
    });

    it("should finish all already claimed events before stopping", async () => {
      const events = [
        createMockEvent({ id: "event-1" }),
        createMockEvent({ id: "event-2" }),
        createMockEvent({ id: "event-3" }),
      ];

      const firstMarkStarted = createDeferred();
      const firstMarkGate = createDeferred();

      registerRelease(firstMarkGate);

      claimAvailableEventsMock.mockResolvedValueOnce(events);

      markAsPublishedMock.mockImplementation(
        async (eventId: string) => {
          if (eventId === "event-1") {
            firstMarkStarted.resolve();
            await firstMarkGate.promise;
          }
        },
      );

      worker = new OutboxWorker();

      await worker.start();

      const pollPromise = advancePollInterval();

      await firstMarkStarted.promise;

      const stopPromise = worker.stop();

      firstMarkGate.resolve();

      await pollPromise;
      await stopPromise;

      expect(markAsPublishedMock).toHaveBeenCalledTimes(3);

      expect(markAsPublishedMock).toHaveBeenNthCalledWith(
        1,
        "event-1",
        expect.any(String),
      );

      expect(markAsPublishedMock).toHaveBeenNthCalledWith(
        2,
        "event-2",
        expect.any(String),
      );

      expect(markAsPublishedMock).toHaveBeenNthCalledWith(
        3,
        "event-3",
        expect.any(String),
      );
    });

    it("should not schedule another poll after shutdown begins", async () => {
      const event = createMockEvent();

      const markStarted = createDeferred();
      const processingGate = createDeferred();

      registerRelease(processingGate);

      claimAvailableEventsMock.mockResolvedValueOnce([event]);

      markAsPublishedMock.mockImplementation(async () => {
        markStarted.resolve();
        await processingGate.promise;
      });

      worker = new OutboxWorker();

      await worker.start();

      const pollPromise = advancePollInterval();

      await markStarted.promise;

      const stopPromise = worker.stop();

      processingGate.resolve();

      await pollPromise;
      await stopPromise;

      await vi.advanceTimersByTimeAsync(
        env.OUTBOX_POLL_INTERVAL_MS * 3,
      );

      expect(claimAvailableEventsMock).toHaveBeenCalledOnce();
    });
  });
});
