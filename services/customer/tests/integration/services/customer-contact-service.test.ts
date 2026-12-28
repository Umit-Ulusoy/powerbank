
import { randomUUID } from "node:crypto";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";

import { prisma } from "@lib/prisma.js";
import { createCustomer } from "@services/customer-service.js";

import {
  createCustomerContact,
  deleteCustomerContact,
  getContactsByCustomer,
  setPrimaryContact,
  updateCustomerContact,
} from "@services/customer-contact-service.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

type ContactType = "EMAIL" | "PHONE";

const createdCustomerIds = new Set<string>();
const idempotencyKeys = new Set<string>();

function generatePhone(): string {
  const randomNumber = (
    BigInt(`0x${randomUUID().replace(/-/g, "")}`) % 10_000_000_000n
  )
    .toString()
    .padStart(10, "0");

  return `+1${randomNumber}`;
}

function generateEmail(): string {
  return `contact-${randomUUID()}@example.com`;
}

function generateIdempotencyKey(): string {
  const key = `customer-contact-test-${randomUUID()}`;
  idempotencyKeys.add(key);
  return key;
}

function createCustomerInput(options?: { email?: string }) {
  return {
    firstName: "Contact",
    lastName: "Integration",
    phone: generatePhone(),
    email: options?.email === undefined
      ? generateEmail()
      : options.email,
  };
}

async function createTestCustomer(options?: { email?: string }) {
  const input = createCustomerInput(options);

  await createCustomer(input, generateIdempotencyKey());

  const phoneContact = await prisma.customerContact.findFirstOrThrow({
    where: {
      type: "PHONE",
      normalizedValue: input.phone,
    },
  });

  const customer = await prisma.customer.findUniqueOrThrow({
    where: {
      id: phoneContact.customerId,
    },
  });

  createdCustomerIds.add(customer.id);

  return {
    customer,
    customerNumber: customer.customerNumber,
    phone: input.phone,
  };
}

async function createTestContact(
  customerNumber: string,
  type: ContactType,
  value?: string,
) {
  const contactValue =
    value ?? (type === "EMAIL" ? generateEmail() : generatePhone());

  const result = await createCustomerContact(
    customerNumber,
    {
      type,
      value: contactValue,
    },
    generateIdempotencyKey(),
  );

  return result.body.contact;
}

async function countOutboxEvents(
  aggregateId: string,
  eventType: string,
) {
  return prisma.outboxEvent.count({
    where: {
      aggregateId,
      eventType,
    },
  });
}

async function cleanup() {
  const customerIds = [...createdCustomerIds];
  const keys = [...idempotencyKeys];

  if (customerIds.length > 0) {
    await prisma.outboxEvent.deleteMany({
      where: {
        aggregateId: {
          in: customerIds,
        },
      },
    });

    await prisma.customerContact.deleteMany({
      where: {
        customerId: {
          in: customerIds,
        },
      },
    });

    await prisma.customerStatusHistory.deleteMany({
      where: {
        customerId: {
          in: customerIds,
        },
      },
    });

    await prisma.customer.deleteMany({
      where: {
        id: {
          in: customerIds,
        },
      },
    });
  }

  if (keys.length > 0) {
    await prisma.idempotencyRecord.deleteMany({
      where: {
        idempotencyKey: {
          in: keys,
        },
      },
    });
  }

  createdCustomerIds.clear();
  idempotencyKeys.clear();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
});

afterEach(async () => {
  await cleanup();
});

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------
// getContactsByCustomer
// ---------------------------------------------------------------------------

