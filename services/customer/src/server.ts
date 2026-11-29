
import "dotenv/config";
import { createServer, type Server } from "node:http";

import app from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import {
  channelManager,
  connectionManager,
  registerTopologyRecovery,
  setupTopology,
} from "./lib/rabbitmq/index.js";
import { OutboxWorker } from "./workers/outbox-worker.js";

let server: Server | undefined;
let outboxWorker: OutboxWorker | undefined;
let isShuttingDown = false;

async function startServer(): Promise<void> {
  await prisma.$connect();

  if (isShuttingDown) {
    throw new Error("Application is shutting down");
  }

  registerTopologyRecovery();

  await connectionManager.connect();

  if (isShuttingDown) {
    throw new Error("Application is shutting down");
  }

  await setupTopology();

  if (isShuttingDown) {
    throw new Error("Application is shutting down");
  }

  const worker = new OutboxWorker();
  outboxWorker = worker;

  await worker.start();

  if (isShuttingDown) {
    throw new Error("Application is shutting down");
  }

  const httpServer = createServer(app);
  server = httpServer;

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);

    httpServer.listen(env.PORT, () => {
      httpServer.removeListener("error", reject);
      resolve();
    });
  });

  logger.info({
    msg: "Customer service listening",
    port: env.PORT,
  });
}

async function cleanup(): Promise<void> {
  const cleanupTasks = [
    {
      name: "Outbox worker",
      execute: async () => {
        if (!outboxWorker) return;

        const worker = outboxWorker;
        outboxWorker = undefined;

        await worker.stop();
      },
    },
    {
      name: "HTTP server",
      execute: async () => {
        if (!server) return;

        const httpServer = server;
        server = undefined;

        if (!httpServer.listening) return;

        await new Promise<void>((resolve, reject) => {
          httpServer.close((error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
        });
      },
    },
    {
      name: "RabbitMQ channels",
      execute: () => channelManager.closeAll(),
    },
    {
      name: "RabbitMQ connection",
      execute: () => connectionManager.close(),
    },
    {
      name: "Prisma",
      execute: () => prisma.$disconnect(),
    },
  ];

  let hasError = false;

  for (const task of cleanupTasks) {
    try {
      await task.execute();
      logger.info({ msg: "Cleanup completed", task: task.name });
    } catch (error) {
      hasError = true;
      logger.error({
        msg: "Cleanup failed",
        task: task.name,
        err: error,
      });
    }
  }

  if (hasError) {
    process.exitCode = 1;
  }
}

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;

  logger.info({ msg: "Shutting down gracefully", signal });

  await cleanup();

  if (process.exitCode !== 1) {
    logger.info("Customer service shut down successfully");
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

startServer().catch(async (error: unknown) => {
  logger.fatal({
    msg: "Failed to start Customer service",
    err: error,
  });

  isShuttingDown = true;

  await cleanup();

  process.exitCode = 1;
});
