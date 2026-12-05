---
inclusion: always
---

# Security Guidelines

## 1. General Principles

- Treat all external input and data as untrusted.
- Apply defense in depth.
- Follow the principle of least privilege.
- Validate data at system boundaries.
- Never expose sensitive information.
- Never commit secrets or credentials to version control.
- Apply security controls at the layer responsible for enforcing them.
- Do not introduce unnecessary security infrastructure or dependencies.
- Do not assume a security mechanism exists unless it has been implemented and verified.

## 2. Input Validation

- Validate all external API inputs using Zod.
- Validate request parameters, query parameters, headers, and request bodies where applicable.
- Reject invalid input instead of silently correcting or accepting it.
- Enforce appropriate data types, formats, ranges, and length constraints.
- Never trust client-provided identifiers or ownership information.
- Validate incoming data from external services and message consumers.
- Validate file content, size, and actual file type when handling uploads.

## 3. Authorization & Access Control

- Authentication and authorization must not be assumed merely because a request passed through an API Gateway.
- Enforce authorization at the service responsible for the requested resource or operation.
- Verify resource ownership and access permissions before performing sensitive operations.
- Never rely exclusively on client-provided user IDs, account IDs, roles, or permissions.
- Apply least privilege to users, services, and infrastructure components.
- Service-to-service communication must establish and verify the identity of the calling service.
- Authorization failures must prevent the requested operation from executing.

Authentication mechanisms and credential lifecycle management are outside the scope of this document. They must be defined separately by the responsible authentication component.

## 4. API Security

- Apply rate limiting to externally accessible endpoints.
- Protect authentication-related and resource-intensive operations against abuse.
- Apply appropriate rate limits based on the nature and risk of each endpoint.
- Use stricter controls for sensitive operations.
- Return HTTP 429 when rate limits are exceeded.
- Configure CORS explicitly at the appropriate HTTP entry point.
- Enforce request size limits.
- Never expose internal implementation details through API responses.
- Use HTTPS/TLS for external communication.

## 5. Database Security

- Use Prisma's parameterized queries for database operations.
- Never construct raw SQL queries using untrusted input.
- Use parameterized statements whenever raw SQL is necessary.
- Apply least privilege to database users.
- Never expose database credentials or connection strings.
- Restrict database access to the services and components that require it.
- Do not expose sensitive database fields unnecessarily through API responses.
- Apply appropriate access controls to sensitive records.

## 6. Secrets & Sensitive Data

- Never hardcode credentials, API keys, tokens, or encryption keys.
- Use environment variables or an appropriate secret management mechanism.
- Validate required environment variables during application startup.
- Never commit `.env` files containing actual secrets.
- Use separate credentials across environments.
- Redact sensitive fields using Pino's redaction capabilities.
- Never include sensitive values in error messages.
- Collect and process only the sensitive data required for the operation.

## 7. Cryptography & Secure Communication

- Use established and maintained cryptographic libraries.
- Never implement custom cryptographic algorithms.
- Use cryptographically secure random number generation through Node.js `crypto`.
- Use modern, secure cryptographic algorithms and configurations appropriate to the use case.
- Never use MD5 or SHA-1 for security-sensitive hashing.
- Password hashing must use a dedicated password hashing algorithm rather than general-purpose hashing.
- Protect sensitive data in transit using TLS.
- Encryption requirements for sensitive data at rest must be determined according to its classification and risk.

## 8. Logging & Auditing

- Never log passwords, tokens, API keys, secrets, or authentication credentials.
- Avoid logging unnecessary personal or financial information.
- Record relevant authentication and authorization failures.
- Sanitize externally supplied values before including them in logs.
- Keep application logs and audit records conceptually separate.
- Audit records must contain sufficient information to trace the operation without unnecessarily exposing sensitive data.

## 9. Messaging & Service Communication

- Never automatically trust messages received from other services.
- Validate incoming event structures and payloads.
- Use dedicated service credentials with appropriate permissions.
- Restrict service access to the resources it requires.
- Protect internal communication channels.
- Do not expose sensitive information in event payloads unless required by the event contract.
- Preserve the integrity and traceability of security-relevant operations.

Detailed messaging conventions, event contracts, retry policies, and delivery guarantees belong to the messaging documentation.

## 10. Error Handling

- Never expose stack traces, internal paths, database errors, or implementation details in production API responses.
- Return standardized error responses.
- Use appropriate HTTP status codes.
- Log sufficient diagnostic information internally without exposing secrets.
- Never include sensitive values in exception messages.
- Ensure security failures do not result in partially executed sensitive operations.

## 12. Dependencies & Supply Chain

- Prefer maintained and reputable dependencies.
- Review dependencies before introducing them.
- Monitor known security vulnerabilities.
- Address critical and high-severity vulnerabilities according to their actual risk.
- Avoid unnecessary dependencies that increase the attack surface.

## 13. Security Testing

Security-sensitive functionality must include appropriate tests.

Tests should cover, where applicable:

- Unauthorized access attempts.
- Resource ownership violations.
- Invalid and malicious input.
- SQL injection prevention.
- Sensitive data exposure.
- Rate limiting and abuse protection.
- Authorization failures.
- Secure error handling.

Never use actual production credentials or sensitive production data in tests.

## 14. Implementation Guidelines

- Apply these guidelines when implementing or modifying relevant functionality.
- Prefer existing project infrastructure and established patterns.
- Do not duplicate security mechanisms across layers without a clear reason.
- Do not introduce new security dependencies or infrastructure without justification.
- Do not implement speculative security features.
- If a security requirement is unclear or requires an architectural decision, ask for clarification instead of inventing a policy.
- Update security documentation when an established project-wide security decision changes.