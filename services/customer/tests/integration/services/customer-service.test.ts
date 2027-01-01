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

import {
  activateCustomer,
  closeCustomer,
  createCustomer,
  suspendCustomer,
  getCustomerByCustomerNumber,
  getCustomerStatusHistory,
  getCustomers,
  updateCustomer,
  type CreateCustomerInput,
} from "@services/customer-service.js";

import { IdempotencyKeyReuseError } from "@services/idempotency-service.js";

const testRunId = randomUUID();

const createdCustomerIds = new Set<string>();
const idempotencyKeys = new Set<string>();

function createIdempotencyKey(): string {
  const key = `integration-${testRunId}-${randomUUID()}`;

  idempotencyKeys.add(key);

  return key;
}

function createCustomerInput(
  overrides: Partial<CreateCustomerInput> = {},
): CreateCustomerInput {
  return {
    firstName: "Integration",
    lastName: "Test",
    phone: `+90555${randomUUID().replace(/\D/g, "").slice(0, 7)}`,
    email: `test-${randomUUID()}@example.com`,
    ...overrides,
  };
}

type CreatedCustomer = {
  id: string;
  customerNumber: string;
  firstName: string;
  lastName: string;
  status: "PENDING_VERIFICATION";
  createdAt: string;
};

type CustomerResponse = {
  customer: CreatedCustomer;
};

async function createTestCustomer(
  overrides: Partial<CreateCustomerInput> = {},
) {
  const input = createCustomerInput(overrides);
  const idempotencyKey = createIdempotencyKey();

  const result = await createCustomer(input, idempotencyKey);

  const body = result.body as unknown as CustomerResponse;

  createdCustomerIds.add(body.customer.id);

  return {
    input,
    customer: body.customer,
    result,
    idempotencyKey,
  };
}

