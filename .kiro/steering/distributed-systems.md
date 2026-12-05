---
inclusion: auto
---

# Distributed Systems

## Core Principles

PowerBank uses a microservices architecture where services operate independently and communicate through explicitly defined interfaces and asynchronous messaging.

Distributed operations must account for partial failures, network uncertainty, concurrent execution, duplicate requests, and eventual consistency.

Follow these principles:

- Do not assume distributed operations are atomic.
- Do not assume network requests always succeed or fail immediately.
- Do not assume exactly-once execution or delivery.
- Design critical operations to tolerate retries and duplicate execution.
- Make consistency guarantees and failure behavior explicit.
- Prefer established reliability patterns over custom infrastructure.
- Do not introduce distributed systems complexity without a concrete requirement.

## Data Consistency

- Each service owns its data and is responsible for maintaining its local consistency.
- Do not directly access another service's database.
- Use database transactions to maintain atomicity within a single service boundary.
- Do not assume a database transaction can guarantee atomicity across multiple services.
- Use asynchronous communication and eventual consistency when operations span independent services and immediate consistency is not required.
- Define how partially completed distributed operations are handled.
- Do not silently ignore failures that may leave related services in inconsistent states.

## Idempotency

Idempotency ensures that retrying an operation does not unintentionally execute its business effect more than once.

Use idempotency for operations where duplicate execution could cause incorrect state changes or unintended side effects. Not every endpoint requires idempotency.

### Existing Implementation

The project already provides an Idempotency Service:

- File: `services/idempotency-service.ts`
- Main function: `executeIdempotently(options, operation)`

Function arguments:

- `options`:
  - `scope: string` — identifies the operation's idempotency scope.
  - `idempotencyKey: string` — identifies duplicate requests.
  - `payload: unknown` — used to generate the request fingerprint.
  - `ttlMs?: number` — optional record expiration duration.
- `operation`: callback receiving `Prisma.TransactionClient` and returning `Promise<{ statusCode: number; body: T }>`.

The function returns:

- `statusCode`
- `body`
- `replayed` — indicates whether a previously completed result was returned.

The function manages the idempotency record, business operation, and stored response within the same database transaction.

### Requirements

- Reuse `executeIdempotently` instead of implementing separate idempotency mechanisms.
- Define an appropriate scope and request payload for each operation.
- Reject reuse of the same key with a different logical request.
- Handle concurrent requests using the same key safely.
- Ensure business changes and the completed idempotency result are committed atomically.
- Define appropriate expiration and failure behavior.
- Do not assume an idempotency key alone prevents duplicate side effects in external systems.

Follow the existing API contract when handling new requests, concurrent duplicates, completed retries, conflicting payloads, and expired records.

## Transactional Outbox

The Transactional Outbox pattern maintains consistency between local database changes and the intention to publish corresponding events.

### Existing Implementation

The project already provides an Outbox Service and an Outbox Worker.

Outbox Service:

- File: `services/outbox-service.ts`
- Main function: `saveOutboxEvent(tx, input)`

Function arguments:

- `tx`: `Prisma.TransactionClient` — the existing database transaction.
- `input`:
  - `aggregateId: string`
  - `aggregateType: string`
  - `eventType: string`
  - `eventVersion?: number`
  - `payload: Prisma.InputJsonValue`
  - `metadata?: Prisma.InputJsonObject`

The function returns `Promise<string>`, containing the created event ID.

It does not create its own transaction. The caller must provide the transaction so that the business changes and Outbox event can be persisted atomically.

### Transaction Requirements

- Reuse `saveOutboxEvent` for creating Outbox events.
- Persist business changes and their corresponding Outbox event in the same database transaction.
- Never publish an event before the transaction containing its corresponding business changes has successfully committed.
- Do not publish directly to the message broker as a substitute for transactional Outbox persistence.
- Do not introduce duplicate Outbox persistence or publishing mechanisms.

### Event Publishing

The existing Outbox Worker is responsible for processing pending events and publishing them to the configured message broker.

Its implementation must account for:

