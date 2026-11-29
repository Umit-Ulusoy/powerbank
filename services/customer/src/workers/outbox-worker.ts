
import { randomUUID } from "crypto";
import type { ConfirmChannel } from "amqplib/callback_api";

import type { OutboxEvent } from "../generated/prisma/client.js";
import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { channelManager } from "../lib/rabbitmq/channels.js";
import {
  claimAvailableEvents,
  markAsPublished,
  markAsFailed,
} from "../services/outbox-service.js";

type WorkerState = "idle" | "running" | "stopping" | "stopped";

interface ConfirmationWaiter {
  promise: Promise<void>;
  complete: (error: Error | null) => void;
  cancel: () => void;
}

interface DrainWaiter {
  promise: Promise<void>;
  cancel: () => void;
}

export class OutboxWorker {
  private readonly workerId: string;
  private state: WorkerState = "idle";
  private pollingTimeout: NodeJS.Timeout | null = null;
  private processingPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;

  constructor() {
    this.workerId = randomUUID();
  }

  /**
   * Starts the worker's polling loop.
   *
   * The worker will continuously claim and process events until stopped.
   */
  public async start(): Promise<void> {
    if (this.state !== "idle") {
      logger.warn(
        { workerId: this.workerId, state: this.state },
        "Worker start called but worker is not idle.",
      );
      return;
    }

    this.state = "running";

    logger.info(
      {
        workerId: this.workerId,
        batchSize: env.OUTBOX_BATCH_SIZE,
        pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
        leaseDurationMs: env.OUTBOX_LEASE_DURATION_MS,
      },
      "Outbox worker started.",
    );

    this.scheduleNextPoll();
  }

  /**
   * Initiates graceful shutdown.
   *
   * Stops scheduling new polls and waits for the current processing to complete.
   * Concurrent stop calls share the same shutdown promise.
   */
  public stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    if (this.state === "stopped") {
      return Promise.resolve();
    }

    logger.info({ workerId: this.workerId }, "Stopping outbox worker...");

    this.state = "stopping";

    if (this.pollingTimeout) {
      clearTimeout(this.pollingTimeout);
      this.pollingTimeout = null;
    }

    this.stopPromise = (async () => {
      if (this.processingPromise) {
        await this.processingPromise;
      }

      this.state = "stopped";

      logger.info({ workerId: this.workerId }, "Outbox worker stopped.");
    })();

