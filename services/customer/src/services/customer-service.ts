import { Prisma, type CustomerStatus } from "@/generated/prisma/client.js";

import { CUSTOMER_STATUS_TRANSITIONS } from "@constants/customer-status-transitions.js";

import { AppError } from "@errors/app-error.js";
import { ResourceConflictError } from "@errors/resource-conflict-error.js";
import { ResourceNotFoundError } from "@errors/resource-not-found-error.js";

import { prisma } from "@lib/prisma.js";

import { generateCustomerNumber } from "@helpers/generate-customer-number.js";
import {
  isCustomerContactUniqueConstraintError,
} from "@helpers/prisma-errors.js";

import { executeIdempotently } from "./idempotency-service.js";
import { saveOutboxEvent } from "./outbox-service.js";

export type CreateCustomerInput = {
  firstName: string;
  lastName: string;
  phone: string;
  email?: string;
};

type CreateCustomerResponse = Prisma.InputJsonObject & {
  customer: {
    id: string;
    customerNumber: string;
    firstName: string;
    lastName: string;
    status: "PENDING_VERIFICATION";
    createdAt: string;
  };
};

export async function createCustomer(
  input: CreateCustomerInput,
  idempotencyKey: string,
) {
  return executeIdempotently<CreateCustomerResponse>(
    {
      scope: "POST:/v1/customers",
      idempotencyKey,
      payload: input,
    },
    async (tx) => {
      const customerNumber = generateCustomerNumber();

      const customer = await tx.customer.create({
        data: {
          customerNumber,
          firstName: input.firstName,
          lastName: input.lastName,
          status: "PENDING_VERIFICATION",
        },
      });

      try {
        await tx.customerContact.create({
          data: {
            customerId: customer.id,
            type: "PHONE",
            value: input.phone,
            normalizedValue: input.phone,
            isPrimary: true,
            verifiedAt: null,
          },
        });
      } catch (error) {
        if (isCustomerContactUniqueConstraintError(error)) {
          throw new ResourceConflictError(
            "Phone number",
            "phone",
            "CUSTOMER_CONTACT_ALREADY_EXISTS",
          );
        }

        throw error;
      }

      if (input.email) {
        try {
          await tx.customerContact.create({
            data: {
              customerId: customer.id,
              type: "EMAIL",
              value: input.email,
              normalizedValue: input.email.toLowerCase(),
              isPrimary: true,
              verifiedAt: null,
            },
          });
        } catch (error) {
          if (isCustomerContactUniqueConstraintError(error)) {
            throw new ResourceConflictError(
              "Email address",
              "email",
              "CUSTOMER_CONTACT_ALREADY_EXISTS",
            );
          }

          throw error;
        }
      }

      await tx.customerStatusHistory.create({
        data: {
          customerId: customer.id,
          previousStatus: null,
          newStatus: "PENDING_VERIFICATION",
          reasonCode: "CUSTOMER_REGISTERED",
          actorType: "SYSTEM",
          actorId: null,
        },
      });

      await saveOutboxEvent(tx, {
        aggregateId: customer.id,
        aggregateType: "Customer",
        eventType: "customer.created",
        eventVersion: 1,
        payload: {
          customerId: customer.id,
          customerNumber: customer.customerNumber,
          status: customer.status,
          createdAt: customer.createdAt.toISOString(),
        },
      });

      const body: CreateCustomerResponse = {
        customer: {
          id: customer.id,
          customerNumber: customer.customerNumber,
          firstName: customer.firstName,
          lastName: customer.lastName,
          status: "PENDING_VERIFICATION",
          createdAt: customer.createdAt.toISOString(),
        },
      };

      return {
        statusCode: 201,
        body,
      };
    },
  );
}

export type GetCustomersInput = {
  page?: number;
  limit?: number;
  status?: "PENDING_VERIFICATION" | "ACTIVE" | "SUSPENDED" | "CLOSED";
};

const customerInclude = {
  contacts: {
    select: {
      id: true,
      type: true,
      value: true,
      isPrimary: true,
      verifiedAt: true,
    },
  },
} as const;

