# ADR-015: Idempotency Strategy

**Status:** Accepted, as amended 2026-08-14, 2026-08-15 and 2026-08-17 (Stripe forwarding, inline in Section 4), 2026-10-13 (error caching, admission and claim fencing; see [Amendment](#amendment--2026-10-13)), 2026-10-21 (a required cache policy; see [Amendment](#amendment--2026-10-21)), 2026-12-24 (the pricing form sends no key), 2026-12-28 ([direct cancellation review](#amendment--2026-12-28)) and 2027-01-02 ([our own broken replies](#amendment--2027-01-02))
**Date:** 2026-02-07
**Decision Makers:** Engineering
**Depends On:** ADR-001 (Clean Architecture Layers), ADR-006 (Error Handling Strategy), ADR-007 (Dependency Injection)

---

## Context

Several user-facing actions create external side effects that must not be duplicated:

- **Starting a practice session** allocates a question set and persists a session row.
- **Creating a checkout session** initiates a Stripe Checkout flow with a payment intent.
- **Submitting an answer** records an attempt and updates session state.

Network retries, double-clicks, and React Strict Mode re-renders can all cause the same logical action to fire more than once. Without idempotency, duplicates corrupt state (e.g., two sessions created for one click, two Stripe charges).

Stripe provides its own idempotency key mechanism for API calls, but our application also needs **application-level idempotency** to prevent duplicate use case execution regardless of which external service is involved.

---

## Decision

Implement a **claim-execute-store** idempotency pattern backed by a Postgres table, with the following components:

### 1. Port: `IdempotencyKeyRepository`

Defined in `src/application/ports/idempotency-key-repository.ts`. The interface provides:

- `claim(userId, action, key, expiresAt)` — Attempts to insert a row. Returns `true` if the caller "wins" the claim (should execute), `false` if a concurrent request already claimed it.
- `find(userId, action, key)` — Reads an existing record (returns `null` if expired or missing).
- `storeResult(userId, action, key, resultJson)` — Persists the successful result for replay.
- `storeError(userId, action, key, error)` — Persists the error for replay.
- `pruneExpiredBefore(cutoff, limit)` — Garbage collection for old keys.

The composite key is `(userId, action, key)` — scoped per-user, per-action, per client-provided idempotency key.

### 2. Wrapper: `withIdempotency<T>()`

Defined in `src/adapters/shared/with-idempotency.ts`. Orchestrates the full lifecycle:

```text
1. Attempt claim(key)
   ├── Claimed → execute() → storeResult() → return result
   │                └── on error → storeError() → throw
   └── Not claimed → poll for result
        ├── Result found → return cached result
        ├── Error found → throw cached error
        └── Timeout → throw CONFLICT
```

Configuration:
- **TTL:** 24 hours (default) — keys auto-expire.
- **Max wait:** 2 seconds — how long a duplicate request polls before timing out.
- **Poll interval:** 50ms — polling frequency for concurrent request resolution.

The keyed request path remains the cleanup owner: before claiming a key,
`withIdempotency` invokes `pruneExpiredBefore` as best-effort, warn-visible,
fail-open work. The repository performs that prune as one bounded statement:
a `WITH candidates` selection ordered by `expires_at` and the composite primary
key, `FOR UPDATE SKIP LOCKED`, followed by `DELETE ... USING candidates ...
RETURNING`. The delete joins on `(user_id, action, key)` and retains the
`expires_at < cutoff` guard. The prune method does not open an explicit
select-then-delete transaction.

### 3. Client-Side Key Generation

Controllers accept an optional `idempotencyKey` (UUID) from the client when replaying the prior successful result is semantically correct for that operation. For duplicate-sensitive actions such as practice session start, answer submission, bookmark toggle, and checkout creation, the UI generates a client UUID for the logical action and reuses it on retry. This ensures:
- First request claims the key and executes.
- Retries with the same key receive the cached result.
- A new logical action gets a new key.

Short-lived redirect/session artifacts are the important exception. Stripe Billing Portal sessions are intentionally created on demand by the default manage-billing UI, which omits an idempotency key. Replaying a cached portal URL after Stripe's short validity window is incorrect, so portal-session idempotency remains an explicit opt-in for callers that truly need retry coordination.

### 4. Stripe Forwarding

When a controller elects to use an idempotency key, adapters forward it to Stripe via `PaymentGatewayRequestOptions.idempotencyKey`, ensuring both our DB and Stripe see the same deduplication key. Adapters must not invent deterministic fallback keys for operations where replaying a prior short-lived redirect/session URL would be semantically wrong.

**Amendment (2026-08-14 — DEBT-466; extended 2026-08-15 — DEBT-467; reconciled 2026-08-17 — DEBT-470):** the default rule above and the Billing Portal example remain binding. BUG-245's subscription Checkout path is one deliberate, bounded exception: its caller UUID remains application-level idempotency while the Stripe adapter derives a deterministic provider key to collapse concurrent same-plan creates. DEBT-467 extends the same narrow license to the trial-payment-method setup path after adding strict live retrieval. These exceptions are licensed only while all of these conditions remain true:

- every created or replayed Checkout Session on either exception path is retrieved after create so the adapter decides from live status rather than the saved create body. The policies deliberately split: subscription Checkout keeps its bounded, logged, test-pinned created-snapshot fallback when retrieval exhausts its retries or returns a mismatched id; after a matching-id retrieve, the shared merge may backfill nullable fields from the created snapshot, but trial setup requires a live status before that merge and fails closed on exhausted retrieval, mismatched id, or absent live status;
- after an inactive primary result, subscription Checkout may select the unique newest full-renewal-metadata Session through a bounded, reverse-chronological provider-list scan before entering its named recovery ladder. An open listed candidate is live-retrieved and reused only while active; an ambiguous, malformed, incomplete, or failed scan falls back to the deterministic primary result and the bounded ladder. Trial setup does not use this scan and retains its own named, bounded strict-retrieval ladder;
- subscription trial variants remain scoped by `:trial:{days}`, while setup keys remain scoped by user, external subscription, disclosure version, stale Session, attempt, and request fingerprint as applicable; and
- changed create parameters recover through a request-fingerprint key rather than silently reusing mismatched parameters.

The setup path was deliberately excluded on 2026-08-14: a test-mode probe created an `open` setup Session, expired it, and then observed same-key create replay return the saved `open` body and URL while live retrieve returned `expired`; the then-current adapter did not retrieve after create. The 2026-08-15 DEBT-467 implementation resolves that premise: primary and recovery setup creates now require matching-id live retrieval with a present status, terminal live Sessions traverse `TRIAL_SETUP_SESSION_REPLAY_TRAVERSAL_LIMIT = 10`, and request-fingerprint recovery plus the deterministic key scopes above remain pinned. That evidence supports the dated extension; it does not turn either exception into general permission for deterministic short-lived redirect keys.

The 2026-08-17 DEBT-470 reconciliation removes retained-chain length from the normal subscription path without changing its license conditions. The bounded scan matches all eleven fields emitted by `checkoutRenewalMetadata`, rejects equal-second ambiguity, and derives the first recovery create through the existing `checkout_session_recovery:{userId}:{plan}:{staleSessionId}[:trial:{days}]` shape. Old and new deployments therefore converge on the same key, and every create still receives the subscription path's existing live-retrieval policy. The ten-rung constant remains only the fallback/race recovery-create cap; setup behavior and key space are unchanged.

---

## Consequences

### Positive

- **At-most-once execution** — Duplicate requests return cached results instead of re-executing.
- **Vendor-agnostic** — Works for any use case, not just Stripe operations.
- **Clean Architecture** — Port in application layer, implementation in adapters. Domain stays pure.
- **Error replay** — Failed operations cache their error, so retries see the same error without re-executing.
- **Self-cleaning** — TTL + `pruneExpiredBefore` prevent unbounded table growth.

### Negative

- **Extra DB round-trip** — Every idempotent action requires a claim query before execution.
- **Polling overhead** — Concurrent duplicate requests poll until result appears or timeout.
- **Serialized execution** — Only one request per key executes; others wait.

### Mitigations

- Claim uses `INSERT ... ON CONFLICT DO NOTHING` — single atomic operation.
- 50ms polling with 2-second timeout keeps overhead bounded.
- TTL ensures stale keys don't persist indefinitely.

---

## Compliance

- `src/adapters/shared/with-idempotency.test.ts` covers claim, replay, error replay, timeout, and concurrent scenarios.
- `src/adapters/controllers/practice-controller-*.test.ts`, `src/adapters/controllers/question-controller.test.ts`, and `src/adapters/controllers/billing-controller.test.ts` verify reused idempotency keys return cached results and do not re-execute use cases.
- `tests/integration/idempotency-key-repository.integration.test.ts` verifies the Postgres idempotency repository behavior end-to-end (`DrizzleIdempotencyKeyRepository`).
- Controllers that accept `idempotencyKey` are documented in `docs/product/specification.md`.

---

## References

- `src/application/ports/idempotency-key-repository.ts` — Port interface
- `src/adapters/shared/with-idempotency.ts` — Wrapper implementation
- `src/adapters/repositories/drizzle-idempotency-key-repository.ts` — Postgres implementation
- `db/schema.ts` — `idempotency_keys` table
- ADR-005 (Payment Boundary) — Stripe idempotency key forwarding
- ADR-006 (Error Handling Strategy) — Error code propagation through cached errors
- Stripe Docs — Billing Portal sessions: https://docs.stripe.com/customer-management/integrate-customer-portal
- Stripe Docs — Idempotent requests: https://docs.stripe.com/api/idempotent_requests

## Amendment — 2026-10-13

Corrections of fact. The claim-execute-store decision is unchanged.

- **An error is cached only when the action's policy says so.** Without a `shouldCacheError` policy, `withIdempotency` caches every error `execute()` throws, transient ones included, and replays it for the rest of the key's 24 hours (BUG-289). Every keyed action therefore passes a policy, and `executeIdempotent` also caches any `ZodError` that `execute()` throws, such as an output that fails its schema; invalid input never reaches it, because `createAction` validates input first. Nine actions take theirs from `src/adapters/controllers/shared/idempotency-error-policy.ts`, which caches a determinate outcome, one a retry would repeat, and aborts the claim on any other error so that a retry runs again. An outcome derived from state that can change, such as `ALREADY_SUBSCRIBED`, is not determinate. Answer submission also caches an indeterminate error, `INTERNAL_ERROR` or one from outside the application, unless persistence reports a certain rollback, as a fence against a duplicate attempt. The three practice-session lifecycle actions use `practice-session-idempotency-policy.ts`: ending or discarding a session caches no error, and finalizing exam answers caches every error but a concurrent state change, while the session page gives the next attempt a new key after any returned error but a conflict. This qualifies "on error → storeError()" in Section 2 and "Error replay" under Consequences.
- **Rate limits run only on a fresh claim.** A keyed action passes its rate limit as the wrapper's `beforeExecute` hook, which runs only for the request that wins a fresh claim, so a replay returns the stored outcome whatever the caller's remaining quota (DEBT-424). A denial aborts that claim and is never stored under the key. A limiter inside `execute()` would cache `RATE_LIMITED` for the key's lifetime (BUG-259).
- **Claims are fenced; execution is not.** Section 1's port summary predates the token: in `src/application/ports/idempotency-key-repository.ts`, `claim` returns the claim's `claimedAt` rather than a boolean, and `storeResult`, `storeError` and `abortClaim` take it and act only on that still-pending claim, so a late or aborted execution cannot overwrite a newer claim's outcome. Besides the `INSERT ... ON CONFLICT DO NOTHING` that Mitigations names, `claim` runs an `UPDATE` that takes over an expired key or an abandoned claim, one still pending with no error after `DEFAULT_IDEMPOTENCY_ZOMBIE_THRESHOLD_MS` (60 seconds); each statement is atomic, and the pair is not one operation. A takeover does not stop an execution still running past that threshold: both can perform their side effects, and only the newer claim's outcome is stored. This qualifies "At-most-once execution" and "Serialized execution" under Consequences.

## Amendment — 2026-10-21

A correction of fact. The claim-execute-store decision is unchanged.

- **A keyed action cannot omit its cache policy.** `withIdempotency` and `executeIdempotent` take `shouldCacheError` as a required input, so the type checker refuses a keyed action without one (DEBT-529). The 2026-10-13 amendment's sentence on an action without a policy describes the earlier default, under which BUG-289 cached a transient error. A policy that throws still caches the original error, and `executeIdempotent` still caches any `ZodError` whatever the policy returns.

## Amendment — 2026-12-24

One change to Section 3 and one correction of fact (DEBT-414 F19b). The claim-execute-store decision is unchanged.

- **The pricing form sends no key.** This takes checkout creation off Section 3's list of actions that send one. A checkout for another plan or trial end expires the customer's earlier Stripe page. With a key fixed at render, a buyer who went back to the earlier pricing page was sent to that expired page, for up to 24 hours. The gateway already gives repeated and concurrent submits of one offer the same live page (BUG-245, Section 4), so the key added only that risk. `createCheckoutSession` still accepts one from a caller that wants a replay.
- **Both manage-billing forms send a key.** Section 3 says the default one omits it. Since BUG-232 each opts in with a key fixed when the form renders, so only a resubmit of the same rendered form replays its portal URL.

## Amendment — 2026-12-28

Sections 3 and 4 distinguish a direct cancellation review from management (DEBT-549). The two management forms keep their render-time keys. The separate **Cancel subscription** action sends no key or subscription ID. The controller ignores any supplied key and checks the rate limit, current subscription and ownership on each visit. Replaying a URL could bypass those checks after the subscription changed.

The gateway gives a cancellation review a fresh `portal_cancel:` key, reused only for transport retries of that request. This separates the [Stripe deep link](https://docs.stripe.com/customer-management/portal-deep-links) from a management session with different parameters. Opening a review makes no subscription change. Stripe asks the subscriber to confirm.

## Amendment — 2027-01-02

A change to what a cached error says (DEBT-559). Two keyed actions, finalizing an exam and opening the billing portal, check their own fresh reply inside `execute()`. The `ZodError` of such a check used to be stored as `VALIDATION_ERROR`, "Invalid input". `executeIdempotent` now turns it into a `BrokenReplyError` first, and stores it as `INTERNAL_ERROR`, still whatever the policy returns. So the first reply and every replay say that we failed, not that the request was wrong. An error that an earlier release stored keeps its old words until it expires, within 24 hours.

`outputSchema` is applied only when a stored result is replayed, never to a fresh one. A stored result that fails it is an `INTERNAL_ERROR`, as before.

One error is no longer cached at all. Starting a session checks the record that our server has built for it. A failure there used to be stored as `VALIDATION_ERROR`. It is an `INTERNAL_ERROR` now, which that action's cache policy does not store, so a retry runs again.
