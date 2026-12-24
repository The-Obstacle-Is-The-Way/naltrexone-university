# DEBT-512: Recheck Hobby Workarounds After the Move to Vercel Pro

**Status:** Open — recheck Hobby workarounds on Pro and explain CPU use
**Priority:** P3
**Date:** 2026-10-08

---

## Summary

Production ran on Vercel's Hobby plan, which [Vercel's terms](https://vercel.com/legal/terms) limit to personal or non-commercial use, although the live pricing page and checkout already counted as commercial under its [fair-use definition](https://vercel.com/docs/limits/fair-use-guidelines#commercial-usage). The owner had accepted that until the first live sale. Vercel paused the team for passing Hobby's CPU allowance first, and the owner moved it to Pro on 2026-12-22, before any live sale. The terms no longer bar the app.

Recheck the workarounds for Hobby’s limits in the code and guides. The [five decisions](../business/README.md#five-decisions-after-the-vercel-upgrade) were made on 2026-12-23. The owner will [review the project pause before the first live sale](../business/README.md#before-the-first-live-sale). Web Analytics passed its production check the same day.

## Evidence

- **The plan.** Vercel's API reported the team's billing plan as `hobby`, active, on 2026-10-08 and again on 2026-11-15, and as `pro`, active, on 2026-12-22. The Pro period starts 2026-12-22T01:53:20Z.
- **The pause.** Vercel paused the team at 2026-12-17T19:17:44Z, naming function CPU time as the exceeded limit. The home page answered 402 when a session loaded it on 2026-12-21. The upgrade lifted the pause within minutes. DEBT-548 covers why no alarm named it.
- **Pro's limits,** from Vercel's docs on 2026-12-22: [runtime logs](https://vercel.com/docs/logs/runtime) kept for a day, or 30 days with Observability Plus, which the team has (a read on 2026-12-23 returned entries 42 hours old); [cron](https://vercel.com/docs/cron-jobs/usage-and-pricing) precise to the minute, and as often as every minute; [40 custom firewall rules](https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing), any of them a rate limit. On 2026-12-22 the two crons started 34 and 20 seconds into their minute, and a log read at 10:13Z still held the 08:00Z run.
- **Past the credit,** Pro bills usage on demand. The [project budget](../architecture/environments.md#vercel-skew-protection-analytics-and-budgets) pauses production at its limit. The team budget only sends warnings.
- **The terms.** Vercel's [Terms of Service](https://vercel.com/legal/terms), section 4: "You shall only use the Services under a Hobby plan for your personal or non-commercial use." Its [fair-use guidelines](https://vercel.com/docs/limits/fair-use-guidelines#commercial-usage) count requesting or processing payment, and advertising the sale of a product or service, as commercial.
- **Earlier ruling.** DEBT-464 recorded the same terms on 2026-08-10, and the owner's 2026-08-11 ruling accepted the Hobby risk until the first real users.
- **Cron timing.** [Vercel's cron docs](https://vercel.com/docs/cron-jobs/usage-and-pricing) let a Hobby job start anywhere within its scheduled UTC hour, and a Pro job within its minute. They now call Cron Jobs a legacy feature, to be moved to [Schedules](https://vercel.com/docs/schedules).

## Impact

- **Terms.** Ended by the move.
- **Operations.** Hobby timing windows are conservative on Pro. Some comments and guides still assume Hobby. The security program was updated on 2026-12-23 for Observability Plus (owner decision 4).
- **Cost.** The CPU use that paused Hobby is billed on Pro, and nothing yet explains that use.

## Resolution (decided)

**Decided by the owner (2026-10-09):** keep the Hobby plan until the first live sale, then move production to Pro. The pause brought the move forward to 2026-12-22.

Check each workaround against the Pro limits. Correct the relevant guide, constant or comment and explain any conservative window we retain.
- Check the requeue guide's one-hour log read (step 4 of `docs/guides/operations/requeue-renewal-notice.md`), and two windows sized for Hobby: the renewal job's 90-minute Sentry monitor margin (`SEND_RENEWAL_NOTICES_MONITOR`, `src/adapters/jobs/send-due-renewal-notices.ts:64-73`) and the watcher's 25-hour staleness window (`CHECK_IN_STALE_MS`, `scripts/watchers/operational-alert-watcher.ts:36-37`).
- Recheck DEBT-511’s conservative cron timing and ADR-027’s 09:00–10:00 UTC start window and the one-hour log note in `docs/architecture/observability.md`.
- Recheck the alert table’s 09:00 UTC schedule against the requeue command’s hour-wide window (`scripts/operations/requeue-renewal-notice.ts`), the cron receipt in `docs/architecture/environments.md` and log retention in the DEBT-501 Waiting row.
- Review the other hour-wide windows and log limits in the observability guide and the requeue guide’s timing and manual run instructions.
- Revisit the Hobby timing rationale in `src/adapters/jobs/stripe-reconcile-watch.ts`.
- Check the firewall’s custom-rule table in `docs/architecture/security.md` against Pro’s limits. The [SPEC-017 drill](../business/README.md#dated-and-recurring-checks) uses seven days of traffic under Observability Plus. See the checklist for the fallback.
- Account for the 3.99 CPU hours used out of 4 on Hobby from 2026-11-18 to 2026-12-17. Find whether production or the previews spent it, and whether any of it is waste.

**Adopted 2026-10-17 (DEBT-524 step 8):** at that Pro recheck, remove a workaround only after equivalent failure-detection evidence or the owner's explicit acceptance of the remaining risk. Longer log retention alone does not detect a stopped schedule, a missing deployment, an expired read token or a Sentry failure. Preserve AUDIT-015's independent alert/schedule detection and each record's positive verification; a quiet log window is not proof of delivery.

## Verification

- [x] Owner: the team's plan reads Pro. Read `pro`, active, on 2026-12-22.
- [x] The owner’s delegate recorded all five decisions on 2026-12-23.
- [x] Both budgets read back as active on 2026-12-23. The $20 team budget warns and the $200 project budget pauses.
- [x] After promotion #1900, on 2026-12-23: a visit to a counted page on production sent one view, without the page's query string, and the script set no cookie. Sign-in loaded no script, and in a local build of the same app code only the four counted pages include the component, so the question bank sends none. The Privacy Policy is live with its new date, and its dated record holds the receipt.
- [ ] Each workaround above is rechecked against Pro's limits and corrected, and the CPU use is explained. Any retired control has equivalent detection evidence or the owner's explicit risk acceptance, and positive-verification obligations stay covered.

## Related

- AUDIT-015: the audit that found it.
- DEBT-534 moved to the [pre-sale checklist](../business/README.md#before-the-first-live-sale).
- DEBT-548 tracks verification of the uptime check and its watcher.

Corrected 2026-11-15: BUG-319 closed on 2026-10-23, so its Skew Protection decision is now a Waiting row. DEBT-464's Web Analytics row joins the Pro re-check. The re-check list names the monitor and watcher constants, ADR-027's cron note and the security program's audit-log exception. Since 2026-11-02 one custom firewall rule is in use, the handshake rate limit, which takes Hobby's one rate-limit slot. Web Analytics is available on Hobby; it is off by ruling, not by plan. The plan was re-read as `hobby` on 2026-11-15. The empty Resolved and receipt header lines are removed.

Corrected 2026-12-06: DEBT-543's Waiting row joins the Pro re-check, the rows the move fires now join this record as Active work, and the supply-chain policy's cron note moved to `:176-177`.

Corrected 2026-12-22: the move happened before the first live sale, after Vercel paused the team, so the record is retitled, drops to P3 and is now active work. The DEBT-464 and DEBT-543 Waiting rows and BUG-319's plan trigger moved here.

Updated 2026-12-23. The checklist keeps the seven-day traffic drill and all five decisions. With Observability Plus, runtime logs last up to 30 days. The same release as the analytics change corrected `docs/policies/supply-chain.md` and `src/adapters/jobs/scheduled-checks.ts` (DEBT-543). A delayed scheduled run can trip the alert and a dispatch does not count.