async function cleanupTestRecords(): Promise<void> {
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

describe("Customer Service - Integration", () => {
  beforeAll(async () => {
    await prisma.$queryRaw`SELECT 1`;

    await cleanupTestRecords();
  });

  afterEach(async () => {
    await cleanupTestRecords();
  });

  afterAll(async () => {
    await cleanupTestRecords();
    await prisma.$disconnect();
  });

  describe("createCustomer", () => {
    it("should create a customer with a primary phone contact and status history", async () => {
      const input = createCustomerInput({
        email: undefined,
      });

      const result = await createCustomer(
        input,
        createIdempotencyKey(),
      );

      const body = result.body as unknown as CustomerResponse;

      createdCustomerIds.add(body.customer.id);

      const customer = await prisma.customer.findUnique({
        where: {
          id: body.customer.id,
        },
        include: {
          contacts: true,
          statusHistory: true,
        },
      });

      expect(result.statusCode).toBe(201);

      expect(customer).not.toBeNull();

      expect(customer?.firstName).toBe(input.firstName);
      expect(customer?.lastName).toBe(input.lastName);
      expect(customer?.status).toBe("PENDING_VERIFICATION");

      expect(customer?.contacts).toHaveLength(1);

      expect(customer?.contacts[0]).toMatchObject({
        type: "PHONE",
        value: input.phone,
        normalizedValue: input.phone,
        isPrimary: true,
        verifiedAt: null,
      });

      expect(customer?.statusHistory).toHaveLength(1);

      expect(customer?.statusHistory[0]).toMatchObject({
        previousStatus: null,
        newStatus: "PENDING_VERIFICATION",
        reasonCode: "CUSTOMER_REGISTERED",
        actorType: "SYSTEM",
      });
    });

    it("should create an email contact when email is provided", async () => {
      const input = createCustomerInput();

      const result = await createCustomer(
        input,
        createIdempotencyKey(),
      );

      const body = result.body as unknown as CustomerResponse;

      createdCustomerIds.add(body.customer.id);

      const contacts = await prisma.customerContact.findMany({
        where: {
          customerId: body.customer.id,
        },
      });

      expect(contacts).toHaveLength(2);

      expect(contacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "PHONE",
            value: input.phone,
            isPrimary: true,
          }),
          expect.objectContaining({
            type: "EMAIL",
            value: input.email,
            normalizedValue: input.email?.toLowerCase(),
            isPrimary: true,
          }),
        ]),
      );
    });

    it("should create a customer without an email contact", async () => {
      const input = createCustomerInput({
        email: undefined,
      });

      const result = await createCustomer(
        input,
        createIdempotencyKey(),
      );

      const body = result.body as unknown as CustomerResponse;

      createdCustomerIds.add(body.customer.id);

      const contacts = await prisma.customerContact.findMany({
        where: {
          customerId: body.customer.id,
        },
      });

      expect(contacts).toHaveLength(1);
      expect(contacts[0].type).toBe("PHONE");
    });

    it("should reject a phone number already registered to another customer", async () => {
      const existing = await createTestCustomer();

      const duplicateInput = createCustomerInput({
        phone: existing.input.phone,
      });

      await expect(
        createCustomer(
          duplicateInput,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "CUSTOMER_CONTACT_ALREADY_EXISTS",
      });
    });

    it("should reject an email already registered to another customer", async () => {
      const existing = await createTestCustomer();

      const duplicateInput = createCustomerInput({
        email: existing.input.email,
      });

      await expect(
        createCustomer(
          duplicateInput,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "CUSTOMER_CONTACT_ALREADY_EXISTS",
      });
    });

it("should rollback all customer writes when contact creation fails", async () => {
  const existing = await createTestCustomer();

  const rollbackMarker = `Rollback-${randomUUID()}`;

  const duplicateInput = createCustomerInput({
    firstName: rollbackMarker,
    email: existing.input.email,
  });

  await expect(
    createCustomer(
      duplicateInput,
      createIdempotencyKey(),
    ),
  ).rejects.toMatchObject({
    statusCode: 409,
    code: "CUSTOMER_CONTACT_ALREADY_EXISTS",
  });

  const rolledBackCustomer = await prisma.customer.findFirst({
    where: {
      firstName: rollbackMarker,
    },
  });

  const phoneContact = await prisma.customerContact.findFirst({
    where: {
      type: "PHONE",
      normalizedValue: duplicateInput.phone,
    },
  });

  expect(rolledBackCustomer).toBeNull();
  expect(phoneContact).toBeNull();
});

    it("should replay the previous response when the same key and payload are used", async () => {
      const input = createCustomerInput();
      const key = createIdempotencyKey();

      const firstResult = await createCustomer(input, key);
      const secondResult = await createCustomer(input, key);

      const body = firstResult.body as unknown as CustomerResponse;

      createdCustomerIds.add(body.customer.id);

      expect(firstResult.replayed).toBe(false);
      expect(secondResult.replayed).toBe(true);

      expect(secondResult.statusCode).toBe(firstResult.statusCode);
      expect(secondResult.body).toEqual(firstResult.body);

      const customerCount = await prisma.customer.count({
        where: {
          id: body.customer.id,
        },
      });

      expect(customerCount).toBe(1);
    });

    it("should reject the same idempotency key with a different payload", async () => {
      const key = createIdempotencyKey();

      const firstInput = createCustomerInput();

      const firstResult = await createCustomer(firstInput, key);

      const body = firstResult.body as unknown as CustomerResponse;

      createdCustomerIds.add(body.customer.id);

      const secondInput = {
        ...firstInput,
        firstName: "Different",
      };

      await expect(
        createCustomer(secondInput, key),
      ).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
    });
  });

  describe("getCustomers", () => {
    it("should return customers with their contacts", async () => {
      const created = await createTestCustomer();

      const result = await getCustomers({
        status: "PENDING_VERIFICATION",
      });

      const customer = result.customers.find(
        (item) => item.id === created.customer.id,
      );

      expect(customer).toBeDefined();

      expect(customer?.contacts).toHaveLength(2);

      expect(customer?.contacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "PHONE",
            value: created.input.phone,
          }),
          expect.objectContaining({
            type: "EMAIL",
            value: created.input.email,
          }),
        ]),
      );
    });

    it("should filter customers by status", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "SUSPENDED",
        },
      });

      const result = await getCustomers({
        status: "SUSPENDED",
      });

      expect(
        result.customers.some(
          (customer) => customer.id === created.customer.id,
        ),
      ).toBe(true);

      expect(
        result.customers.every(
          (customer) => customer.status === "SUSPENDED",
        ),
      ).toBe(true);
    });

    it("should calculate pagination metadata correctly", async () => {
      const created = await createTestCustomer();

      const result = await getCustomers({
        page: 1,
        limit: 1,
        status: "PENDING_VERIFICATION",
      });

      expect(result.pagination.page).toBe(1);
      expect(result.pagination.limit).toBe(1);

      expect(result.pagination.total).toBeGreaterThanOrEqual(1);

      expect(result.pagination.totalPages).toBe(
        Math.ceil(result.pagination.total / 1),
      );

      expect(result.customers.length).toBeLessThanOrEqual(1);
    });

    it("should reject invalid pagination parameters", async () => {
      await expect(
        getCustomers({
          page: 0,
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: "INVALID_PAGINATION",
      });

      await expect(
        getCustomers({
          limit: 101,
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: "INVALID_PAGINATION",
      });
    });
  });

  describe("getCustomerByCustomerNumber", () => {
    it("should return an existing customer with contacts", async () => {
      const created = await createTestCustomer();

      const result = await getCustomerByCustomerNumber(
        created.customer.customerNumber,
      );

      expect(result.id).toBe(created.customer.id);

      expect(result.customerNumber).toBe(
        created.customer.customerNumber,
      );

      expect(result.contacts).toHaveLength(2);
    });

    it("should throw 404 when customer does not exist", async () => {
      await expect(
        getCustomerByCustomerNumber(
          `CUS${randomUUID().replace(/\D/g, "").slice(0, 17)}`,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: "CUSTOMER_NOT_FOUND",
      });
    });
  });

  describe("updateCustomer", () => {
    it("should update firstName", async () => {
      const created = await createTestCustomer();

      const result = await updateCustomer(
        created.customer.customerNumber,
        {
          firstName: "Updated",
        },
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: {
          id: created.customer.id,
        },
      });

      expect(customer?.firstName).toBe("Updated");
      expect(customer?.lastName).toBe(created.input.lastName);
    });

    it("should update lastName", async () => {
      const created = await createTestCustomer();

      await updateCustomer(
        created.customer.customerNumber,
        {
          lastName: "Updated",
        },
        createIdempotencyKey(),
      );

      const customer = await prisma.customer.findUnique({
        where: {
          id: created.customer.id,
        },
      });

      expect(customer?.lastName).toBe("Updated");
    });

    it("should reject updates for CLOSED customers", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "CLOSED",
        },
      });

      await expect(
        updateCustomer(
          created.customer.customerNumber,
          {
            firstName: "Updated",
          },
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "CUSTOMER_CLOSED",
      });
    });

    it("should throw 404 when customer does not exist", async () => {
      await expect(
        updateCustomer(
          `CUS${randomUUID().replace(/\D/g, "").slice(0, 17)}`,
          {
            firstName: "Updated",
          },
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: "CUSTOMER_NOT_FOUND",
      });
    });

    it("should reject an empty update", async () => {
      const created = await createTestCustomer();

      await expect(
        updateCustomer(
          created.customer.customerNumber,
          {},
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: "EMPTY_UPDATE",
      });
    });

    it("should replay an idempotent update", async () => {
      const created = await createTestCustomer();

      const key = createIdempotencyKey();

      const input = {
        firstName: "Idempotent",
      };

      const firstResult = await updateCustomer(
        created.customer.customerNumber,
        input,
        key,
      );

      const secondResult = await updateCustomer(
        created.customer.customerNumber,
        input,
        key,
      );

      expect(firstResult.replayed).toBe(false);
      expect(secondResult.replayed).toBe(true);

      expect(secondResult.body).toEqual(firstResult.body);
    });
  });

  describe("activateCustomer", () => {
    it("should transition a SUSPENDED customer to ACTIVE", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "SUSPENDED",
        },
      });

      const result = await activateCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: {
          id: created.customer.id,
        },
      });

      expect(customer?.status).toBe("ACTIVE");

      const history = await prisma.customerStatusHistory.findFirst({
        where: {
          customerId: created.customer.id,
        },
        orderBy: {
          createdAt: "desc",
        },
      });

      expect(history).toMatchObject({
        previousStatus: "SUSPENDED",
        newStatus: "ACTIVE",
        reasonCode: "CUSTOMER_ACTIVATED",
      });

      const event = await prisma.outboxEvent.findFirst({
        where: {
          aggregateId: created.customer.id,
          eventType: "customer.activated",
        },
      });

      expect(event).not.toBeNull();
    });

    it("should reject activation when customer is already ACTIVE", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "ACTIVE",
        },
      });

      await expect(
        activateCustomer(
          created.customer.customerNumber,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "INVALID_CUSTOMER_STATUS_TRANSITION",
      });
    });

    it("should reject activation for CLOSED customers", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "CLOSED",
        },
      });

      await expect(
        activateCustomer(
          created.customer.customerNumber,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "INVALID_CUSTOMER_STATUS_TRANSITION",
      });
    });
  });

  describe("suspendCustomer", () => {
    it("should transition an ACTIVE customer to SUSPENDED", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "ACTIVE",
        },
      });

      const result = await suspendCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: {
          id: created.customer.id,
        },
      });

      expect(customer?.status).toBe("SUSPENDED");

      const history = await prisma.customerStatusHistory.findFirst({
        where: {
          customerId: created.customer.id,
        },
        orderBy: {
          createdAt: "desc",
        },
      });

      expect(history).toMatchObject({
        previousStatus: "ACTIVE",
        newStatus: "SUSPENDED",
        reasonCode: "CUSTOMER_SUSPENDED",
      });

      const event = await prisma.outboxEvent.findFirst({
        where: {
          aggregateId: created.customer.id,
          eventType: "customer.suspended",
        },
      });

      expect(event).not.toBeNull();
    });

    it("should reject deactivation when customer is SUSPENDED", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "SUSPENDED",
        },
      });

      await expect(
        suspendCustomer(
          created.customer.customerNumber,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "INVALID_CUSTOMER_STATUS_TRANSITION",
      });
    });

    it("should reject deactivation for CLOSED customers", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: {
          id: created.customer.id,
        },
        data: {
          status: "CLOSED",
        },
      });

      await expect(
        suspendCustomer(
          created.customer.customerNumber,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "INVALID_CUSTOMER_STATUS_TRANSITION",
      });
    });
  });

  describe("getCustomerStatusHistory", () => {
    it("should return the initial PENDING_VERIFICATION history entry", async () => {
      const created = await createTestCustomer();

      const result = await getCustomerStatusHistory(
        created.customer.customerNumber,
      );

      expect(result.history).toHaveLength(1);
      expect(result.history[0]).toMatchObject({
        previousStatus: null,
        newStatus: "PENDING_VERIFICATION",
        reasonCode: "CUSTOMER_REGISTERED",
        actorType: "SYSTEM",
      });
    });

    it("should return history entries in descending order", async () => {
      const created = await createTestCustomer();

      // Set status to ACTIVE directly — no service exists for this transition.
      // This does not write a history entry.
      await prisma.customer.update({
        where: { id: created.customer.id },
        data: { status: "ACTIVE" },
      });

      await suspendCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      const result = await getCustomerStatusHistory(
        created.customer.customerNumber,
      );

      // Service orders by createdAt DESC, id DESC.
      // Most recent entry must come first.
      expect(result.history.length).toBeGreaterThanOrEqual(2);

      const newStatuses = result.history.map((h) => h.newStatus);

      expect(newStatuses[0]).toBe("SUSPENDED");
      expect(newStatuses[newStatuses.length - 1]).toBe(
        "PENDING_VERIFICATION",
      );
    });

    it("should accumulate history entries across multiple transitions", async () => {
      const created = await createTestCustomer();

      // PENDING_VERIFICATION → ACTIVE (via direct DB update, no history entry needed
      // since activateCustomer requires SUSPENDED as source)
      await prisma.customer.update({
        where: { id: created.customer.id },
        data: { status: "ACTIVE" },
      });

      // ACTIVE → SUSPENDED via service (writes history)
      await suspendCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      // SUSPENDED → ACTIVE via service (writes history)
      await activateCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      const result = await getCustomerStatusHistory(
        created.customer.customerNumber,
      );

      // 1 from createCustomer + 1 from suspendCustomer + 1 from activateCustomer
      expect(result.history).toHaveLength(3);

      const newStatuses = result.history.map((h) => h.newStatus);

      // Descending order: most recent first
      expect(newStatuses[0]).toBe("ACTIVE");
      expect(newStatuses[1]).toBe("SUSPENDED");
      expect(newStatuses[2]).toBe("PENDING_VERIFICATION");
    });

    it("should paginate history entries correctly", async () => {
      const created = await createTestCustomer();

      // Set status to ACTIVE directly — no service exists for this transition.
      // This does not write a history entry.
      await prisma.customer.update({
        where: { id: created.customer.id },
        data: { status: "ACTIVE" },
      });

      await suspendCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      await activateCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      // 3 entries: createCustomer (PENDING_VERIFICATION), suspendCustomer (SUSPENDED),
      // activateCustomer (ACTIVE). The direct DB update above does not write history.
      const page1 = await getCustomerStatusHistory(
        created.customer.customerNumber,
        { page: 1, limit: 2 },
      );

      const page2 = await getCustomerStatusHistory(
        created.customer.customerNumber,
        { page: 2, limit: 2 },
      );

      expect(page1.history).toHaveLength(2);
      expect(page1.pagination.page).toBe(1);
      expect(page1.pagination.limit).toBe(2);
      expect(page1.pagination.total).toBe(3);
      expect(page1.pagination.totalPages).toBe(2);

      expect(page2.history).toHaveLength(1);
      expect(page2.pagination.page).toBe(2);

      // Pages must not overlap — IDs must be distinct across pages.
      const page1Ids = page1.history.map((h) => h.id);
      const page2Ids = page2.history.map((h) => h.id);
      const allIds = [...page1Ids, ...page2Ids];

      expect(new Set(allIds).size).toBe(allIds.length);
    });

    it("should throw 404 when customer does not exist", async () => {
      await expect(
        getCustomerStatusHistory(
          `CUS${randomUUID().replace(/\D/g, "").slice(0, 17)}`,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: "CUSTOMER_NOT_FOUND",
      });
    });

    it("should reject invalid pagination parameters", async () => {
      const created = await createTestCustomer();

      await expect(
        getCustomerStatusHistory(created.customer.customerNumber, {
          page: 0,
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: "INVALID_PAGINATION",
      });
    });
  });

  describe("closeCustomer", () => {
    it("should transition the customer to CLOSED status", async () => {
      const created = await createTestCustomer();

      const result = await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: { id: created.customer.id },
      });

      expect(customer).not.toBeNull();
      expect(customer?.status).toBe("CLOSED");
    });

    it("should preserve contacts and status history after closing", async () => {
      const created = await createTestCustomer();

      await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      const contacts = await prisma.customerContact.count({
        where: { customerId: created.customer.id },
      });

      const history = await prisma.customerStatusHistory.count({
        where: { customerId: created.customer.id },
      });

      expect(contacts).toBeGreaterThan(0);
      expect(history).toBeGreaterThan(0);
    });

    it("should write a status history record with CUSTOMER_CLOSED reason", async () => {
      const created = await createTestCustomer();

      await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      const history = await prisma.customerStatusHistory.findFirst({
        where: { customerId: created.customer.id },
        orderBy: { createdAt: "desc" },
      });

      expect(history).toMatchObject({
        newStatus: "CLOSED",
        reasonCode: "CUSTOMER_CLOSED",
      });
    });

    it("should persist a customer.closed outbox event", async () => {
      const created = await createTestCustomer();

      await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      const event = await prisma.outboxEvent.findFirst({
        where: {
          aggregateId: created.customer.id,
          eventType: "customer.closed",
        },
      });

      expect(event).not.toBeNull();
      expect(event?.payload).toMatchObject({
        customerId: created.customer.id,
        customerNumber: created.customer.customerNumber,
        newStatus: "CLOSED",
      });
    });

    it("should close a PENDING_VERIFICATION customer", async () => {
      const created = await createTestCustomer();

      const result = await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: { id: created.customer.id },
      });

      expect(customer?.status).toBe("CLOSED");
    });

    it("should close an ACTIVE customer", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: { id: created.customer.id },
        data: { status: "ACTIVE" },
      });

      const result = await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: { id: created.customer.id },
      });

      expect(customer?.status).toBe("CLOSED");
    });

    it("should close a SUSPENDED customer", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: { id: created.customer.id },
        data: { status: "SUSPENDED" },
      });

      const result = await closeCustomer(
        created.customer.customerNumber,
        createIdempotencyKey(),
      );

      expect(result.statusCode).toBe(200);

      const customer = await prisma.customer.findUnique({
        where: { id: created.customer.id },
      });

      expect(customer?.status).toBe("CLOSED");
    });

    it("should reject closing an already CLOSED customer", async () => {
      const created = await createTestCustomer();

      await prisma.customer.update({
        where: { id: created.customer.id },
        data: { status: "CLOSED" },
      });

      await expect(
        closeCustomer(
          created.customer.customerNumber,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 409,
        code: "INVALID_CUSTOMER_STATUS_TRANSITION",
      });
    });

    it("should throw 404 when customer does not exist", async () => {
      await expect(
        closeCustomer(
          `CUS${randomUUID().replace(/\D/g, "").slice(0, 17)}`,
          createIdempotencyKey(),
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: "CUSTOMER_NOT_FOUND",
      });
    });

    it("should replay a successful close request", async () => {
      const created = await createTestCustomer();

      const key = createIdempotencyKey();

      const firstResult = await closeCustomer(
        created.customer.customerNumber,
        key,
      );

      const secondResult = await closeCustomer(
        created.customer.customerNumber,
        key,
      );

      expect(firstResult.replayed).toBe(false);
      expect(secondResult.replayed).toBe(true);
      expect(secondResult.body).toEqual(firstResult.body);
    });
  });
});