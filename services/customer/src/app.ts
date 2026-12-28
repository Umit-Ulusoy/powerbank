
import express from "express";
import helmet from "helmet";
import cors from "cors";
import { rateLimit } from "express-rate-limit";

import { env } from "@config/env.js";
import { errorResponse, successResponse } from "@http/api-response.js";
import { correlationIdMiddleware } from "@middlewares/correlation-id.js";
import errorHandler from "@middlewares/error-handler.js";
import { requestLoggerMiddleware } from "@middlewares/request-logger.js";
import customerRoutes from "@routes/customer-routes.js";
import customerContactRoutes from "@routes/customer-contact-routes.js";

const app = express();

// Security headers
app.use(helmet());

// CORS
const allowedOrigins = env.CORS_ORIGINS;

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests without an Origin header (e.g. service-to-service).
      if (!origin) {
        return callback(null, true);
      }

      return callback(null, allowedOrigins.includes(origin));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Correlation-ID",
      "Idempotency-Key",
    ],
    credentials: false,
  }),
);

app.disable("x-powered-by");

app.use(correlationIdMiddleware);
app.use(requestLoggerMiddleware);

// Rate limiting
const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === "/health",
  handler: (_req, res) => {
    res.status(429).json(
      errorResponse({
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many requests. Please try again later.",
      }),
    );
  },
});

app.use(apiRateLimiter);

// Request body parsing
app.use(express.json({ limit: "1mb" }));

app.use('/api/v1/customers', customerRoutes);
app.use('/api/v1/customers/:customerNumber/contacts', customerContactRoutes);

app.get("/health", (_req, res) => {
  res.status(200).json(
    successResponse({
      status: "ok",
    }),
  );
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json(
    errorResponse({
      code: "ROUTE_NOT_FOUND",
      message: "The requested endpoint was not found.",
    }),
  );
});

// Global error handler
app.use(errorHandler);

export default app;
