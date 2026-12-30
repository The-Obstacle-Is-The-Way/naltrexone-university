# ADR-028: Capacity and Performance

**Status:** Proposed
**Date:** 2026-12-29
**Decision Makers:** The owner
**Depends On:** ADR-001 (Clean Architecture Layers), ADR-010 (Caching Strategy), ADR-015 (Idempotency Strategy), ADR-016 (Rate Limiting)

---

## Context

- **Doing things at the same time was designed in early.** ADR-015 to ADR-018 and ADR-021 keep the data right when requests repeat, race or fail.
- **How many people the app can serve was not.** No decision covered it, and nobody had measured it. DEBT-525 rightly parked optimizing until production has representative traffic. That also left the app's limits unknown.
- **Measuring only part of the app gave the wrong answer.** On 2026-12-29 a load test of our own code, without Next.js and Clerk, pointed at the database driver. Vercel's timings, and then a load test of the whole production build, showed that the server's processor fills first. A new driver would probably have helped little.

## Decision

1. **Postgres holds the state.** A server keeps nothing that another server needs, so Vercel can add servers and spread requests among them. We run no load balancer.
2. **The actions behind every practice question have a budget of database statements.** A test against real Postgres enforces it, and the number may not grow with the length of the session.
3. **A screen asks once for what one step changes, and reads only what it shows.** Every request costs processor time, and Next.js sends a page's server actions one at a time.
4. **A load test runs the whole production build on our own machine,** against a throwaway database and with the test's own sign-in key. It shows what gives way first and how long a learner waits then. We never load-test Vercel, the live site, Clerk or Stripe: Vercel [allows it](https://vercel.com/docs/production-checklist#load-testing) only on its Enterprise plan. How Vercel adds servers is read from its own timings when real groups arrive.
5. **"Fast enough" is a number.** On a warm server, 95% of saved answers finish within 500 ms.
6. **Optimizing needs evidence.** Waste may be removed at any time, when the replacement is small and fits its screen. Anything more waits for a measurement of the whole app that names the bottleneck it removes: a cache between requests, a read replica, a queue, Redis, a second service or a new driver.
7. **Public pages say how the app scales, not how much traffic would overload it.** This repository is public. A finding that would help someone overload the site follows the records index's [private-review rule](../records/README.md#how-records-work).

## Consequences

### Positive

- A change that takes a practice action over its budget of database statements fails a test, instead of surfacing in a crowd.
- The app stays one deployable service with one database, which one person can run.
- Work goes to what the evidence names, not to what looks slow in the code.

### Negative

- When a feature needs more statements than a budget allows, someone must raise that budget on purpose.
- How large a crowd the live site can take stays an estimate until real groups arrive, because our machine is not Vercel's.
- An engineer must ask the owner for exact limits, because the public pages leave them out.

### Mitigations

- The budget test says what to check before raising a number.
- The owner checklist asks for two weeks' notice of a crowd, so that a load test of the current code comes first.

## Compliance

- Decision 2: `tests/integration/practice-statement-budget.integration.test.ts`.
- Decision 4: the owner checklist's item on expected crowds, and the load test that waits for one in the [records index](../records/README.md#waiting) (DEBT-525).
- Decision 5: [the capacity page's command](../architecture/capacity.md#is-it-fast-enough-now).
- Decisions 1, 3, 6 and 7: code review.

## Alternatives Rejected

- **Wait for real traffic before measuring anything.** The first crowd would then be the test.
- **Load-test a deployed copy.** It would include Vercel's own scaling, but Vercel's rules forbid it on our plan.
- **Build for a very large crowd now,** with replicas, a cache and a queue. Each adds something to run and new ways to fail, and nothing measured says which of them would help.

## References

- [Capacity](../architecture/capacity.md)
- [Next.js server actions](https://nextjs.org/docs/app/guides/server-actions)
- [Vercel Fluid Compute](https://vercel.com/docs/fluid-compute)
- [Vercel's rule on load tests](https://vercel.com/docs/production-checklist#load-testing)
