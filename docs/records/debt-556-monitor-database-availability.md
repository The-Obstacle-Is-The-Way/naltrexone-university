# DEBT-556: Monitor Database Availability

**Status:** Blocked — await the owner’s decision on recurring database checks, follow-up due 2027-01-04
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

The [uptime monitor](../architecture/observability.md#operational-alerts) can pass during a database outage. DEBT-548 called for this follow-up when the owner recorded Neon Launch. That happened on 2026-12-30 (DEBT-534).

## Evidence

- `scripts/watchers/operational-alert-watcher.ts` expects Sentry to request the home page. Vercel can serve it from cache.
- `app/api/health/handler.ts` runs a database query. A successful check covers that path at one instant. It says nothing about signing in, paying or saving an answer.
- Repeating that check at the monitor's current interval could keep compute running between visits. The owner needs to approve the recurring cost.

## Impact

An outage affecting learners could go unnoticed until someone reports it or a scheduled job fails.

## Options

1. Keep the home page check and use a manual database check during releases and incidents.
2. Move the monitor to the database check. This adds a recurring cost and changes what the alert means.

## Resolution (decided)

Keep the current monitor until the owner [records a decision](../business/README.md#decisions-that-can-lead-to-engineering-work). The Launch upgrade did not authorize a monitor change.

## Verification

- [ ] Record the date and result of an authorized production `GET /api/health`. Require HTTP 200 with both `ok` and `db` true. Leave a failed or unavailable check open.
- [ ] Record the owner's decision. If deferred, record the trigger and return the work to Waiting. If declined, record that decision.
- [ ] If approved, first verify health again. Coordinate the Sentry change with a failing test and a change to `EXPECTED_UPTIME_MONITOR`. Retain `WATCHED.siteUrl` for diagnosis. Update the uptime instructions and verify the scheduled watcher against the new settings.

## Related

DEBT-548 established the home page check. DEBT-445 covers separate preview databases when a change needs one.