describe("getContactsByCustomer integration", () => {
  it("should return all contacts belonging to a customer", async () => {
    const { customerNumber } = await createTestCustomer();

    const result = await getContactsByCustomer(customerNumber);

    expect(result.contacts).toHaveLength(2);

    expect(result.contacts.map((contact) => contact.type)).toEqual([
      "EMAIL",
      "PHONE",
    ]);
  });

  it("should return contacts ordered by type and creation date", async () => {
    const { customerNumber } = await createTestCustomer();

    const firstEmail = await createTestContact(customerNumber, "EMAIL");
    const secondEmail = await createTestContact(customerNumber, "EMAIL");

    const result = await getContactsByCustomer(customerNumber);

    const emails = result.contacts.filter(
      (contact) => contact.type === "EMAIL",
    );

    expect(emails).toHaveLength(3);
    expect(emails[1].id).toBe(firstEmail.id);
    expect(emails[2].id).toBe(secondEmail.id);
  });

  it("should return only the phone contact when the customer has no email", async () => {
    const { customerNumber } = await createTestCustomer({
      email: "",
    });

    const result = await getContactsByCustomer(customerNumber);

    expect(result.contacts).toHaveLength(1);
    expect(result.contacts[0].type).toBe("PHONE");
  });

  it("should throw ResourceNotFoundError when customer does not exist", async () => {
    await expect(
      getContactsByCustomer("CUS00000000000000000"),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
  });

  it("should return verifiedAt as ISO string or null", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const phone = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "PHONE",
      },
    });

    const verifiedAt = new Date();

    await prisma.customerContact.update({
      where: {
        id: phone.id,
      },
      data: {
        verifiedAt,
      },
    });

    const result = await getContactsByCustomer(customerNumber);

    const verifiedContact = result.contacts.find(
      (contact) => contact.id === phone.id,
    );

    const unverifiedContact = result.contacts.find(
      (contact) => contact.type === "EMAIL",
    );

    expect(verifiedContact?.verifiedAt).toBe(verifiedAt.toISOString());
    expect(unverifiedContact?.verifiedAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// createCustomerContact
// ---------------------------------------------------------------------------

describe("createCustomerContact integration", () => {
  it("should create an email contact", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const email = generateEmail();

    const result = await createCustomerContact(
      customerNumber,
      {
        type: "EMAIL",
        value: email,
      },
      generateIdempotencyKey(),
    );

    expect(result.statusCode).toBe(201);
    expect(result.body.contact.type).toBe("EMAIL");
    expect(result.body.contact.value).toBe(email);
    expect(result.body.contact.isPrimary).toBe(false);
    expect(result.body.contact.verifiedAt).toBeNull();

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: result.body.contact.id,
      },
    });

    expect(persisted.customerId).toBe(customer.id);
    expect(persisted.normalizedValue).toBe(email.toLowerCase());
  });

  it("should create an email as primary when the customer has no email contact", async () => {
    const { customerNumber } = await createTestCustomer({
      email: "",
    });

    const result = await createCustomerContact(
      customerNumber,
      {
        type: "EMAIL",
        value: generateEmail(),
      },
      generateIdempotencyKey(),
    );

    expect(result.body.contact.isPrimary).toBe(true);
  });

  it("should create a phone contact as non-primary when a phone already exists", async () => {
    const { customerNumber } = await createTestCustomer();

    const result = await createCustomerContact(
      customerNumber,
      {
        type: "PHONE",
        value: generatePhone(),
      },
      generateIdempotencyKey(),
    );

    expect(result.statusCode).toBe(201);
    expect(result.body.contact.isPrimary).toBe(false);
  });

  it("should normalize email addresses to lowercase", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const email = `Mixed-${randomUUID()}@Example.COM`;

    const result = await createCustomerContact(
      customerNumber,
      {
        type: "EMAIL",
        value: email,
      },
      generateIdempotencyKey(),
    );

    expect(result.body.contact.value).toBe(email);

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: result.body.contact.id,
      },
    });

    expect(persisted.normalizedValue).toBe(email.toLowerCase());
    expect(persisted.customerId).toBe(customer.id);
  });

  it("should reject an email that already exists with different letter casing", async () => {
    const { customerNumber } = await createTestCustomer();
    const email = generateEmail();

    await createTestContact(customerNumber, "EMAIL", email);

    await expect(
      createCustomerContact(
        customerNumber,
        {
          type: "EMAIL",
          value: email.toUpperCase(),
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "RESOURCE_CONFLICT",
    });
  });

  it("should reject a phone number already used by another customer", async () => {
    const firstCustomer = await createTestCustomer();
    const secondCustomer = await createTestCustomer();
    const sharedPhone = generatePhone();

    await createTestContact(
      firstCustomer.customerNumber,
      "PHONE",
      sharedPhone,
    );

    await expect(
      createCustomerContact(
        secondCustomer.customerNumber,
        {
          type: "PHONE",
          value: sharedPhone,
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "RESOURCE_CONFLICT",
    });
  });

  it("should reject an email already used by another customer", async () => {
    const firstCustomer = await createTestCustomer();
    const secondCustomer = await createTestCustomer();
    const sharedEmail = generateEmail();

    await createTestContact(
      firstCustomer.customerNumber,
      "EMAIL",
      sharedEmail,
    );

    await expect(
      createCustomerContact(
        secondCustomer.customerNumber,
        {
          type: "EMAIL",
          value: sharedEmail,
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "RESOURCE_CONFLICT",
    });
  });

  it("should reject adding a contact to a closed customer", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    await prisma.customer.update({
      where: {
        id: customer.id,
      },
      data: {
        status: "CLOSED",
      },
    });

    await expect(
      createCustomerContact(
        customerNumber,
        {
          type: "EMAIL",
          value: generateEmail(),
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CUSTOMER_CLOSED",
    });
  });

  it("should not create an outbox event when contact creation fails", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const existingPhone = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "PHONE",
      },
    });

    const beforeCount = await countOutboxEvents(
      customer.id,
      "customer.contact.created",
    );

    await expect(
      createCustomerContact(
        customerNumber,
        {
          type: "PHONE",
          value: existingPhone.value,
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
    });

    const afterCount = await countOutboxEvents(
      customer.id,
      "customer.contact.created",
    );

    expect(afterCount).toBe(beforeCount);
  });

  it("should persist a customer.contact.created outbox event", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const result = await createCustomerContact(
      customerNumber,
      {
        type: "EMAIL",
        value: generateEmail(),
      },
      generateIdempotencyKey(),
    );

    const event = await prisma.outboxEvent.findFirst({
      where: {
        aggregateId: customer.id,
        eventType: "customer.contact.created",
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    expect(event).not.toBeNull();
    expect(event?.aggregateType).toBe("Customer");

    const payload = event?.payload as Record<string, unknown>;

    expect(payload.contactId).toBe(result.body.contact.id);
    expect(payload.customerNumber).toBe(customerNumber);
    expect(payload.type).toBe("EMAIL");
  });

  it("should replay the original response for the same idempotency key and payload", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const key = generateIdempotencyKey();

    const input = {
      type: "EMAIL" as const,
      value: generateEmail(),
    };

    const first = await createCustomerContact(customerNumber, input, key);
    const second = await createCustomerContact(customerNumber, input, key);

expect(second).toMatchObject({
  statusCode: first.statusCode,
  body: first.body,
  replayed: true,
});

    const contacts = await prisma.customerContact.findMany({
      where: {
        customerId: customer.id,
        type: "EMAIL",
        normalizedValue: input.value.toLowerCase(),
      },
    });

    expect(contacts).toHaveLength(1);

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.created",
      ),
    ).toBe(1);
  });

  it("should reject reusing an idempotency key with a different payload", async () => {
    const { customerNumber } = await createTestCustomer();
    const key = generateIdempotencyKey();

    await createCustomerContact(
      customerNumber,
      {
        type: "EMAIL",
        value: generateEmail(),
      },
      key,
    );

    await expect(
      createCustomerContact(
        customerNumber,
        {
          type: "EMAIL",
          value: generateEmail(),
        },
        key,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "IDEMPOTENCY_KEY_REUSED",
    });
  });
});

