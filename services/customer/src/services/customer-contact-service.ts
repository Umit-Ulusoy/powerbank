import { Prisma } from "@/generated/prisma/client.js";

import { ResourceNotFoundError } from "@errors/resource-not-found-error.js";
import { ResourceConflictError } from "@errors/resource-conflict-error.js";
import { AppError } from "@errors/app-error.js";
import { prisma } from "@lib/prisma.js";

import {
  isCustomerContactUniqueConstraintError,
} from "@helpers/prisma-errors.js";

import { executeIdempotently } from "./idempotency-service.js";
import { saveOutboxEvent } from "./outbox-service.js";

export type ContactType = "EMAIL" | "PHONE";

export type CreateCustomerContactInput = {
  type: ContactType;
  value: string;
};

export type UpdateCustomerContactInput = {
  value: string;
};

function normalizeContactValue(type: ContactType, value: string): string {
  return type === "EMAIL" ? value.toLowerCase() : value;
}


function formatContact(contact: {
  id: string;
  type: string;
  value: string;
  isPrimary: boolean;
  verifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: contact.id,
    type: contact.type,
    value: contact.value,
    isPrimary: contact.isPrimary,
    verifiedAt: contact.verifiedAt?.toISOString() ?? null,
    createdAt: contact.createdAt.toISOString(),
    updatedAt: contact.updatedAt.toISOString(),
  };
}

/**
 * Resolves a customer by customerNumber within a transaction.
 * Throws ResourceNotFoundError if the customer does not exist.
 */
async function resolveCustomer(
  tx: Prisma.TransactionClient,
  customerNumber: string,
) {
  const customer = await tx.customer.findUnique({
    where: { customerNumber },
  });

  if (!customer) {
    throw new ResourceNotFoundError("Customer");
  }

  return customer;
}

/**
 * Resolves a contact by id, verifying it belongs to the given customer.
 * Throws ResourceNotFoundError if the contact does not exist or belongs
 * to a different customer.
 */
async function resolveContact(
  tx: Prisma.TransactionClient,
  customerId: string,
  contactId: string,
) {
  const contact = await tx.customerContact.findUnique({
    where: { id: contactId },
  });

  if (!contact || contact.customerId !== customerId) {
    throw new ResourceNotFoundError("Contact");
  }

  return contact;
}

type CreateCustomerContactResponse = Prisma.InputJsonObject & {
  contact: {
    id: string;
    type: string;
    value: string;
    isPrimary: boolean;
    verifiedAt: null;
    createdAt: string;
    updatedAt: string;
  };
};

export async function createCustomerContact(
  customerNumber: string,
  input: CreateCustomerContactInput,
  idempotencyKey: string,
) {
  try {
    return await executeIdempotently<CreateCustomerContactResponse>(
      {
        scope: `POST:/v1/customers/${customerNumber}/contacts`,
        idempotencyKey,
        payload: input,
      },
      async (tx) => {
        const customer = await resolveCustomer(tx, customerNumber);

        if (customer.status === "CLOSED") {
          throw new AppError(
            "Contacts cannot be added to a closed customer.",
            409,
            "CUSTOMER_CLOSED",
          );
        }

        const normalizedValue = normalizeContactValue(
          input.type,
          input.value,
        );

        const existingTypeCount = await tx.customerContact.count({
          where: {
            customerId: customer.id,
            type: input.type,
          },
        });

        const isPrimary = existingTypeCount === 0;

        const contact = await tx.customerContact.create({
          data: {
            customerId: customer.id,
            type: input.type,
            value: input.value,
            normalizedValue,
            isPrimary,
            verifiedAt: null,
          },
        });

        await saveOutboxEvent(tx, {
          aggregateId: customer.id,
          aggregateType: "Customer",
          eventType: "customer.contact.created",
          eventVersion: 1,
          payload: {
            customerId: customer.id,
            customerNumber: customer.customerNumber,
            contactId: contact.id,
            type: contact.type,
            isPrimary: contact.isPrimary,
            createdAt: contact.createdAt.toISOString(),
          },
        });

        const body: CreateCustomerContactResponse = {
          contact: {
            id: contact.id,
            type: contact.type,
            value: contact.value,
            isPrimary: contact.isPrimary,
            verifiedAt: null,
            createdAt: contact.createdAt.toISOString(),
            updatedAt: contact.updatedAt.toISOString(),
          },
        };

        return {
          statusCode: 201,
          body,
        };
      },
    );
  } catch (error) {
    if (isCustomerContactUniqueConstraintError(error)) {
      throw new ResourceConflictError(
        input.type === "EMAIL" ? "Email address" : "Phone number",
      );
    }

    throw error;
  }
}

export async function getContactsByCustomer(customerNumber: string) {
  const customer = await prisma.customer.findUnique({
    where: { customerNumber },
  });

  if (!customer) {
    throw new ResourceNotFoundError("Customer");
  }

  const contacts = await prisma.customerContact.findMany({
    where: { customerId: customer.id },
    orderBy: [{ type: "asc" }, { createdAt: "asc" }],
  });

  return {
    contacts: contacts.map(formatContact),
  };
}

type UpdateCustomerContactResponse = Prisma.InputJsonObject & {
  contact: {
    id: string;
    type: string;
    value: string;
    isPrimary: boolean;
    verifiedAt: null;
    createdAt: string;
    updatedAt: string;
  };
};

