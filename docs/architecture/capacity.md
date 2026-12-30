# Capacity

How the app serves many people at once, what gives way first, and what to do before a crowd. [ADR-028](../adr/adr-028-capacity-and-performance.md) holds the rules.

This repository is public. So this page says how the app scales, not how much traffic would overload it.

## In Short

- **Acting at the same moment is safe.** Double clicks, two tabs, repeated webhooks and content releases during practice each have a rule and a test ([below](#when-things-happen-at-once)).
- **Vercel adds servers by itself.** They all share one database.
- **It was fast enough on the preview deployments.** There, 95% of a practice session's requests to a warm server finished within 0.14 seconds. Production has no representative traffic yet (DEBT-525).
- **Too many people at once make it slow.** In a local load test of one server, the processor filled first and saves took seconds. No request we counted failed, and the server recovered when the crowd shrank. The live site also has time limits, and a request that passes them fails.
- **Nobody has seen the live site take a crowd.** Vercel [allows load tests](https://vercel.com/docs/production-checklist#load-testing) only on its Enterprise plan, and we are on Pro.

## What One Learner Asks For

Each action below is one request from the browser. The app answers it with statements to Postgres, most of them one after another.

|Action|For each tutor question|Database statements, at most|
|---|---|---|
|Load the next question|Once|9|
|Refresh the question buttons|Twice|9|
|Save the answer|Once|21|
|Read the learner's rating of the question|Once|5|
|**Total**|**5 requests**|**53**|

- **A Quick Practice question** takes four requests and at most 25 statements: 6 to load it, 10 to save the answer, 5 to read its rating and 4 to count for all three badges.
- **Saving an exam choice** takes one request and at most 15 statements.
- **Submitting an exam** saves each question in turn, so a long exam takes longest. DEBT-450 says when to change that.
- **Independent work runs side by side.** The dashboard asks for its figures together. The daily jobs handle up to ten customers, or four emails, at a time.

`tests/integration/practice-statement-budget.integration.test.ts` sets these limits, and fails if an action goes over its own. It also runs a session's actions in a short and a longer session, and fails if any takes more statements in the longer one. Submitting an exam, bookmarks and marks for review have no budget yet.

## What Each Part Does in a Crowd

|Part|In a crowd|Its limit|
|---|---|---|
|Public pages|The fixed part of every page is built ahead of time. A signed-out visitor to the home or pricing page costs no database query|Vercel's|
|Servers|Vercel runs several requests on one server, adds servers and spreads requests among them. A new server is slow at first: its first request takes over a second|Each has one processor, which fills first. Vercel [publishes](https://vercel.com/docs/fluid-compute) no number of requests for each server|
|Database connections|Each server shares ten among everyone it serves. [Neon's pooler](https://neon.com/docs/connect/connection-pooling) shares the database's own connections among the servers|A request waits its turn, until Vercel ends it at 30 seconds|
|Database|The one part that Vercel cannot multiply. It grows with the work, up to a size set in Neon|[The size set there](./environments.md#current-vercelneon-branch-contract), kept small so that a runaway costs little|
|Sign-in|The app checks a fresh session itself. Clerk handles new accounts and expired sessions|Clerk allows [five sign-ups in ten seconds](https://clerk.com/docs/guides/how-clerk-works/system-limits) from one address. The app limits returning visitors from one network (DEBT-503)|
|Email|The app saves each email before it sends it. One that Resend refuses for going over a limit is sent on a later day|Resend's: [10 requests a second](https://resend.com/docs/api-reference/rate-limit), and the plan's emails a day|
|Stripe|Called for checkout, billing and webhooks, never for practice|[100 requests a second](https://docs.stripe.com/rate-limits)|
|Daily jobs|Each handles what it can in one run|DEBT-501 watches the daily Stripe check|

## When Things Happen at Once

|At the same time|What the app does|Decided in|Proven by|
|---|---|---|---|
|A double click, or a retry after a lost reply|Does the work once and gives both the same answer|[ADR-015](../adr/adr-015-idempotency-strategy.md)|`start-session-idempotency`|
|One tutor question answered in two tabs|Keeps the first answer and tells the second tab|[Practice engine](./practice-engine.md)|`attempt-repository-reads-writes`|
|One exam question open in two tabs|A tab saves a choice only if the learner made it there, so leaving without one keeps the saved choice. Keeps the choice made after more time on the question, and tells a tab whose choice was not kept. The first tab to submit ends the exam for both|[Rule R40](../product/business-rules.md)|`exam-draft-overlap-contract`|
|A Stripe webhook, the return from Checkout and the daily check, for one customer|Takes them in turn, in one fixed order, and refuses to write from a stale read|[ADR-017](../adr/adr-017-webhook-processing-lifecycle.md)|`stripe-subscription-writer-lock-order-deletion`, `stripe-subscription-writer-lock-order-reconcile`, `bug-regression-subscription-observation-version-fence`|
|A content release while people practice|Each session keeps the wording it started with. Answers are never held up, but starting a session may wait briefly for a release|[ADR-021](../adr/adr-021-question-revisions-and-content-releases.md)|`question-revision-session-reads`, `content-release-reader-locks`|
|Many requests from one person or address|Counts them in one step, and refuses those past the limit|[ADR-016](../adr/adr-016-rate-limiting.md)|`rate-limiter`|
|A new user's first requests|Creates one account. An earlier deadlock is fixed and being watched|BUG-391|`user-repository-concurrency`|

The tests are in `tests/integration/`, each ending in `.integration.test.ts`.

## What Is Missing

|Gap|Effect|Next step|
|---|---|---|
|Nobody has seen how Vercel adds servers under a real crowd|The first minutes of a crowd may be slower than the load test shows|Read Vercel's timings when the first groups arrive ([Before a Crowd](#before-a-crowd))|
|Practice pages open empty, then ask for their data in three or four requests, one after another|The first question shows later than it could|An idea in [the ideas list](../product/ideas.md): load the first view on the server, as the dashboard does|
|Browser speed is not measured|Slow phones and networks go unseen|DEBT-479|
|Published questions are read again for every request|More database work than a cache would need|DEBT-349|

**Costs we accept for now:**

- **A full server makes people wait.** The page itself stops waiting after 10 seconds, or 15 for a save, and offers to try again. An exam choice stays on screen until it is saved ([rule R41](../product/business-rules.md)).
- **Most queries take two trips to the database.** The driver sends a query's text, waits, then sends its values. DEBT-554 compares another driver, for when this one must change anyway.
- **Reading a session takes five statements,** so that it sees one consistent moment.

## What We Do Not Need Yet

A load balancer, containers, read replicas, a message queue, Redis, a second service or splitting the database. Vercel already balances and adds servers. Each of these would be one more thing for one person to run. ADR-028 says what evidence would change this.

## Before a Crowd

A crowd is 500 people at once, or 30 on one network, such as a classroom. A course, a group sale, a conference or a large mailing can bring one. Allow two weeks.

1. Ask the owner for the script, repeat the [local load test](#how-it-was-measured) on the current code, and fix what gives way first. Never load-test Vercel, the live site, Clerk or Stripe.
2. Raise the largest [compute size](./environments.md#current-vercelneon-branch-contract) of Neon's `main` branch. Saving it briefly interrupts connections, so do it before the day. Lower it afterwards.
3. Finish the budget review on the [owner checklist](../business/README.md#before-the-first-live-sale) (DEBT-512).
4. Check that the email plan's daily limit covers one confirmation for each buyer.
5. Ask people who will share one network to create their accounts beforehand.
6. While the group is on the site, watch the timings below and server Sentry. Afterwards, write here what was learned.

## Is It Fast Enough Now?

ADR-028's target is 95% of saved answers within 500 ms on a warm server. Vercel's timings do not name the action, so read them for all requests from a session page. If 99% of those finish within 500 ms, then at least 95% of saves do too, even if every slow one is a save, as long as saves are at least one request in five. For a tutor question they are one in five ([the table above](#what-one-learner-asks-for)). Nobody has counted the share on the live site:

```bash
vercel metrics --since 30d --data '{"metrics":{"requests":{"metric":"vercel.function_invocation.count","aggregation":"count"},"p99":{"metric":"vercel.function_invocation.function_duration_ms","aggregation":"p99"}},"outputs":["requests","p99"],"groupBy":["route"],"filter":"environment:\"production\" AND requestMethod:\"POST\" AND functionStartType:\"hot\""}'
```

Read `/app/practice/[sessionId]`. A few requests say little, so wait for about 1,000. With `preview` in place of `production`, it was 259 ms over the 30 days to 2026-12-29.

## How It Was Measured

All on 2026-12-29.

- **Requests** were counted in a real browser, against a local production build.
- **Statements** were counted by running the shipped actions against Postgres, as the budget test does.
- **Timings** are Vercel's own, for about 1,000 warm requests from session pages on the preview deployments over 30 days. The needless reads that BUG-398 removed are still in them.
- **The load test** ran the production build on one Mac, as a single server, against a throwaway Postgres behind PgBouncer. Synthetic learners each sent the five requests above, with a pause before each answer. The build held a key made for the test in `CLERK_JWT_KEY`, so it checked every sign-in as usual and never called Clerk.
- **What the load test cannot say** is how many people the live site can serve. Vercel's servers are slower than that Mac, and there can be many of them. The test also left out the time limits and the distance to the database. The owner keeps its script and numbers, because this repository is public (ADR-028).