// ---------------------------------------------------------------------------
// updateCustomerContact
// ---------------------------------------------------------------------------

describe("updateCustomerContact integration", () => {
  it("should update a contact value", async () => {
    const { customerNumber } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");
    const newEmail = generateEmail();

    const result = await updateCustomerContact(
      customerNumber,
      contact.id,
      {
        value: newEmail,
      },
      generateIdempotencyKey(),
    );

    expect(result.statusCode).toBe(200);
    expect(result.body.contact.id).toBe(contact.id);
    expect(result.body.contact.value).toBe(newEmail);
    expect(result.body.contact.verifiedAt).toBeNull();

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: contact.id,
      },
    });

    expect(persisted.value).toBe(newEmail);
    expect(persisted.normalizedValue).toBe(newEmail.toLowerCase());
    expect(persisted.verifiedAt).toBeNull();
  });

  it("should normalize an updated email address", async () => {
    const { customerNumber } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");

    const newEmail = `Updated-${randomUUID()}@Example.COM`;

    await updateCustomerContact(
      customerNumber,
      contact.id,
      {
        value: newEmail,
      },
      generateIdempotencyKey(),
    );

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: contact.id,
      },
    });

    expect(persisted.value).toBe(newEmail);
    expect(persisted.normalizedValue).toBe(newEmail.toLowerCase());
  });

  it("should reset verifiedAt when the contact value changes", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const contact = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "EMAIL",
      },
    });

    await prisma.customerContact.update({
      where: {
        id: contact.id,
      },
      data: {
        verifiedAt: new Date(),
      },
    });

    const result = await updateCustomerContact(
      customerNumber,
      contact.id,
      {
        value: generateEmail(),
      },
      generateIdempotencyKey(),
    );

    expect(result.body.contact.verifiedAt).toBeNull();

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: contact.id,
      },
    });

    expect(persisted.verifiedAt).toBeNull();
  });

  it("should preserve the primary status when updating a primary contact", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const primaryPhone = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "PHONE",
        isPrimary: true,
      },
    });

    const result = await updateCustomerContact(
      customerNumber,
      primaryPhone.id,
      {
        value: generatePhone(),
      },
      generateIdempotencyKey(),
    );

    expect(result.body.contact.isPrimary).toBe(true);
  });

  it("should reject updating a contact to a value used by another contact", async () => {
    const { customerNumber } = await createTestCustomer();

    const first = await createTestContact(customerNumber, "EMAIL");
    const second = await createTestContact(customerNumber, "EMAIL");

    await expect(
      updateCustomerContact(
        customerNumber,
        second.id,
        {
          value: first.value,
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "RESOURCE_CONFLICT",
    });
  });

  it("should return 404 when the contact does not exist", async () => {
    const { customerNumber } = await createTestCustomer();

    await expect(
      updateCustomerContact(
        customerNumber,
        randomUUID(),
        {
          value: generateEmail(),
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
  });

  it("should not allow updating a contact belonging to another customer", async () => {
    const firstCustomer = await createTestCustomer();
    const secondCustomer = await createTestCustomer();

    const contact = await createTestContact(
      firstCustomer.customerNumber,
      "EMAIL",
    );

    await expect(
      updateCustomerContact(
        secondCustomer.customerNumber,
        contact.id,
        {
          value: generateEmail(),
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
  });

  it("should reject updating a contact of a closed customer", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const contact = await createTestContact(customerNumber, "EMAIL");

    await prisma.customer.update({
      where: {
        id: customer.id,
      },
      data: {
        status: "CLOSED",
      },
    });

    await expect(
      updateCustomerContact(
        customerNumber,
        contact.id,
        {
          value: generateEmail(),
        },
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CUSTOMER_CLOSED",
    });
  });

  it("should persist a customer.contact.updated outbox event", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");

    await updateCustomerContact(
      customerNumber,
      contact.id,
      {
        value: generateEmail(),
      },
      generateIdempotencyKey(),
    );

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.updated",
      ),
    ).toBe(1);
  });

  it("should replay the original update response for the same idempotency key", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");
    const key = generateIdempotencyKey();

    const input = {
      value: generateEmail(),
    };

    const first = await updateCustomerContact(
      customerNumber,
      contact.id,
      input,
      key,
    );

    const second = await updateCustomerContact(
      customerNumber,
      contact.id,
      input,
      key,
    );

expect(first.replayed).toBe(false);

expect(second).toMatchObject({
  statusCode: first.statusCode,
  body: first.body,
  replayed: true,
});

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.updated",
      ),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// deleteCustomerContact
// ---------------------------------------------------------------------------

describe("deleteCustomerContact integration", () => {
  it.each(["PHONE", "EMAIL"] as const)(
    "should prevent deleting the last %s contact",
    async (type) => {
      const { customerNumber, customer } = await createTestCustomer();

      const contact = await prisma.customerContact.findFirstOrThrow({
        where: {
          customerId: customer.id,
          type,
        },
      });

      const beforeCount = await countOutboxEvents(
        customer.id,
        "customer.contact.deleted",
      );

      await expect(
        deleteCustomerContact(
          customerNumber,
          contact.id,
          generateIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "LAST_CONTACT_OF_TYPE_DELETION",
      });

      const persisted = await prisma.customerContact.findUnique({
        where: {
          id: contact.id,
        },
      });

      expect(persisted).not.toBeNull();

      expect(
        await countOutboxEvents(
          customer.id,
          "customer.contact.deleted",
        ),
      ).toBe(beforeCount);
    },
  );

  it("should delete a non-primary contact", async () => {
    const { customerNumber } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");

    const result = await deleteCustomerContact(
      customerNumber,
      contact.id,
      generateIdempotencyKey(),
    );

    expect(result.statusCode).toBe(200);
    expect(result.body.contact.id).toBe(contact.id);
    expect(result.body.contact.deletedAt).toBeTruthy();

    const persisted = await prisma.customerContact.findUnique({
      where: {
        id: contact.id,
      },
    });

    expect(persisted).toBeNull();
  });

  it("should promote the oldest remaining contact when deleting the primary contact", async () => {
const { customerNumber, customer } = await createTestCustomer({
  email: "",
});

    const first = await createTestContact(customerNumber, "EMAIL");
    const second = await createTestContact(customerNumber, "EMAIL");
    const third = await createTestContact(customerNumber, "EMAIL");

const remainingContacts = await prisma.customerContact.findMany({
  where: {
    customerId: customer.id,
    type: "EMAIL",
    id: {
      in: [second.id, third.id],
    },
  },
  orderBy: [
    { createdAt: "asc" },
    { id: "asc" },
  ],
});

const oldestRemaining = remainingContacts[0];

    await deleteCustomerContact(
      customerNumber,
      first.id,
      generateIdempotencyKey(),
    );

    const primaryContacts = await prisma.customerContact.findMany({
      where: {
        customerId: customer.id,
        type: "EMAIL",
        isPrimary: true,
      },
    });

    expect(primaryContacts).toHaveLength(1);
    expect(primaryContacts[0].id).toBe(oldestRemaining.id);
  });

  it("should not change the primary contact when deleting a non-primary contact", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const primary = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "EMAIL",
        isPrimary: true,
      },
    });

    const secondary = await createTestContact(customerNumber, "EMAIL");

    await deleteCustomerContact(
      customerNumber,
      secondary.id,
      generateIdempotencyKey(),
    );

    const persistedPrimary = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: primary.id,
      },
    });

    expect(persistedPrimary.isPrimary).toBe(true);
  });

  it("should return 404 when deleting a contact that does not exist", async () => {
    const { customerNumber } = await createTestCustomer();

    await expect(
      deleteCustomerContact(
        customerNumber,
        randomUUID(),
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
  });

  it("should not delete a contact belonging to another customer", async () => {
    const firstCustomer = await createTestCustomer();
    const secondCustomer = await createTestCustomer();

    const contact = await createTestContact(
      firstCustomer.customerNumber,
      "EMAIL",
    );

    await expect(
      deleteCustomerContact(
        secondCustomer.customerNumber,
        contact.id,
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });

    const persisted = await prisma.customerContact.findUnique({
      where: {
        id: contact.id,
      },
    });

    expect(persisted).not.toBeNull();
  });

  it("should persist a customer.contact.deleted outbox event", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");

    await deleteCustomerContact(
      customerNumber,
      contact.id,
      generateIdempotencyKey(),
    );

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.deleted",
      ),
    ).toBe(1);
  });

  it("should replay the original delete response for the same idempotency key", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");
    const key = generateIdempotencyKey();

    const first = await deleteCustomerContact(
      customerNumber,
      contact.id,
      key,
    );

    const second = await deleteCustomerContact(
      customerNumber,
      contact.id,
      key,
    );

expect(first.replayed).toBe(false);

expect(second).toMatchObject({
  statusCode: first.statusCode,
  body: first.body,
  replayed: true,
});

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.deleted",
      ),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// setPrimaryContact
