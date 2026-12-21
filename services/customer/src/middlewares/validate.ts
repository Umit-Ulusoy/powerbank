import type { RequestHandler } from "express";
import type { ZodType } from "zod";

type SchemaWithOptionalRequest = {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
};

export const validate = (schema: SchemaWithOptionalRequest): RequestHandler => {
  return async (req, _res, next) => {
    try {
      const validated: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      } = {};

      if (schema.body) {
        const result = await schema.body.safeParseAsync(req.body);

        if (!result.success) {
          return next(result.error);
        }

        validated.body = result.data;
      }

      if (schema.query) {
        const result = await schema.query.safeParseAsync(req.query);

        if (!result.success) {
          return next(result.error);
        }

        validated.query = result.data;
      }

      if (schema.params) {
        const result = await schema.params.safeParseAsync(req.params);

        if (!result.success) {
          return next(result.error);
        }

        validated.params = result.data;
      }

      req.validated = validated;

      next();
    } catch (error) {
      next(error);
    }
  };
};