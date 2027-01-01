# DEBT-556: Monitor Database Availability

**Status:** Blocked — await the owner’s decision on recurring database checks, follow-up due 2027-01-04
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

The [uptime monitor](../architecture/observability.md#operational-alerts) can pass during a database outage. On 2026-12-23 the owner chose to move it from the home page to the database check after Neon Launch (DEBT-548). The owner recorded Launch on 2026-12-30 (DEBT-534).

Corrected 2026-12-30: the pending question is confirmation of the cost and timing of the agreed move.

## Evidence

- `scripts/watchers/operational-alert-watcher.ts` expects Sentry to request the home page. On 2026-12-30 Sentry showed that address and an enabled monitor and email workflow. Vercel can serve it from cache.
- `app/api/health/handler.ts` runs a database query. A successful check covers that path at one instant. It says nothing about signing in, paying or saving an answer.
- Repeating that check at the monitor's current interval could keep compute running between visits. The owner needs to approve the recurring cost.

## Impact

An outage affecting learners could go unnoticed until someone reports it or a scheduled job fails.

## Options

1. Keep the home page check and use a manual database check during releases and incidents.
2. Move the monitor to the database check. This adds a recurring cost and changes what the alert means.

## Resolution (decided)

The owner chose option 2 in DEBT-548. Keep the current monitor until the owner [confirms timing and cost](../business/README.md#decisions-that-can-lead-to-engineering-work) or revises the decision. A passing production check is also required before the move.

## Verification

- [x] On 2026-12-31 after promotion #1930, the production `GET /api/health` returned HTTP 200 with `ok` and `db` both true. This verifies one request. The recurring monitor still checks the home page.
- [ ] Record the owner's decision. If deferred, record the trigger and return the work to Waiting. If declined, record that decision.
- [ ] If approved, first verify health again. Coordinate the Sentry change with a failing test and a change to `EXPECTED_UPTIME_MONITOR`. Retain `WATCHED.siteUrl` for diagnosis. Update the uptime instructions and verify the scheduled watcher against the new settings.

## Related

DEBT-548 established the home page check. DEBT-445 covers separate preview databases when a change needs one.