    return this.stopPromise;
  }

  /**
   * Schedules the next polling cycle.
   */
  private scheduleNextPoll(): void {
    if (this.state !== "running") {
      return;
    }

    this.pollingTimeout = setTimeout(() => {
      this.pollingTimeout = null;

      this.poll().catch((error) => {
        logger.error(
          { workerId: this.workerId, error },
          "Unexpected error in polling loop.",
        );
      });
    }, env.OUTBOX_POLL_INTERVAL_MS);
  }

  /**
   * Executes a single polling cycle.
   *
   * Claims events, processes them sequentially, and schedules the next poll.
   */
  private async poll(): Promise<void> {
    if (this.state !== "running") {
      return;
    }

    this.processingPromise = this.processEvents();

    try {
      await this.processingPromise;
    } finally {
      this.processingPromise = null;
      this.scheduleNextPoll();
    }
  }

  /**
   * Claims and processes a batch of events.
   */
  private async processEvents(): Promise<void> {
    if (this.state !== "running") {
      return;
    }

    let events: OutboxEvent[];

    try {
      events = await claimAvailableEvents(
        this.workerId,
        env.OUTBOX_BATCH_SIZE,
        env.OUTBOX_LEASE_DURATION_MS,
      );
    } catch (error) {
      logger.error(
        { workerId: this.workerId, error },
        "Failed to claim events.",
      );
      return;
    }

    if (events.length === 0) {
      return;
    }

    logger.debug(
      { workerId: this.workerId, eventCount: events.length },
      "Claimed events for processing.",
    );

    for (const event of events) {
      await this.processEvent(event);
    }
  }

  /**
   * Processes a single event by publishing it to RabbitMQ.
   */
  private async processEvent(event: OutboxEvent): Promise<void> {
    try {
      const channel = await channelManager.getPublisherChannel();

      await this.publishEvent(channel, event);

      await markAsPublished(event.id, this.workerId);

      logger.info(
        {
          workerId: this.workerId,
          eventId: event.id,
          eventType: event.eventType,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
        },
        "Event published successfully.",
      );
    } catch (error) {
      await this.handlePublishFailure(event, error);
    }
  }

  /**
   * Publishes an event to RabbitMQ and waits for both:
   * - Publisher confirmation.
   * - Drain event when backpressure occurs.
   */
  private async publishEvent(
    channel: ConfirmChannel,
    event: OutboxEvent,
  ): Promise<void> {
    const routingKey = this.buildRoutingKey(event);
    const messageBuffer = Buffer.from(JSON.stringify(event.payload));
    const metadata = event.metadata as Record<string, unknown> | null;

    // Register both waiters before publishing to avoid missing synchronous events.
    const confirmation = this.createConfirmationWaiter(channel);
    const drain = this.createDrainWaiter(channel);

    try {
      const writeSuccess = channel.publish(
        env.RABBITMQ_EXCHANGE,
        routingKey,
        messageBuffer,
        {
          persistent: true,
          contentType: "application/json",
          messageId: event.id,
          timestamp: event.createdAt.getTime(),
          headers: {
            eventType: event.eventType,
            eventVersion: event.eventVersion,
            aggregateType: event.aggregateType,
            aggregateId: event.aggregateId,
            ...(metadata?.correlationId
              ? { correlationId: metadata.correlationId }
              : {}),
          },
        },
        (error) => {
          confirmation.complete(error ?? null);
        },
      );

      // A successful write does not require waiting for drain.
      if (writeSuccess) {
        drain.cancel();
      }

      // Both conditions must be satisfied before considering the event published.
      await Promise.all([confirmation.promise, drain.promise]);
    } catch (error) {
      // Remove remaining listeners if either operation fails.
      confirmation.cancel();
      drain.cancel();

      throw error;
    }
  }

  /**
   * Creates a waiter for RabbitMQ publisher confirmation.
   *
   * Also rejects when the channel emits an error or closes before confirmation.
   */
  private createConfirmationWaiter(
    channel: ConfirmChannel,
  ): ConfirmationWaiter {
    let resolvePromise!: () => void;
    let rejectPromise!: (error: Error) => void;
    let settled = false;

    const cleanup = () => {
      channel.removeListener("error", onError);
      channel.removeListener("close", onClose);
    };

    const resolve = () => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      resolvePromise();
    };

    const reject = (error: Error) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      rejectPromise(error);
    };

    const onError = (error: Error) => {
      reject(
        new Error(`Channel error during publisher confirmation: ${error.message}`),
      );
    };

    const onClose = () => {
      reject(new Error("Channel closed before publisher confirmation."));
    };

    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    channel.once("error", onError);
    channel.once("close", onClose);

    return {
      promise,

      complete: (error) => {
        if (error) {
          reject(
            new Error(`Publisher confirmation failed: ${error.message}`),
          );
        } else {
          resolve();
        }
      },

      cancel: () => {
        resolve();
      },
    };
  }

  /**
   * Creates a waiter for the drain event.
   *
   * Resolves immediately when cancelled because backpressure did not occur
   * or another operation has already failed.
   */
  private createDrainWaiter(channel: ConfirmChannel): DrainWaiter {
    let resolvePromise!: () => void;
    let rejectPromise!: (error: Error) => void;
    let settled = false;

    const cleanup = () => {
      channel.removeListener("drain", onDrain);
      channel.removeListener("error", onError);
      channel.removeListener("close", onClose);
    };

    const resolve = () => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      resolvePromise();
    };

    const reject = (error: Error) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      rejectPromise(error);
    };

    const onDrain = () => {
      resolve();
    };

    const onError = (error: Error) => {
      reject(
        new Error(`Channel error during backpressure: ${error.message}`),
      );
    };

    const onClose = () => {
      reject(new Error("Channel closed during backpressure."));
    };

    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    channel.once("drain", onDrain);
    channel.once("error", onError);
    channel.once("close", onClose);

    return {
      promise,
      cancel: resolve,
    };
  }

  /**
   * Builds the routing key for an event.
   *
   * Format: {aggregateType}.{eventType}
   */
  private buildRoutingKey(event: OutboxEvent): string {
    return `${event.aggregateType}.${event.eventType}`;
  }

  /**
   * Handles event publishing failures.
   *
   * Calculates retry delay and marks the event as failed.
   */
  private async handlePublishFailure(
    event: OutboxEvent,
    error: unknown,
  ): Promise<void> {
    logger.error(
      {
        workerId: this.workerId,
        eventId: event.id,
        eventType: event.eventType,
        attemptCount: event.attemptCount,
        error,
      },
      "Failed to publish event.",
    );

    const nextRetryAt = this.calculateNextRetryAt(event.attemptCount);

    try {
      await markAsFailed(
        event.id,
        this.workerId,
        error,
        env.OUTBOX_MAX_ATTEMPTS,
        nextRetryAt,
      );
    } catch (markError) {
      logger.error(
        {
          workerId: this.workerId,
          eventId: event.id,
          error: markError,
        },
        "Failed to mark event as failed.",
      );
    }
  }

  /**
   * Calculates the next retry time using exponential backoff with jitter.
   *
   * Formula: baseDelay * (2 ^ (attemptCount - 1)) + jitter
   * Result is capped at maxDelay.
   */
  private calculateNextRetryAt(attemptCount: number): Date {
    const baseDelay = env.OUTBOX_RETRY_BASE_DELAY_MS;
    const maxDelay = env.OUTBOX_RETRY_MAX_DELAY_MS;

    const exponentialDelay = baseDelay * Math.pow(2, attemptCount - 1);
    const jitter = Math.random() * baseDelay * 0.1;
    const totalDelay = Math.min(exponentialDelay + jitter, maxDelay);

    return new Date(Date.now() + totalDelay);
  }
}
