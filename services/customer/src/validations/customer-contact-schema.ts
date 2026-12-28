import { z } from "zod";

const customerNumberSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^CUS\d{17}$/, "Invalid customer number format.");

const contactIdSchema = z
  .string()
  .trim()
  .uuid("Invalid contact ID format.");

const contactTypeSchema = z.enum(["EMAIL", "PHONE"]);

const emailValueSchema = z
  .string()
  .trim()
  .email("Invalid email address.")
  .max(255)
  .toLowerCase();

const phoneValueSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, "Phone number must be in E.164 format.");

export const createCustomerContactSchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
    })
    .strict(),

  body: z
    .discriminatedUnion("type", [
      z.object({
        type: z.literal("EMAIL"),
        value: emailValueSchema,
      }),
      z.object({
        type: z.literal("PHONE"),
        value: phoneValueSchema,
      }),
    ]),
};

export const getContactsByCustomerSchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
    })
    .strict(),
};

export const customerContactParamsSchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
      contactId: contactIdSchema,
    })
    .strict(),
};

export const updateCustomerContactSchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
      contactId: contactIdSchema,
    })
    .strict(),

  body: z
    .object({
      value: z.string().trim().min(1).max(255),
    })
    .strict(),
};
