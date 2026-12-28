import { Router } from "express";

import {
  createCustomerContactController,
  getContactsByCustomerController,
  updateCustomerContactController,
  deleteCustomerContactController,
  setPrimaryContactController,
} from "@controllers/customer-contact-controller.js";

import { validate } from "@middlewares/validate.js";
import { requireIdempotencyKey } from "@middlewares/idempotency-key.js";

import {
  createCustomerContactSchema,
  getContactsByCustomerSchema,
  customerContactParamsSchema,
  updateCustomerContactSchema,
} from "@validations/customer-contact-schema.js";

const router = Router({ mergeParams: true });

// Create
router.post(
  "/",
  validate(createCustomerContactSchema),
  requireIdempotencyKey,
  createCustomerContactController,
);

// List
router.get(
  "/",
  validate(getContactsByCustomerSchema),
  getContactsByCustomerController,
);

// Update
router.patch(
  "/:contactId",
  validate(updateCustomerContactSchema),
  requireIdempotencyKey,
  updateCustomerContactController,
);

// Delete
router.delete(
  "/:contactId",
  validate(customerContactParamsSchema),
  requireIdempotencyKey,
  deleteCustomerContactController,
);

// Set primary
router.post(
  "/:contactId/set-primary",
  validate(customerContactParamsSchema),
  requireIdempotencyKey,
  setPrimaryContactController,
);

export default router;
