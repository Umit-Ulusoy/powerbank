import type { RequestHandler } from "express";

import { AppError } from "@errors/app-error.js";

export const requireIdempotencyKey: RequestHandler = (req, _res, next) => {
  const key = req.get("Idempotency-Key");

  if (!key) {
    return next(
      new AppError(
        "Idempotency-Key header is required.",
        400,
        "IDEMPOTENCY_KEY_REQUIRED",
      ),
    );
  }

  req.idempotencyKey = key;

  next();
};
