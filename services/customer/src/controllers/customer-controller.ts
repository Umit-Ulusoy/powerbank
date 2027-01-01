import type { Request, Response, NextFunction } from "express";

import { AppError } from "@errors/app-error.js";
import { successResponse } from "@http/api-response.js";

import {
  createCustomer,
  getCustomers,
  getCustomerByCustomerNumber,
  getCustomerStatusHistory,
  updateCustomer,
  activateCustomer,
  suspendCustomer,
  closeCustomer,
  type CreateCustomerInput,
  type GetCustomersInput,
  type UpdateCustomerInput,
  type PaginationInput,
} from "@services/customer-service.js";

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

export async function createCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const input = req.validated?.body as CreateCustomerInput;
    const idempotencyKey = req.idempotencyKey as string;

    const result = await createCustomer(input, idempotencyKey);

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}

export async function getCustomersController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const query = req.validated?.query as GetCustomersInput | undefined;

    const result = await getCustomers(query);

    return res.status(200).json(successResponse(result));
  } catch (error) {
    next(error);
  }
}

export async function getCustomerByCustomerNumberController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);

    const result = await getCustomerByCustomerNumber(customerNumber);

    return res.status(200).json(successResponse(result));
  } catch (error) {
    next(error);
  }
}

export async function getCustomerStatusHistoryController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const query = req.validated?.query as PaginationInput | undefined;

    const result = await getCustomerStatusHistory(customerNumber, query);

    return res.status(200).json(successResponse(result));
  } catch (error) {
    next(error);
  }
}

export async function updateCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const input = req.validated?.body as UpdateCustomerInput;
    const idempotencyKey = req.idempotencyKey as string;

    const result = await updateCustomer(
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

export async function activateCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const idempotencyKey = req.idempotencyKey as string;

    const result = await activateCustomer(
      customerNumber,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}

export async function suspendCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const idempotencyKey = req.idempotencyKey as string;

    const result = await suspendCustomer(
      customerNumber,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}

export async function closeCustomerController(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const customerNumber = getCustomerNumber(req);
    const idempotencyKey = req.idempotencyKey as string;

    const result = await closeCustomer(
      customerNumber,
      idempotencyKey,
    );

    return res
      .status(result.statusCode)
      .json(successResponse(result.body));
  } catch (error) {
    next(error);
  }
}
