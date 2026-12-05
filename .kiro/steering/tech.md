---
inclusion: always
---

# Technology Stack

## Runtime and Language

- Node.js 20+
- TypeScript 5+
- ESM (ECMAScript Modules)

All backend services are primarily developed using TypeScript.

## Backend Framework

- Express 5

Express is used to build HTTP APIs and handle middleware, routing, and request lifecycle concerns.

## Databases and Data Access

- PostgreSQL 16+
- Prisma ORM 7+

PostgreSQL is the primary relational database.

Prisma is used for database access, schema management, migrations, and type-safe queries.

Services are designed around database ownership boundaries. Each microservice should own its data rather than directly accessing another service's database.

## Messaging

- RabbitMQ 3+

RabbitMQ is used for asynchronous communication between services.

Messaging infrastructure should account for delivery guarantees, retries, duplicate messages, failure handling, and message traceability.

Do not assume exactly-once delivery.

## Validation and Configuration

- Zod

Zod is used for runtime validation, particularly for environment variables and external input.

Configuration should be validated rather than relying on unchecked environment variables.

## Logging and Observability

- Pino

Pino is used for structured application logging.

Logs should support request and event traceability through correlation identifiers.

Observability capabilities should evolve incrementally based on operational requirements.

## Testing

- Vitest

Vitest is used for automated testing.

Tests should verify actual behavior and important failure scenarios, not merely implementation details.

Database-dependent and concurrency-sensitive behavior should be tested against an appropriate real database environment when necessary.

## Development and Infrastructure

- Docker
- Docker Compose

Docker is used to provide reproducible development and infrastructure environments.

## Technical Principles

- Prefer established ecosystem tools over unnecessary custom implementations.
- Use TypeScript's type system to make invalid states and incorrect usage harder to express.
- Validate external input at system boundaries.
- Handle asynchronous operations and resource lifecycles explicitly.
- Avoid hidden dependencies and implicit global state.
- Keep infrastructure concerns separate from business logic.
- Do not introduce additional technologies or dependencies without a clear requirement.

## Version Accuracy

The versions listed above represent the project's intended technology baseline.

When implementing features, inspect the actual package manifests and lockfiles to determine the installed versions. Do not assume the installed version matches the intended baseline.

The actual repository configuration takes precedence over this document when reporting the current implementation.