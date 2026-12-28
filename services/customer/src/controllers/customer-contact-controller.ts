import type { Request, Response, NextFunction } from "express";

import { AppError } from "@errors/app-error.js";
import { successResponse } from "@http/api-response.js";

import {
  createCustomerContact,
  getContactsByCustomer,
  updateCustomerContact,
  deleteCustomerContact,
  setPrimaryContact,
  type CreateCustomerContactInput,
  type UpdateCustomerContactInput,
} from "@services/customer-contact-service.js";

function getCustomerNumber(req: Request): string {
  const customerNumber = req.validated?.params?.customerNumber;

  if (typeof customerNumber !== "string") {
    throw new AppError(
      "Customer number is missing.",
      500,
      "CUSTOMER_NUMBER_MISSING",
    );
  }

  return customerNumber;
}

function getContactId(req: Request): string {
  const contactId = req.validated?.params?.contactId;

  if (typeof contactId !== "string") {
    throw new AppError(
      "Contact ID is missing.",
      500,
      "CONTACT_ID_MISSING",
    );
  }

  return contactId;
}

export async function createCustomerContactController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const input = req.validated?.body as CreateCustomerContactInput;
    const idempotencyKey = req.idempotencyKey as string;

    const result = await createCustomerContact(
      customerNumber,
      input,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}

export async function getContactsByCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);

    const result = await getContactsByCustomer(customerNumber);

    return res.status(200).json(successResponse(result));
  } catch (error) {
    next(error);
  }
}

export async function updateCustomerContactController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const contactId = getContactId(req);
    const input = req.validated?.body as UpdateCustomerContactInput;
    const idempotencyKey = req.idempotencyKey as string;

    const result = await updateCustomerContact(
      customerNumber,
      contactId,
      input,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}

export async function deleteCustomerContactController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const contactId = getContactId(req);
    const idempotencyKey = req.idempotencyKey as string;

    const result = await deleteCustomerContact(
      customerNumber,
      contactId,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}

export async function setPrimaryContactController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const contactId = getContactId(req);
    const idempotencyKey = req.idempotencyKey as string;

    const result = await setPrimaryContact(
      customerNumber,
      contactId,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}
