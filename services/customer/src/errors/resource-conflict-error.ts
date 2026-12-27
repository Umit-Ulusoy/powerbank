
import { AppError } from "@errors/app-error.js";

export class ResourceConflictError extends AppError {
  constructor(
    resource: string,
    field?: string,
    code = "RESOURCE_CONFLICT",
  ) {
    super(
      `${resource} already exists`,
      409,
      code,
      field
        ? [{ field, message: `${resource} already exists` }]
        : [],
    );

    this.name = "ResourceConflictError";
  }
}
