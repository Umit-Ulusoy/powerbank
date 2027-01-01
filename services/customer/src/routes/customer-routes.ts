import { Router } from "express";

import {
  createCustomerController,
  getCustomersController,
  getCustomerByCustomerNumberController,
  getCustomerStatusHistoryController,
  updateCustomerController,
  activateCustomerController,
  suspendCustomerController,
  closeCustomerController,
} from "@controllers/customer-controller.js";

import { validate } from "@middlewares/validate.js";
import { requireIdempotencyKey } from "@middlewares/idempotency-key.js";

import {
  createCustomerSchema,
  getCustomersSchema,
  customerNumberParamsSchema,
  getStatusHistorySchema,
  updateCustomerSchema,
} from "@validations/customer-schema.js";

const router = Router();

// Create
router.post(
  "/",
  validate(createCustomerSchema),
  requireIdempotencyKey,
  createCustomerController,
);

// List
router.get(
  "/",
  validate(getCustomersSchema),
  getCustomersController,
);

// Get by customer number
router.get(
  "/:customerNumber",
  validate(customerNumberParamsSchema),
  getCustomerByCustomerNumberController,
);

// Get status history
router.get(
  "/:customerNumber/status-history",
  validate(getStatusHistorySchema),
  getCustomerStatusHistoryController,
);

// Update
router.patch(
  "/:customerNumber",
  validate(updateCustomerSchema),
  requireIdempotencyKey,
  updateCustomerController,
);

// Activate
router.post(
  "/:customerNumber/activate",
  validate(customerNumberParamsSchema),
  requireIdempotencyKey,
  activateCustomerController,
);

// Suspend
router.post(
  "/:customerNumber/suspend",
  validate(customerNumberParamsSchema),
  requireIdempotencyKey,
  suspendCustomerController,
);

// Close
router.post(
  "/:customerNumber/close",
  validate(customerNumberParamsSchema),
  requireIdempotencyKey,
  closeCustomerController,
);

export default router;
