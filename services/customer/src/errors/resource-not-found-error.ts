import { AppError } from "@errors/app-error.js";

export class ResourceNotFoundError extends AppError {
  constructor(
    resource: string,
    code = "RESOURCE_NOT_FOUND",
  ) {
    super(
      `${resource} not found`,
      404,
      code
    );

    this.name = "ResourceNotFoundError";
  }
}