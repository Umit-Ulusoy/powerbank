# ADR-008: Idempotency Strategy

## Status
Accepted

## Date
2026-11-14

## Context
Distributed systems may encounter network failures, request timeouts, and client retries.
A client may retry an operation even when the original request was successfully processed, potentially causing duplicate side effects.

This is particularly important for operations such as customer creation, account operations, and money transfers.

We need a consistent strategy to prevent duplicate execution while allowing clients to safely retry requests.

## Decision
We will implement database-backed idempotency independently within each service.

The following rules apply:

- Each service maintains its own Idempotency table in its database.
- An idempotency record is uniquely identified by the combination of `scope` and `idempotencyKey`.
- The `scope` distinguishes different operations within the same service.
- A SHA-256 fingerprint is generated from normalized, semantically relevant request data.
- Reusing an idempotency key with a different request fingerprint results in a conflict.
- Successfully completed operations store their response for subsequent replay.
- The idempotency record and the associated business operation must execute within the same database transaction.
- Failed operations must roll back both the idempotency record and associated database changes.
- The default idempotency retention period is 24 hours, starting from successful operation completion.
- Expired keys may be reused for new operations.

This approach ensures that an operation and its idempotency state are committed or rolled back atomically.

## Consequences

### Positive
- Prevents duplicate execution caused by client retries.
- Provides consistent idempotency behavior across services.
- Keeps idempotency data isolated within each service's database.
- Atomic transactions prevent partially committed operations.
- Fingerprint validation prevents accidental reuse of a key for different requests.
- Completed responses can be replayed without executing the operation again.

### Negative
- Requires additional database storage and transaction management.
- Idempotency records require periodic cleanup to prevent unlimited database growth.
- Long-running operations may increase transaction duration and lock contention.

### Neutral
- Each service is responsible for managing its own idempotency records.
- Physical deletion of expired records is separate from logical expiration and key reuse.

## Alternatives Considered

### Option 1: Shared Centralized Idempotency Storage
A centralized idempotency service or database could manage keys across all services.

Rejected because it introduces cross-service dependencies and an additional infrastructure component. Service-local storage is more consistent with our database-per-service architecture.

### Option 2: Idempotency Key Without Request Fingerprinting
Only the idempotency key could be used to identify duplicate requests.

Rejected because the same key could accidentally be reused with different request data, potentially returning an unrelated previous response.

### Option 3: Separate Transactions for Idempotency and Business Operations
The idempotency record and business operation could be committed independently.

Rejected because a failure between the two transactions could leave inconsistent state, such as a completed idempotency record without the corresponding business operation.

## Implementation Notes
- The database enforces uniqueness using `@@unique([scope, idempotencyKey])`.
- The service uses a transaction callback to execute the business operation with the transaction client.
- Idempotency records use `PROCESSING` and `COMPLETED` states.
- Only successfully completed operations are retained for response replay.
- Expired records are eligible for reuse; physical deletion is handled separately through cleanup.
- Related database writes, including future Outbox records, must use the same transaction when they belong to the same business operation.
