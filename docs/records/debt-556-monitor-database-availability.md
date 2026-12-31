# DEBT-556: Monitor Database Availability

**Status:** Open — return the deferred check to Waiting
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

The [uptime monitor](../architecture/observability.md#operational-alerts) can pass during a database outage. On 2026-12-23 the owner chose to move it from the home page to the database check after Neon Launch (DEBT-548). The owner recorded Launch on 2026-12-30 (DEBT-534).

Corrected 2026-12-31: the owner deferred the move until just before the first live sale.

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

The owner chose option 2 in DEBT-548. On 2026-12-31 the owner deferred the move until [just before the first live sale](../business/README.md#before-the-first-live-sale), because the check would add a recurring cost while nobody pays. Keep the home page check until then.

## Verification

- [x] On 2026-12-31 after promotion #1930, the production `GET /api/health` returned HTTP 200 with `ok` and `db` both true. This verifies one request. The recurring monitor still checks the home page.
- [x] Decided 2026-12-31: deferred. The owner checklist holds the trigger.
- [ ] At the trigger, follow the [uptime steps](../architecture/observability.md#operational-alerts).

## Related

DEBT-548 established the home page check. DEBT-445 covers separate preview databases when a change needs one.