// ---------------------------------------------------------------------------

describe("setPrimaryContact integration", () => {
  it("should set a secondary contact as primary", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const secondary = await createTestContact(customerNumber, "EMAIL");

    const result = await setPrimaryContact(
      customerNumber,
      secondary.id,
      generateIdempotencyKey(),
    );

    expect(result.statusCode).toBe(200);
    expect(result.body.contact.id).toBe(secondary.id);
    expect(result.body.contact.isPrimary).toBe(true);

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: secondary.id,
      },
    });

    expect(persisted.isPrimary).toBe(true);

    const primaryContacts = await prisma.customerContact.findMany({
      where: {
        customerId: customer.id,
        type: "EMAIL",
        isPrimary: true,
      },
    });

    expect(primaryContacts).toHaveLength(1);
    expect(primaryContacts[0].id).toBe(secondary.id);
  });

  it("should demote the previous primary contact of the same type", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const previousPrimary = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "EMAIL",
        isPrimary: true,
      },
    });

    const secondary = await createTestContact(customerNumber, "EMAIL");

    await setPrimaryContact(
      customerNumber,
      secondary.id,
      generateIdempotencyKey(),
    );

    const previous = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: previousPrimary.id,
      },
    });

    const updated = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: secondary.id,
      },
    });

    expect(previous.isPrimary).toBe(false);
    expect(updated.isPrimary).toBe(true);
  });

  it("should not affect the primary contact of another type", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const primaryPhone = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "PHONE",
        isPrimary: true,
      },
    });

    const secondaryEmail = await createTestContact(
      customerNumber,
      "EMAIL",
    );

    await setPrimaryContact(
      customerNumber,
      secondaryEmail.id,
      generateIdempotencyKey(),
    );

    const phone = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: primaryPhone.id,
      },
    });

    expect(phone.isPrimary).toBe(true);
  });

  it("should reject setting an already primary contact as primary", async () => {
    const { customerNumber, customer } = await createTestCustomer();

    const primary = await prisma.customerContact.findFirstOrThrow({
      where: {
        customerId: customer.id,
        type: "EMAIL",
        isPrimary: true,
      },
    });

    await expect(
      setPrimaryContact(
        customerNumber,
        primary.id,
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CONTACT_ALREADY_PRIMARY",
    });
  });

  it("should return 404 when the contact does not exist", async () => {
    const { customerNumber } = await createTestCustomer();

    await expect(
      setPrimaryContact(
        customerNumber,
        randomUUID(),
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });
  });

  it("should not set a contact belonging to another customer as primary", async () => {
    const firstCustomer = await createTestCustomer();
    const secondCustomer = await createTestCustomer();

    const contact = await createTestContact(
      firstCustomer.customerNumber,
      "EMAIL",
    );

    await expect(
      setPrimaryContact(
        secondCustomer.customerNumber,
        contact.id,
        generateIdempotencyKey(),
      ),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "RESOURCE_NOT_FOUND",
    });

    const persisted = await prisma.customerContact.findUniqueOrThrow({
      where: {
        id: contact.id,
      },
    });

    expect(persisted.isPrimary).toBe(false);
  });

  it("should persist a customer.contact.primary_set outbox event", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");

    await setPrimaryContact(
      customerNumber,
      contact.id,
      generateIdempotencyKey(),
    );

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.primary_set",
      ),
    ).toBe(1);
  });

  it("should replay the original response for the same idempotency key", async () => {
    const { customerNumber, customer } = await createTestCustomer();
    const contact = await createTestContact(customerNumber, "EMAIL");
    const key = generateIdempotencyKey();

    const first = await setPrimaryContact(
      customerNumber,
      contact.id,
      key,
    );

    const second = await setPrimaryContact(
      customerNumber,
      contact.id,
      key,
    );

expect(first.replayed).toBe(false);

expect(second).toMatchObject({
  statusCode: first.statusCode,
  body: first.body,
  replayed: true,
});

    expect(
      await countOutboxEvents(
        customer.id,
        "customer.contact.primary_set",
      ),
    ).toBe(1);
  });
});