export async function updateCustomerContact(
  customerNumber: string,
  contactId: string,
  input: UpdateCustomerContactInput,
  idempotencyKey: string,
) {
  try {
    return await executeIdempotently<UpdateCustomerContactResponse>(
      {
        scope: `PATCH:/v1/customers/${customerNumber}/contacts/${contactId}`,
        idempotencyKey,
        payload: input,
      },
      async (tx) => {
        const customer = await resolveCustomer(tx, customerNumber);

        if (customer.status === "CLOSED") {
          throw new AppError(
            "Contacts of a closed customer cannot be updated.",
            409,
            "CUSTOMER_CLOSED",
          );
        }

        const existing = await resolveContact(tx, customer.id, contactId);

        const normalizedValue = normalizeContactValue(
          existing.type as ContactType,
          input.value,
        );

        const contact = await tx.customerContact.update({
          where: { id: existing.id },
          data: {
            value: input.value,
            normalizedValue,
            verifiedAt: null,
          },
        });

        await saveOutboxEvent(tx, {
          aggregateId: customer.id,
          aggregateType: "Customer",
          eventType: "customer.contact.updated",
          eventVersion: 1,
          payload: {
            customerId: customer.id,
            customerNumber: customer.customerNumber,
            contactId: contact.id,
            type: contact.type,
            updatedAt: contact.updatedAt.toISOString(),
          },
        });

        const body: UpdateCustomerContactResponse = {
          contact: {
            id: contact.id,
            type: contact.type,
            value: contact.value,
            isPrimary: contact.isPrimary,
            verifiedAt: null,
            createdAt: contact.createdAt.toISOString(),
            updatedAt: contact.updatedAt.toISOString(),
          },
        };

        return {
          statusCode: 200,
          body,
        };
      },
    );
  } catch (error) {
    if (isCustomerContactUniqueConstraintError(error)) {
      throw new ResourceConflictError("Contact value");
    }

    throw error;
  }
}

type DeleteCustomerContactResponse = Prisma.InputJsonObject & {
  contact: {
    id: string;
    deletedAt: string;
  };
};

export async function deleteCustomerContact(
  customerNumber: string,
  contactId: string,
  idempotencyKey: string,
) {
  return executeIdempotently<DeleteCustomerContactResponse>(
    {
      scope: `DELETE:/v1/customers/${customerNumber}/contacts/${contactId}`,
      idempotencyKey,
      payload: { contactId },
    },
    async (tx) => {
      const customer = await resolveCustomer(tx, customerNumber);

      const contact = await resolveContact(tx, customer.id, contactId);

      const typeContactCount = await tx.customerContact.count({
        where: { customerId: customer.id, type: contact.type },
      });

      if (typeContactCount <= 1) {
        throw new AppError(
          `The last ${contact.type.toLowerCase()} contact cannot be deleted. A customer must have at least one ${contact.type.toLowerCase()} contact.`,
          409,
          "LAST_CONTACT_OF_TYPE_DELETION",
        );
      }

      if (contact.isPrimary) {
const nextPrimary = await tx.customerContact.findFirst({
  where: {
    customerId: customer.id,
    type: contact.type,
    id: { not: contact.id },
  },
  orderBy: [
    { createdAt: "asc" },
    { id: "asc" },
  ],
});

        if (nextPrimary) {
          await tx.customerContact.update({
            where: { id: nextPrimary.id },
            data: { isPrimary: true },
          });
        }
      }

      const deletedAt = new Date();

      await saveOutboxEvent(tx, {
        aggregateId: customer.id,
        aggregateType: "Customer",
        eventType: "customer.contact.deleted",
        eventVersion: 1,
        payload: {
          customerId: customer.id,
          customerNumber: customer.customerNumber,
          contactId: contact.id,
          type: contact.type,
          deletedAt: deletedAt.toISOString(),
        },
      });

      await tx.customerContact.delete({
        where: { id: contact.id },
      });

      const body: DeleteCustomerContactResponse = {
        contact: {
          id: contact.id,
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

type SetPrimaryContactResponse = Prisma.InputJsonObject & {
  contact: {
    id: string;
    type: string;
    value: string;
    isPrimary: true;
    updatedAt: string;
  };
};

export async function setPrimaryContact(
  customerNumber: string,
  contactId: string,
  idempotencyKey: string,
) {
  return executeIdempotently<SetPrimaryContactResponse>(
    {
      scope: `POST:/v1/customers/${customerNumber}/contacts/${contactId}/set-primary`,
      idempotencyKey,
      payload: { contactId },
    },
    async (tx) => {
      const customer = await resolveCustomer(tx, customerNumber);

      const contact = await resolveContact(tx, customer.id, contactId);

      if (contact.isPrimary) {
        throw new AppError(
          "This contact is already the primary contact.",
          409,
          "CONTACT_ALREADY_PRIMARY",
        );
      }

      await tx.customerContact.updateMany({
        where: {
          customerId: customer.id,
          type: contact.type,
          isPrimary: true,
        },
        data: { isPrimary: false },
      });

      const updated = await tx.customerContact.update({
        where: { id: contact.id },
        data: { isPrimary: true },
      });

      await saveOutboxEvent(tx, {
        aggregateId: customer.id,
        aggregateType: "Customer",
        eventType: "customer.contact.primary_set",
        eventVersion: 1,
        payload: {
          customerId: customer.id,
          customerNumber: customer.customerNumber,
          contactId: updated.id,
          type: updated.type,
          updatedAt: updated.updatedAt.toISOString(),
        },
      });

      const body: SetPrimaryContactResponse = {
        contact: {
          id: updated.id,
          type: updated.type,
          value: updated.value,
          isPrimary: true,
          updatedAt: updated.updatedAt.toISOString(),
        },
      };

      return {
        statusCode: 200,
        body,
      };
    },
  );
}
