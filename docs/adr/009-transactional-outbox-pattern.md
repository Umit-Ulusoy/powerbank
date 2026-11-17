# ADR-009: Transactional Outbox Pattern

## Status
Accepted

## Date
2026-11-17

## Context
Publishing events directly to RabbitMQ introduces a consistency problem between database transactions and message delivery.
A successful database transaction followed by a failed message publication can result in lost events.
Publishing before the transaction commits can expose events for operations that eventually roll back.
We need a mechanism to persist business changes and their corresponding events atomically while keeping message publishing asynchronous.

## Decision
We will implement the Transactional Outbox Pattern.
Business operations and their corresponding Outbox events must be persisted within the same database transaction.
A background worker will retrieve pending Outbox events and publish them to RabbitMQ.
It will manage event claiming, publication, retries, and delivery status updates.

The system will provide at-least-once delivery. Consumers must handle duplicate events idempotently.
Outbox events will contain:
- A unique event identifier.
- Aggregate identity and type.
- Event type and schema version.
- Event-specific payload.
- Optional technical metadata, including correlation ID.

Outbox records will use the following states:
- `PENDING`: Waiting for publication or retry.
- `PUBLISHED`: Successfully published and confirmed by RabbitMQ.
- `DEAD`: Permanently failed after exhausting retry attempts.

Successful publication requires RabbitMQ publisher confirmation and routing verification.
Strict event ordering is not guaranteed.

## Consequences

### Positive
- Business changes and corresponding events are persisted atomically.
- Event publishing is decoupled from business request processing.
- Failed publications can be retried.
- Permanently failed events can be identified and monitored.

### Negative
- Additional database storage and background processing are required.
- Consumers must implement idempotent processing.
- The system requires retry and recovery mechanisms.
- Eventual consistency replaces immediate event delivery.

### Neutral
- Outbox records require a retention and cleanup strategy.
- Strict event ordering is outside the scope of this decision.

## Alternatives Considered

### Option 1: Direct Event Publishing
Rejected because database commits and message publication cannot be guaranteed to succeed or fail atomically.

### Option 2: Distributed Transactions (2PC)
Rejected due to additional complexity and operational overhead.

### Option 3: Transactional Outbox Pattern
Accepted because it provides atomic persistence without requiring distributed transactions.

## Implementation Notes
- Outbox persistence and event publishing are separate responsibilities.
- Outbox persistence must use the caller's database transaction.
- Worker implementation details, including claiming strategy, lease duration, batch size, retry intervals, and lifecycle management, are defined during implementation.

## References
- [Transactional Outbox Pattern - microservices.io](https://microservices.io/patterns/data/transactional-outbox.html)
- [RabbitMQ Publisher Confirms](https://www.rabbitmq.com/docs/confirms)
- ADR-006: Correlation ID
- ADR-007: Structured Logging