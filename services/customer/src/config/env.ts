
import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .default(3001),

  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),

  DATABASE_URL: z.string().url(),

  RABBITMQ_URL: z
    .string()
    .url()
    .refine(
      (url) => url.startsWith("amqp://") || url.startsWith("amqps://"),
      {
        message: "RABBITMQ_URL must start with amqp:// or amqps://",
      }
    ),

  RABBITMQ_EXCHANGE: z.string().min(1),

  OUTBOX_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(50),

  OUTBOX_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(1000),

  OUTBOX_LEASE_DURATION_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300000)
    .default(30000),

  OUTBOX_MAX_ATTEMPTS: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(5),

  OUTBOX_RETRY_BASE_DELAY_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(1000),

  OUTBOX_RETRY_MAX_DELAY_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(3600000)
    .default(60000),

  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean)
    )
    .pipe(z.array(z.string().url())),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error("Invalid environment configuration:", parsedEnv.error.issues);
  throw new Error("Environment configuration is invalid.");
}

export const env = parsedEnv.data;
