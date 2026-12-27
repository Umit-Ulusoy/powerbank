import type { Channel, Connection } from "amqplib/callback_api";

import { env } from "@config/env.js";
import { channelManager } from "@lib/rabbitmq/channels.js";
import { connectionManager } from "@lib/rabbitmq/connection.js";

const CUSTOMER_EVENTS_QUEUE = "customer.events";
const CUSTOMER_EVENTS_BINDING_KEY = "customer.#";

/**
 * Setup RabbitMQ topology (exchanges, queues, bindings).
 * This is called during initial startup and after successful reconnects.
 */
export async function setupTopology(): Promise<void> {
  console.info("Setting up RabbitMQ topology...");

  const channel = await channelManager.getTopologyChannel();

  await setupTopologyWithChannel(channel);

  console.info("RabbitMQ topology setup complete");
}

/**
 * Register topology setup for automatic recovery after reconnects.
 * This should be called once during application initialization.
 */
export function registerTopologyRecovery(): void {
  connectionManager.registerTopologySetup(async (connection: Connection) => {
    console.info("Recovering RabbitMQ topology after reconnect...");

    await setupTopologyWithConnection(connection);
  });
}

/**
 * Setup complete topology using the provided channel.
 */
async function setupTopologyWithChannel(channel: Channel): Promise<void> {
  await assertExchange(channel);
  await assertQueue(channel);
  await bindQueue(channel);
}

/**
 * Declare the customer events exchange.
 */
async function assertExchange(channel: Channel): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    channel.assertExchange(
      env.RABBITMQ_EXCHANGE,
      "topic",
      {
        durable: true,
        autoDelete: false,
      },
      (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }
    );
  });

  console.info(
    `Exchange '${env.RABBITMQ_EXCHANGE}' asserted successfully`
  );
}

/**
 * Declare the customer events queue.
 */
async function assertQueue(channel: Channel): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    channel.assertQueue(
      CUSTOMER_EVENTS_QUEUE,
      {
        durable: true,
        autoDelete: false,
      },
      (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }
    );
  });

  console.info(`Queue '${CUSTOMER_EVENTS_QUEUE}' asserted successfully`);
}

/**
 * Bind the customer events queue to the customer events exchange.
 */
async function bindQueue(channel: Channel): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    channel.bindQueue(
      CUSTOMER_EVENTS_QUEUE,
      env.RABBITMQ_EXCHANGE,
      CUSTOMER_EVENTS_BINDING_KEY,
      {},
      (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }
    );
  });

  console.info(
    `Queue '${CUSTOMER_EVENTS_QUEUE}' bound with '${CUSTOMER_EVENTS_BINDING_KEY}'`
  );
}

/**
 * Setup topology using a specific connection (for reconnect scenario).
 */
async function setupTopologyWithConnection(
  connection: Connection
): Promise<void> {
  const channel = await new Promise<Channel>((resolve, reject) => {
    connection.createChannel((error, createdChannel) => {
      if (error) {
        reject(error);
      } else if (createdChannel) {
        resolve(createdChannel);
      } else {
        reject(new Error("RabbitMQ returned an empty topology channel"));
      }
    });
  });

  try {
    await setupTopologyWithChannel(channel);

    console.info("RabbitMQ topology recovered successfully");
  } finally {
    await new Promise<void>((resolve, reject) => {
      channel.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
}