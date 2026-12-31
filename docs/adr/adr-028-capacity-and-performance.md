# ADR-028: Capacity and Performance

**Status:** Accepted (amended 2026-12-30)
**Date:** 2026-12-30
**Decision Makers:** The owner, after the capacity audit
**Depends On:** ADR-001 (Clean Architecture Layers), ADR-010 (Caching Strategy), ADR-015 (Idempotency Strategy), ADR-016 (Rate Limiting)

## Context

Repeated work in practice was measurable without a production crowd. The browser requested extra refreshes, and list views loaded full questions. [Next.js dispatches client actions sequentially](https://nextjs.org/docs/app/guides/server-actions#sequential-dispatch-on-the-client), so even fast requests can hold up the next click. A local run also saw high processor use. It cannot tell us which resource will limit the live service first.

## Decision

1. Keep one application and one primary Postgres database. Any instance must be able to serve the next request. Store durable answers, replay state and pending deliveries in Postgres.
2. Ask for the data a screen uses. Combine related reads when they share access rules and can use one consistent result. Keep authorization and the session's bound revisions intact.
3. Set per-action statement budgets for common practice paths. Compare short and long sessions with the same content changes. Keep query counts flat for those actions. Exam finalization writes individual attempts and is a separate measurement.
4. Aim for **95% of successful answer saves to finish within 500 ms** of warm server execution. Check failures, cold starts and browser wait separately. A route percentile alone cannot certify the target.
5. Test load only on an isolated local production build with synthetic data, local authentication and no external services. [Vercel restricts load testing](https://vercel.com/docs/production-checklist#load-testing). Never run these tests on deployed sites or against providers.
6. Remove proven waste in small steps. Add infrastructure or change drivers only after a representative comparison identifies a bottleneck and shows the alternative improves the whole request without losing correctness.
7. Keep traffic, budgets, operational thresholds and load-test details private. Follow the [records policy](../records/README.md#how-records-work) for findings requiring private review.

## Alternatives and consequences

[Vercel Fluid Compute](https://vercel.com/docs/fluid-compute) can serve concurrent requests and add instances. They still share database and provider limits. A cache needs invalidation on content and access changes. A replica can lag an answer. A new queue adds delivery and replay obligations. A driver switch changes timeout and transaction behavior (DEBT-554). None has demonstrated a sufficient benefit here. Keeping the current design leaves some repeated reads and a submission cost that grows with exam length.

Waiting for production traffic alone would miss the opportunity to catch regressions before a group arrives. Local tests give fast feedback, while live limits and end-to-end latency remain open measurements.

## Compliance

- `tests/integration/practice-statement-budget.integration.test.ts` exercises the actions against Postgres. Review additional statements and their purpose before raising a budget. Test session length and content history separately.
- The [capacity guide](../architecture/capacity.md#is-it-fast-enough-now) distinguishes route timings from save timings. The [owner checklist](../business/README.md#decisions-that-can-lead-to-engineering-work) triggers a [group review](../architecture/capacity.md#before-a-crowd) (DEBT-525).
- Code review checks state ownership, redundant work, disclosure and the evidence for new dependencies.

## Amendment — 2026-12-30

In decision 7, “budgets” means spending limits. Keep those amounts, live traffic, operating thresholds and load-test details private. The public regression tests enforce the statement budgets in decision 3. They count SQL statements for fixed test data so that reviewers can see when an action starts doing more work. They say nothing about how many learners the site can serve.
