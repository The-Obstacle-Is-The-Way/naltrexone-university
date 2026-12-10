# ADR-008: Logging and Observability Strategy

**Status:** Accepted, as amended 2026-12-10 (request IDs come from the platform; see [Amendment](#amendment--2026-12-10))
**Date:** 2026-01-31
**Decision Makers:** Architecture Team
**Depends On:** ADR-001 (Clean Architecture Layers), ADR-006 (Error Handling)

---

## Context

We need production-grade observability for a subscription SaaS while minimizing risk:

- Logs must be searchable and machine-parseable (structured)
- Logs must not leak PII/secrets (security + privacy)
- Logs must support correlation (request-scoped identifiers)
- Logging must respect Clean Architecture (domain has zero logging imports)

---

## Decision

### Structured Logging

We log structured JSON to stdout (Vercel-compatible). We standardize on **Pino** for performance and structured output.

**Implementation location (framework layer):**

- `lib/logger.ts` exports a configured Pino logger.
- `lib/request-context.ts` provides request-scoped context (at minimum `requestId`), so logs can be correlated across a single request/action.

Controllers and route handlers emit logs with:

- `requestId`
- `userId` (internal UUID only; never email)
- `action` / `route`
- `durationMs`
- `errorCode` (when applicable)

**Request ID rules:**

- Generate `requestId` at the entry point (route handler or server action) using `crypto.randomUUID()`.
- Include `requestId` on every log line emitted while handling that request/action (directly or via a child logger).

### Redaction Rules

Never log:

- passwords, tokens, API keys, headers, cookies
- Stripe secrets/webhook signatures
- raw request bodies (especially webhooks)
- user emails (use internal `userId` instead)

### Layer Rules

- **Domain:** no logging imports, no side effects.
- **Application/use cases:** logging is optional; if used, depend on a logging port (interface) rather than a concrete logger.
- **Adapters/frameworks:** primary logging location (controllers, route handlers).

---

## Consequences

### Positive

- Debuggable production incidents with correlation IDs
- Security-by-default posture via redaction + discipline

### Negative

- Some boilerplate around request context and sanitization

### Mitigations

- Centralize logger creation + helpers in `lib/` (framework layer)

---

## Compliance Checklist

- [ ] No PII in logs (emails, names)
- [ ] No secrets in logs (keys, tokens, signatures)
- [ ] Domain layer has zero logging imports
- [ ] Controllers include `requestId` + `userId` when available

---

## Amendment — 2026-12-10

Request IDs come from the platform, not from the app (DEBT-528, step 1). This replaces the `lib/request-context.ts` line, the `requestId` log field, the "Request ID rules" and the checklist's `requestId` item above. The rest of the decision is unchanged.

- **What changed.** `lib/request-context.ts` is deleted. No entry point makes a `requestId`, and no logger is given one. Route handlers and server actions log through the root logger in `lib/logger.ts`, or through the logger their container injects, which is the same one.
- **Why.** Vercel puts its own request ID on every runtime log line a request writes, and its log search filters by it (`vercel logs --query 'requestId:"<id>"'`). The app's random UUID was a second, unrelated ID on the same lines. Only the five entry points that built it by hand carried it, none passed an incoming ID or a user ID, and nothing outside Vercel read it. A log drain, if one is added, carries Vercel's ID on each line as well.
- **What still holds.** Logs stay structured and redacted. A log line carries the fields its own code sets: an `action` or a `route`, and an internal `userId`, where it sets one. The removed helper added none of these, so a line without them, such as the health check's failure, reads as it did. The Context's "correlation" is met by Vercel's ID.
- **Guard.** `tests/request-id-logger-source-scan.test.ts` fails on a `.child()` or `.setBindings()` call, or a `pino()` `base` or `mixin` option, that binds a top-level `requestId` in server code. It follows bindings and options written in the call, and a constant or a function of the same file that the call names directly. It does not follow a property of an object (`context.bindings`), a destructured name, a parameter or a value from another module.