- Atomic event claiming and concurrent worker execution.
- Processing leases and lease expiration.
- Publisher confirmations where supported by the broker.
- Transient and permanent publishing failures.
- Bounded retry policies and retry scheduling.
- Graceful worker shutdown.
- Recovery of events left in an intermediate state.

Reuse the existing Worker rather than creating another publishing mechanism.

### Delivery Guarantees and Event State Management

- Treat Outbox publishing as at-least-once delivery.
- Do not claim exactly-once delivery.
- A worker may publish an event successfully and fail before marking it as published, resulting in duplicate publication.
- Consumers must tolerate duplicate event delivery when processing operations with side effects.
- Event publication success and consumer processing success are separate concerns.
- Keep event states and transitions explicit.
- Ensure only the worker holding a valid claim or lease can update the corresponding event state.
- Preserve sufficient failure information for troubleshooting.
- Keep retry behavior deterministic and bounded.
- Do not introduce new event states without a concrete requirement.

The existing Outbox implementation and accepted architectural decisions define the supported states and transitions.

## Concurrency Control

Distributed and concurrent operations must protect shared state from conflicting updates.

- Identify race conditions in operations that can execute concurrently.
- Use database constraints as the final protection for uniqueness and integrity requirements.
- Prefer atomic database operations for concurrency-sensitive state transitions.
- Use transactions and appropriate locking strategies where required.
- Do not rely exclusively on application-level checks for invariants that must be enforced under concurrency.
- Avoid holding database locks longer than necessary.
- Make worker claiming and state transitions safe under concurrent execution.

## Failure Handling and Recovery

Distributed systems must assume that individual components can fail independently.

Account for failures such as:

- Database connection loss.
- Message broker unavailability.
- Network timeouts.
- Process termination during an operation.
- Partial completion of distributed workflows.
- Duplicate requests and message delivery.
- Expired processing leases.
- Temporary dependency failures.

Follow these principles:

- Distinguish transient failures from permanent failures.
- Retry only operations that are safe to retry.
- Use bounded retry policies and appropriate backoff strategies.
- Avoid uncontrolled retry loops.
- Preserve enough context to investigate failures.
- Define recovery behavior for operations that cannot complete automatically.
- Do not silently discard events or business operations that require further processing.

## Distributed Transactions and Sagas

- Do not introduce distributed transactions by default.
- Prefer local transactions within individual service boundaries.
- When a business workflow spans multiple services, evaluate whether orchestration or choreography is appropriate.
- Consider the Saga pattern when a multi-service workflow requires explicit coordination and compensating actions.
- Define compensation behavior based on business semantics rather than assuming every operation can be reversed.
- Do not introduce a Saga implementation before a concrete cross-service workflow requires it.

## Observability and Traceability

Distributed operations should be traceable across service boundaries.

- Propagate correlation identifiers through relevant service calls and asynchronous messages.
- Preserve useful context when logging failures.
- Distinguish request identifiers, correlation identifiers, and event identifiers according to their purposes.
- Avoid logging sensitive data.
- Ensure asynchronous processing can be correlated with the operation that produced the event.
- Do not introduce separate tracing infrastructure without a demonstrated requirement.

## Implementation Workflow

Before implementing or changing distributed systems functionality:

1. Identify the business operation and its consistency requirements.
2. Check existing implementations, relevant tests, and ADRs before introducing new infrastructure.
3. Reuse `executeIdempotently` for operations requiring idempotency.
4. Reuse `saveOutboxEvent` and the existing Outbox Worker for Outbox-related operations.
5. Respect existing function signatures, transaction boundaries, and responsibilities.
6. Identify possible failure points, retries, duplicate execution, and concurrency scenarios.
7. Extend existing infrastructure only when a concrete requirement cannot be met by its current capabilities.
8. Implement the smallest solution that satisfies the requirements.
9. Add tests for important failure, retry, and concurrency scenarios.
10. Document significant changes to consistency guarantees, delivery behavior, retry policies, or failure recovery through ADRs where appropriate.