export async function getCustomers(input: GetCustomersInput = {}) {
  const page = input.page ?? 1;
  const limit = input.limit ?? 20;

  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new AppError(
      "Invalid pagination parameters.",
      400,
      "INVALID_PAGINATION",
    );
  }

  const where: Prisma.CustomerWhereInput = input.status
    ? { status: input.status }
    : {};

  const [customers, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      include: customerInclude,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.customer.count({ where }),
  ]);

  return {
    customers: customers.map((customer) => ({
      id: customer.id,
      customerNumber: customer.customerNumber,
      firstName: customer.firstName,
      lastName: customer.lastName,
      status: customer.status,
      createdAt: customer.createdAt.toISOString(),
      updatedAt: customer.updatedAt.toISOString(),
      contacts: customer.contacts.map((contact) => ({
        id: contact.id,
        type: contact.type,
        value: contact.value,
        isPrimary: contact.isPrimary,
        verifiedAt: contact.verifiedAt?.toISOString() ?? null,
      })),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

export async function getCustomerByCustomerNumber(
  customerNumber: string,
) {
  const customer = await prisma.customer.findUnique({
    where: { customerNumber },
    include: customerInclude,
  });

  if (!customer) {
    throw new ResourceNotFoundError("Customer", "CUSTOMER_NOT_FOUND");
  }

  return {
    id: customer.id,
    customerNumber: customer.customerNumber,
    firstName: customer.firstName,
    lastName: customer.lastName,
    status: customer.status,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
    contacts: customer.contacts.map((contact) => ({
      id: contact.id,
      type: contact.type,
      value: contact.value,
      isPrimary: contact.isPrimary,
      verifiedAt: contact.verifiedAt?.toISOString() ?? null,
    })),
  };
}

export type UpdateCustomerInput = {
  firstName?: string;
  lastName?: string;
};

export async function updateCustomer(
  customerNumber: string,
  input: UpdateCustomerInput,
  idempotencyKey: string,
) {
  return executeIdempotently<Prisma.InputJsonObject>(
    {
      scope: `PATCH:/v1/customers/${customerNumber}`,
      idempotencyKey,
      payload: input,
    },
    async (tx) => {
      if (Object.keys(input).length === 0) {
        throw new AppError(
          "At least one field must be provided.",
          400,
          "EMPTY_UPDATE",
        );
      }

      const existingCustomer = await tx.customer.findUnique({
        where: { customerNumber },
      });

      if (!existingCustomer) {
        throw new ResourceNotFoundError("Customer", "CUSTOMER_NOT_FOUND");
      }

      if (existingCustomer.status === "CLOSED") {
        throw new ResourceConflictError(
          "Closed customer",
          undefined,
          "CUSTOMER_CLOSED",
        );
      }

      const customer = await tx.customer.update({
        where: { id: existingCustomer.id },
        data: {
          ...(input.firstName !== undefined && {
            firstName: input.firstName,
          }),
          ...(input.lastName !== undefined && {
            lastName: input.lastName,
          }),
          updatedAt: new Date(),
        },
      });

      await saveOutboxEvent(tx, {
        aggregateId: customer.id,
        aggregateType: "Customer",
        eventType: "customer.updated",
        eventVersion: 1,
        payload: {
          customerId: customer.id,
          customerNumber: customer.customerNumber,
          changedFields: Object.keys(input),
          updatedAt: customer.updatedAt.toISOString(),
        },
      });

      const body: Prisma.InputJsonObject = {
        customer: {
          id: customer.id,
          customerNumber: customer.customerNumber,
          firstName: customer.firstName,
          lastName: customer.lastName,
          status: customer.status,
          updatedAt: customer.updatedAt.toISOString(),
        },
      };

      return {
        statusCode: 200,
        body,
      };
    },
  );
}

type ChangeCustomerStatusInput = {
  customerNumber: string;
  newStatus: CustomerStatus;
  allowedFrom: readonly CustomerStatus[];
  eventType:
    | "customer.activated"
    | "customer.deactivated"
    | "customer.closed";
  reasonCode:
    | "CUSTOMER_ACTIVATED"
    | "CUSTOMER_DEACTIVATED"
    | "CUSTOMER_CLOSED";
  scope: string;
  idempotencyKey: string;
};

async function changeCustomerStatus({
  customerNumber,
  newStatus,
  allowedFrom,
  eventType,
  reasonCode,
  scope,
  idempotencyKey,
}: ChangeCustomerStatusInput) {
  return executeIdempotently<Prisma.InputJsonObject>(
    {
      scope,
      idempotencyKey,
      payload: { customerNumber, newStatus },
    },
    async (tx) => {
      const existingCustomer = await tx.customer.findUnique({
        where: { customerNumber },
      });

      if (!existingCustomer) {
        throw new ResourceNotFoundError("Customer", "CUSTOMER_NOT_FOUND");
      }

      const previousStatus = existingCustomer.status;

      if (
        !allowedFrom.includes(previousStatus) ||
        !CUSTOMER_STATUS_TRANSITIONS[previousStatus].includes(newStatus)
      ) {
        throw new AppError(
          `Cannot change status from ${previousStatus} to ${newStatus}.`,
          409,
          "INVALID_CUSTOMER_STATUS_TRANSITION",
        );
      }

      // Statü arada değiştiyse hiçbir satır güncellenmez.
      const { count } = await tx.customer.updateMany({
        where: { id: existingCustomer.id, status: previousStatus },
        data: { status: newStatus },
      });

      if (count !== 1) {
        throw new AppError(
          "Customer status was changed concurrently.",
          409,
          "CUSTOMER_STATUS_CONFLICT",
        );
      }

      const customer = await tx.customer.findUniqueOrThrow({
        where: { id: existingCustomer.id },
      });

      await tx.customerStatusHistory.create({
        data: {
          customerId: customer.id,
          previousStatus,
          newStatus,
          reasonCode,
          actorType: "SYSTEM",
          actorId: null,
        },
      });

      await saveOutboxEvent(tx, {
        aggregateId: customer.id,
        aggregateType: "Customer",
        eventType,
        eventVersion: 1,
        payload: {
          customerId: customer.id,
          customerNumber: customer.customerNumber,
          previousStatus,
          newStatus,
          updatedAt: customer.updatedAt.toISOString(),
        },
      });

      const body: Prisma.InputJsonObject = {
        customer: {
          id: customer.id,
          customerNumber: customer.customerNumber,
          status: customer.status,
          updatedAt: customer.updatedAt.toISOString(),
        },
      };

      return {
        statusCode: 200,
        body,
      };
    },
  );
}

export async function activateCustomer(
  customerNumber: string,
  idempotencyKey: string,
) {
  return changeCustomerStatus({
    customerNumber,
    newStatus: "ACTIVE",
    allowedFrom: ["SUSPENDED"],
    eventType: "customer.activated",
    reasonCode: "CUSTOMER_ACTIVATED",
    scope: `POST:/v1/customers/${customerNumber}/active`,
    idempotencyKey,
  });
}

export async function deactivateCustomer(
  customerNumber: string,
  idempotencyKey: string,
) {
  return changeCustomerStatus({
    customerNumber,
    newStatus: "SUSPENDED",
    allowedFrom: ["ACTIVE"],
    eventType: "customer.deactivated",
    reasonCode: "CUSTOMER_DEACTIVATED",
    scope: `POST:/v1/customers/${customerNumber}/suspended`,
    idempotencyKey,
  });
}

export async function deleteCustomer(
  customerNumber: string,
  idempotencyKey: string,
) {
  return executeIdempotently<Prisma.InputJsonObject>(
    {
      scope: `DELETE:/v1/customers/${customerNumber}`,
      idempotencyKey,
      payload: { customerNumber },
    },
    async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { customerNumber },
      });

      if (!customer) {
        throw new ResourceNotFoundError("Customer", "CUSTOMER_NOT_FOUND");
      }

      const deletedAt = new Date();

      await saveOutboxEvent(tx, {
        aggregateId: customer.id,
        aggregateType: "Customer",
        eventType: "customer.deleted",
        eventVersion: 1,
        payload: {
          customerId: customer.id,
          customerNumber: customer.customerNumber,
          deletedAt: deletedAt.toISOString(),
        },
      });

      await tx.customerContact.deleteMany({
        where: { customerId: customer.id },
      });

      await tx.customerStatusHistory.deleteMany({
        where: { customerId: customer.id },
      });

      await tx.customer.delete({
        where: { id: customer.id },
      });

      const body: Prisma.InputJsonObject = {
        customer: {
          id: customer.id,
          customerNumber: customer.customerNumber,
          deletedAt: deletedAt.toISOString(),
        },
      };

      return {
        statusCode: 200,
        body,
      };
    },
  );
}
