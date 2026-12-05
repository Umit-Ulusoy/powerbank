---
inclusion: always
---

# Project Structure and Architecture

## Architectural Style

PowerBank follows a microservices architecture.

Individual services use a layered architecture to organize their internal responsibilities.

Customer Service follows a responsibility-oriented layered architecture rather than feature-based organization.

Each microservice is responsible for its own business capabilities and data ownership.

Services should remain independently understandable and maintain clear boundaries.

Do not introduce architectural patterns or layers solely for the sake of architectural complexity.

## Service Organization

Do not assume that every service must have an identical directory structure.

When working on an existing service:

1. Inspect its current directory structure.
2. Understand the responsibilities of existing modules.
3. Follow established conventions within that service.
4. Extend the existing structure before introducing new organizational patterns.

The actual implementation takes precedence over assumed or generic architecture templates.

## Customer Service Structure

Customer Service is the initial reference for the project's backend organization.

Its architecture is responsibility-oriented rather than feature-based.

Existing directories include:

- `controllers/`: HTTP request handling and response coordination.
- `services/`: Business operations and application-level orchestration.
- `lib/`: Shared infrastructure utilities and reusable technical components.
- `config/`: Application and infrastructure configuration.
- `errors/`: shared error classes.

Other responsibility-specific directories may be introduced when justified by actual requirements.

Examples include:

- `middleware/`
- `events/`
- `publishers/`
- `workers/`

These are examples, not mandatory directories. Inspect the existing service before deciding where new modules belong.

Keep `lib/` focused on reusable technical utilities. Do not use it as a general-purpose directory for unrelated business logic.

## Layer Responsibilities

### Controllers

- Handle HTTP requests and responses.
- Coordinate request-level operations.
- Delegate business operations to the service layer.
- Avoid embedding business logic or direct infrastructure implementation.

### Services

- Contain business operations and application-level orchestration.
- Coordinate database operations and relevant business rules.
- Use Prisma transactions when multiple database operations must succeed or fail atomically.
- Avoid becoming thin forwarding layers without meaningful responsibility.
- Avoid depending on HTTP-specific request and response objects.

### Infrastructure Modules

- Encapsulate technical concerns such as messaging, logging, database connections, and external integrations.
- Expose clear interfaces to the parts of the application that need them.
- Avoid duplicating infrastructure that already exists.

### Middlewares

- Handle cross-cutting HTTP request concerns.
- Examples include authentication, request context, correlation identifiers, and centralized error handling.

### Workers

- Handle background and asynchronous processing.
- Remain independent of HTTP request and response handling.
- Reuse existing application and infrastructure components where appropriate.
- Manage their lifecycle, concurrency, retries, and failure handling explicitly.

## Dependency Direction

- Controllers may depend on services and request-level infrastructure.
- Services must not depend on controllers or HTTP-specific modules.
- Infrastructure modules must not depend on controllers.
- Workers must not depend on HTTP request or response handling.
- Business operations should not depend unnecessarily on Express request or response objects.
- Infrastructure dependencies should be explicit.
- Avoid circular dependencies.
- Reuse existing infrastructure through its established public interfaces.

## Database Ownership

Each microservice owns its database and data access responsibilities.

A service must not directly access another service's database.

Cross-service data exchange should happen through explicitly defined APIs or messaging contracts.

## Communication Between Services

- Use synchronous HTTP communication when an immediate response is required.
- Use asynchronous messaging when operations can be decoupled.
- Define event contracts explicitly.
- Account for duplicate delivery, retries, and failure scenarios.
- Do not assume message ordering or exactly-once delivery unless explicitly guaranteed by the implementation.

## Architectural Changes

Before introducing a new layer, directory, abstraction, or architectural pattern:

1. Inspect the existing implementation.
2. Identify the concrete problem that requires the change.
3. Evaluate whether existing components can handle the responsibility.
4. Prefer the simplest maintainable solution.
5. Explain significant architectural changes before implementing them.

Do not perform broad architectural refactoring as part of an unrelated feature implementation.

## Important Constraints

- Do not introduce feature-based directory organization into Customer Service.
- Do not introduce Repository Pattern by default.
- Do not create additional service layers that only forward method calls.
- Do not duplicate existing infrastructure.
- Do not force identical internal structures across all microservices.
- Preserve existing naming, module, and import conventions unless a deliberate change is approved.