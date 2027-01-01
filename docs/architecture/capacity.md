# Capacity

[ADR-028](../adr/adr-028-capacity-and-performance.md) keeps the application small enough for one operator. [Vercel](https://vercel.com/docs/fluid-compute) can add instances. They share one database and the same provider quotas. **We have no measured live capacity or confirmed first bottleneck.**

## What One Learner Asks For

A typical tutor answer and advance can load a question, refresh the navigator on arrival and after the answer, submit the answer and read its rating. Quick Practice updates all three status counts together. Exam choices stay local until a save boundary. Leaving the page can lose an unsaved selection.

The [Postgres test](../../tests/integration/practice-statement-budget.integration.test.ts) is the source for statement budgets. It compares short and long tutor sessions and exam draft saves with current content and with a revised and a retired question. It also checks Quick Practice. Its counts include access checks. They exclude startup, unrelated actions, retries and finalizing an exam. Fewer statements alone say little about bytes, CPU, wait time or network trips.

## What Each Part Does in a Crowd

| Path | What can go wrong | What to check first |
|---|---|---|
| Practice | A busy instance queues work. More instances can increase pressure on [Neon's pooler](https://neon.com/docs/connect/connection-pooling) and the primary. | Compare warm and cold durations with errors, connection waits, locks and compute in the same interval. The [connection limit](../../lib/db.ts) applies to each client. |
| Requests | A write can commit after the UI times out. | Check the outcome before repeating work. Compare the UI's `timeout-tiers.ts` with `maxDuration` in the app layout and webhook routes. Database lock and statement timeouts apply per operation (migration 0052). They do not bound the whole request. |
| Sign-in | People sharing a network may reach a [Clerk limit](https://clerk.com/docs/guides/how-clerk-works/system-limits) or a local limit before practice slows. | Compare sign-in errors with [edge refusals](./security.md#edge-rules) and the DEBT-503 checks. |
| Billing and webhooks | [Stripe](https://docs.stripe.com/rate-limits) limits both rate and concurrency. A refused or delayed delivery can leave access stale. | Check provider delivery history, processing state and current subscription. [Stripe retries live failures](https://docs.stripe.com/webhooks#automatic-retries) for a limited time. A retry alone does not establish recovery. |
| Daily jobs | Reconciliation and notices have finite batches and run times. [Vercel does not retry failed cron runs](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs). | Check the [schedule and results](./environments.md), including backlog, oldest due work, missed deadlines and failed deliveries. A successful invocation can leave work pending. |
| Email | [Resend quotas](https://resend.com/docs/api-reference/rate-limit) and job limits apply independently. A late notice may be refused even after quota returns. | Inspect the persisted delivery and provider result before [requeueing](../guides/operations/requeue-renewal-notice.md). |
| Availability | A spend pause can stop the site and jobs. A cached home page can hide a database outage. | Check [budgets](./environments.md#vercel-skew-protection-analytics-and-budgets), [operational alerts](./observability.md#operational-alerts) and authorized database health. Use the [recovery guide](../guides/operations/database-recovery.md) before restoring data. |

## When Things Happen at Once

- **Retries.** A keyed write can replay a completed result. An overlapping request can still return a conflict while the first is running ([ADR-015](../adr/adr-015-idempotency-strategy.md)). Draft saves use a separate rule.
- **Two exam tabs.** An older server save timestamp or a shorter recorded duration leaves the stored draft in place. An equal duration can replace a choice. A time-only save preserves it. These rules cannot infer the order of clicks on separate devices. Check the returned choice and distinguish draft saves from the final submission ([R40 and R41](../product/business-rules.md), `exam-draft-overlap-contract`).
- **Content changes.** The session holds its revision. Availability and key changes still affect what can be shown and scored ([practice engine](./practice-engine.md), `session-question-outline-contract`).
- **Payment updates.** Webhook, checkout return and reconciliation can overlap. Writers use a common lock order and check for stale observations ([ADR-017](../adr/adr-017-webhook-processing-lifecycle.md)). Verify the final provider and local states.

## Before a Crowd

Ask for two weeks' notice of an expected group or shared network (DEBT-525).

1. Agree on the group's timing, expected mix of sign-ins, purchases, practice and simultaneous submissions. Keep forecasts and measurements private. Suggest advance sign-in for classes.
2. [Test the current build locally](#how-it-was-measured) for the expected group. Check the primary's utilization and waits, whether Vercel's [spend pause](./environments.md#vercel-skew-protection-analytics-and-budgets) leaves enough room, email quota, alert delivery and who can respond. Get owner approval before any spend or configuration change. An increase in compute only helps a database bottleneck.
3. Group subscriptions by renewal date. Count two early messages per annual renewal. Once DEBT-414 F19a ships, also count the later notice in its own window. Where windows overlap, add up the work due on each run. Include monthly reminders, separate acknowledgments for a trial and for adding a card, backlog and retries. Check the [daily job's](../../src/adapters/jobs/send-due-renewal-notices.ts) selection and dispatch limits against each deadline, allowing for a missed run. Escalate a shortfall before committing to the group.
4. During the event watch timings, timeouts, provider refusals and backlog together. Afterwards verify that writes, deliveries and queues recovered. Record conclusions privately.

## Is It Fast Enough Now?

**Unknown.** The goal covers successful answer saves on warm servers. The linked project's [Vercel metrics](https://vercel.com/docs/cli/metrics) can flag a change in the mix of warm POST requests. Select the linked team and project, a fixed window, production and the session route. Inspect volume, failures and duration percentiles together.

A slow route warrants investigation. A fast route can hide slow saves. The metric combines multiple actions and does not establish the share or success of saves. To evaluate the goal, isolate successful saves by action in a representative window and count the fraction within 500 ms. Report sample size, errors and timeouts alongside it.

## How It Was Measured

The December 2026 comparison used Postgres through PgBouncer and showed high CPU use on one machine. The mix, pacing and short windows of completed requests limit the comparison. It omitted hosted scaling, real network distances, provider calls and browser timeouts.

Ask the owner for the private `local-load-test-method` note. It describes the December setup and procedure. Check it against the current app. Use an isolated local production build with synthetic data and local authentication. Never load-test a deployed site or external service.

Match the next run to the expected group. In a private log, record the revision, starting data, number of simulated learners, action mix, pacing and duration. Use the same conditions for each revision you compare. Count arrivals, completions, failures and work still waiting. Measure slow requests, resource use and recovery after demand falls.

## What Is Missing

Representative production measurements, browser wait (DEBT-479) and the cost of simultaneous long exam submissions (DEBT-450) remain open. Revisit first-view loading, caching (DEBT-349) or infrastructure only when a measured problem justifies the added complexity.
