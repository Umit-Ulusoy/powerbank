import { Router } from "express";

import {
  createCustomerController,
  getCustomersController,
  getCustomerByCustomerNumberController,
  updateCustomerController,
  activateCustomerController,
  suspendCustomerController,
  deleteCustomerController,
} from "@controllers/customer-controller.js";

import { validate } from "@middlewares/validate.js";
import { requireIdempotencyKey } from "@middlewares/idempotency-key.js";

import {
  createCustomerSchema,
  getCustomersSchema,
  customerNumberParamsSchema,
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

// Delete
router.delete(
  "/:customerNumber",
  validate(customerNumberParamsSchema),
  requireIdempotencyKey,
  deleteCustomerController,
);

export default router;
