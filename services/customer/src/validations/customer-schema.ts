
import { z } from "zod";

const customerNumberSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^CUS\d{17}$/, "Invalid customer number format.");

const customerStatusSchema = z.enum([
  "PENDING_VERIFICATION",
  "ACTIVE",
  "SUSPENDED",
  "CLOSED",
]);

export const createCustomerSchema = {
  body: z
    .object({
      firstName: z.string().trim().min(2).max(100),

      lastName: z.string().trim().min(2).max(100),

      phone: z
        .string()
        .trim()
        .regex(
          /^\+[1-9]\d{7,14}$/,
          "Phone number must be in E.164 format.",
        ),

      email: z
        .string()
        .trim()
        .email()
        .max(255)
        .toLowerCase()
        .optional(),
    })
    .strict(),
};

export const getCustomersSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),

      limit: z.coerce.number().int().min(1).max(100).default(20),

      status: customerStatusSchema.optional(),
    })
    .strict(),
};

export const customerNumberParamsSchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
    })
    .strict(),
};

export const getStatusHistorySchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
    })
    .strict(),

  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    })
    .strict(),
};

export const updateCustomerSchema = {
  params: z
    .object({
      customerNumber: customerNumberSchema,
    })
    .strict(),

  body: z
    .object({
      firstName: z.string().trim().min(2).max(100).optional(),

      lastName: z.string().trim().min(2).max(100).optional(),
    })
    .strict()
    .refine(
      (data) => Object.keys(data).length > 0,
      {
        message: "At least one field must be provided.",
      },
    ),
};
