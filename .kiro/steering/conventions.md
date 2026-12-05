---
inclusion: always
---

# Engineering Conventions

## General Principles

- Write clear, maintainable, and production-oriented code.
- Prefer simplicity over unnecessary abstraction.
- Follow established project conventions.
- Avoid speculative implementations and premature optimization.
- Do not introduce dependencies, abstractions, or design patterns without a concrete justification.
- Preserve existing behavior unless a change is explicitly required.
- Keep changes focused on the requested task.

## File and Directory Naming

- Use `kebab-case` for file names.
- Use lowercase names for directories.
- Use descriptive names that communicate a file's responsibility.
- Use `.ts` for TypeScript source files.
- Use `.test.ts` for test files.
- Do not mix naming styles within the same project.
- Avoid redundant role suffixes when the containing directory already communicates the responsibility.

Examples:

- `customer-service.ts`
- `request-context.ts`
- `correlation-id.ts`
- `customer.test.ts`

## TypeScript Naming

- Variables and functions: `camelCase`
- Classes: `PascalCase`
- Interfaces: `PascalCase`, without an `I` prefix.
- Type aliases: `PascalCase`
- Enums: `PascalCase`
- Enum members: `UPPER_SNAKE_CASE`
- Constants: `UPPER_SNAKE_CASE` for true module-level constants that represent fixed values; ordinary variables should remain `camelCase`.

Use descriptive names. Avoid unclear abbreviations and overly generic names.

Do not prefix interface names with `I`.

Examples:

- `CustomerService`, not `ICustomerService`
- `CreateCustomerInput`, not `ICreateCustomerInput`

## Type Safety

- Prefer explicit and accurate types.
- Avoid `any`. Use `unknown` when the type is genuinely unknown and narrow it safely.
- Avoid unnecessary type assertions.
- Prefer discriminated unions when modeling states with distinct behavior.
- Keep types close to their usage unless they are genuinely shared.
- Do not create generic type files or shared abstractions without a demonstrated need.

## Imports and Modules

- Follow the existing ESM and TypeScript module configuration.
- Preserve the project's established import conventions, including file extensions where required.
- Use the following path aliases for imports from the `src` directory:

  - `@errors/*` → `src/errors/*`
  - `@controllers/*` → `src/controllers/*`
  - `@config/*` → `src/config/*`
  - `@models/*` → `src/models/*`
  - `@middlewares/*` → `src/middlewares/*`
  - `@services/*` → `src/services/*`
  - `@http/*` → `src/http/*`
  - `@lib/*` → `src/lib/*`
  - `@helpers/*` → `src/helpers/*`
  - `@/*` → `src/*`

- Prefer specific aliases (`@services/*`, `@errors/*`, etc.) when importing from their corresponding directories.
- Use `@/*` for modules that do not have a dedicated alias.
- Use relative imports for nearby modules when they improve readability and do not introduce excessive directory traversal.
- Do not introduce additional aliases without a clear architectural or maintainability benefit.
- Keep alias definitions centralized in the TypeScript configuration.
- Ensure alias resolution works consistently across development, testing, type checking, and production environments.
- Do not use aliases to bypass architectural boundaries or create unnecessary cross-layer dependencies.
- Prefer named exports for ordinary modules unless the existing module design or framework integration justifies default exports.
- Avoid circular dependencies.
- Do not introduce barrel files solely for convenience.

## Error Handling

- Handle errors explicitly at appropriate application boundaries.
- Use the existing application error infrastructure where applicable.
- Do not silently swallow errors.

## Logging

- Use the existing structured logging infrastructure.
- Prefer structured log fields over string concatenation.
- Never log passwords, tokens, secrets, or unnecessary sensitive personal information.
- Choose log levels according to the operational significance of the event.
- Avoid duplicate or excessively verbose logs.

## Validation and Configuration

- Validate untrusted input at system boundaries.
- Use the project's established Zod validation approach.
- Validate environment variables and application configuration at startup.
- Do not rely on unchecked environment variables throughout application code.
- Keep validation separate from business rules where appropriate.

## Database and Transactions

- Use the existing Prisma client and database infrastructure.
- Do not instantiate additional Prisma clients without an explicit architectural reason.
- Use transactions when multiple database operations must be atomic.
- Keep database operations consistent with service data ownership.
- Treat migrations as version-controlled changes.
- Never silently modify an existing migration that may already have been applied.
- Create a new migration when an existing database schema needs to change.

## Asynchronous Operations and Resource Lifecycle

- Handle promise rejections explicitly.
- Avoid unhandled asynchronous operations.
- Manage connections, channels, workers, and other long-lived resources deliberately.
- Implement graceful shutdown for services that own long-lived resources.
- Avoid overlapping background jobs unless concurrency is explicitly designed.
- Consider timeouts, retries, idempotency, and failure handling where relevant.

## Testing

- Use Vitest and follow existing test configuration.
- Name test files using `.test.ts`.
- Test observable behavior rather than private implementation details.
- Cover important success cases, failure cases, and boundary conditions.
- Test concurrency-sensitive behavior where relevant.
- Prefer deterministic tests.
- Avoid arbitrary delays and timing assumptions.
- Do not use shared or production databases for destructive tests.
- Keep tests isolated and ensure test data is cleaned up safely.

## Security

- Treat external input and inter-service messages as untrusted.
- Never commit secrets or credentials.
- Apply authentication and authorization at the appropriate boundaries.
- Avoid exposing sensitive customer information.
- Use parameterized database queries.
- Do not assume internal network communication is inherently trusted.

## API Response Handling

- All API controllers MUST use the centralized response utilities from `src/http/api-response.ts`.
- Use `successResponse()` for successful API responses.
- Use `errorResponse()` for error API responses.
- Do not construct API response bodies manually in controllers.
- Do not introduce alternative response builders or duplicate response formatting logic.
- Correlation IDs are automatically included through the existing request context. Do not manually add them to response metadata.
- Preserve the existing API response contract unless an explicit architectural decision requires changing it.

## AI-Assisted Development Rules

Before implementing a task:

1. Inspect the relevant existing files and dependencies.
2. Understand the current implementation and its conventions.
3. Identify the smallest appropriate change.
4. Explain significant design decisions and trade-offs.
5. Implement only what the task requires.

During implementation:

- Do not invent APIs or methods that do not exist.
- Verify existing interfaces before using them.
- Do not duplicate existing infrastructure.
- Do not modify unrelated files.
- Do not introduce speculative features.
- Do not silently change established architectural decisions.

After implementation:

1. Review the resulting changes.
2. Run relevant tests.
3. Run type checking and build validation when applicable.
4. Report what changed, what was tested, and any remaining limitations.

If a requirement or architectural decision is ambiguous, identify the uncertainty and ask before making a consequential change.

## Documentation

- Keep documentation concise and accurate.
- Update relevant documentation when implementation or architectural decisions change.
- Distinguish current implementation from planned functionality.
- Do not document assumptions as established facts.
- Use ADRs for significant architectural decisions rather than documenting every small implementation choice.