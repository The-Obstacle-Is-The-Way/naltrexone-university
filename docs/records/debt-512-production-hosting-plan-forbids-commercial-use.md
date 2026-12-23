# DEBT-512: The Move to Vercel Pro Leaves Hobby Workarounds and Decisions Open

**Status:** Open — production moved to Vercel Pro on 2026-12-22; re-check each Hobby workaround, then the owner's four open decisions
**Priority:** P3
**Date:** 2026-10-08

---

## Summary

Production ran on Vercel's Hobby plan, which [Vercel's terms](https://vercel.com/legal/terms) limit to personal or non-commercial use, although the live pricing page and checkout already counted as commercial under its [fair-use definition](https://vercel.com/docs/limits/fair-use-guidelines#commercial-usage). The owner had accepted that until the first live sale. Vercel paused the team for passing Hobby's CPU allowance first, and the owner moved it to Pro on 2026-12-22, before any live sale. The terms no longer bar the app.

What remains is the re-check. The workarounds for Hobby's limits (one-hour runtime logs, a daily cron that can start anywhere in its hour, three custom firewall rules, no Skew Protection) are still in the code and the guides, and the owner has four decisions left to make.

## Evidence

- **The plan.** Vercel's API reported the team's billing plan as `hobby`, active, on 2026-10-08 and again on 2026-11-15, and as `pro`, active, on 2026-12-22. The Pro period starts 2026-12-22T01:53:20Z.
- **The pause.** Vercel paused the team at 2026-12-17T19:17:44Z, naming function CPU time as the exceeded limit. The home page answered 402 when a session loaded it on 2026-12-21. The upgrade lifted the pause within minutes. DEBT-548 covers why no alarm named it.
- **Pro's limits,** from Vercel's docs on 2026-12-22: [runtime logs](https://vercel.com/docs/logs/runtime) kept for a day, or 30 days with Observability Plus, which the team has (a read on 2026-12-23 returned entries 42 hours old); [cron](https://vercel.com/docs/cron-jobs/usage-and-pricing) precise to the minute, and as often as every minute; [40 custom firewall rules](https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing), any of them a rate limit. On 2026-12-22 the two crons started 34 and 20 seconds into their minute, and a log read at 10:13Z still held the 08:00Z run.
- **Past the credit,** Pro bills usage on demand and pauses production only if a [spend budget](https://vercel.com/docs/spend-management) is set to.
- **The terms.** Vercel's [Terms of Service](https://vercel.com/legal/terms), section 4: "You shall only use the Services under a Hobby plan for your personal or non-commercial use." Its [fair-use guidelines](https://vercel.com/docs/limits/fair-use-guidelines#commercial-usage) count requesting or processing payment, and advertising the sale of a product or service, as commercial.
- **Earlier ruling.** DEBT-464 recorded the same terms on 2026-08-10, and the owner's 2026-08-11 ruling accepted the Hobby risk until the first real users.
- **Cron timing.** [Vercel's cron docs](https://vercel.com/docs/cron-jobs/usage-and-pricing) let a Hobby job start anywhere within its scheduled UTC hour, and a Pro job within its minute. They now call Cron Jobs a legacy feature, to be moved to [Schedules](https://vercel.com/docs/schedules).

## Impact

- **Terms.** Ended by the move.
- **Operations.** Text and constants that describe Hobby are now wrong. The windows sized for it are safe, since each allows for a looser schedule than Pro's. The security program still gave Hobby's one hour, and was updated on 2026-12-23 (decision 4).
- **Cost.** The CPU use that paused Hobby is billed on Pro, and nothing yet explains that use.

## Resolution (decided)

**Decided by the owner (2026-10-09):** keep the Hobby plan until the first live sale, then move production to Pro. The pause brought the move forward to 2026-12-22.

Engineering now re-checks each Hobby workaround and corrects its record or code comment:
- the requeue guide's one-hour log read (step 4 of `docs/guides/operations/requeue-renewal-notice.md`), and two windows sized for Hobby: the renewal job's 90-minute Sentry monitor margin (`SEND_RENEWAL_NOTICES_MONITOR`, `src/adapters/jobs/send-due-renewal-notices.ts:64-73`) and the watcher's 25-hour staleness window (`CHECK_IN_STALE_MS`, `scripts/watchers/operational-alert-watcher.ts:36-37`);
- DEBT-511's cron timing, ADR-027's statements that the renewal cron's start window is 09:00–10:00 UTC (`:50`, `:92`), the supply-chain policy's cron notes (`docs/policies/supply-chain.md:168-171`, `:176-177`) and the observability guide's one-hour log note (`docs/architecture/observability.md:57-58`);
- the start window of 09:00 to 10:00 UTC in the alert table (`docs/architecture/observability.md:385`) and in the requeue command's output (`scripts/operations/requeue-renewal-notice.ts:154`), the Hobby note on the cron receipt (`docs/architecture/environments.md:256`), and the DEBT-501 Waiting row's one-hour log note;
- the same hour-wide windows and one-hour log limits in the observability guide (`:360`, `:401`, `:404`) and in the requeue guide's steps on timing and the manual run (`:41`, `:72`);
- the comment on the reconcile watch (`src/adapters/jobs/stripe-reconcile-watch.ts`), which gives Hobby's cron timing as its reason;
- the firewall's custom-rule table in `docs/architecture/security.md`, for Pro's rule limits (the SPEC-017 Waiting row's traffic read now covers seven days, checked 2026-12-23);
- what used the CPU time: 3.99 of Hobby's 4 hours from 2026-11-18 to 2026-12-17. Find whether production or the previews spent it, and whether any of it is waste.

The owner has five decisions, taken one at a time. The move fires the first four, and the fourth is made:
1. **Skew Protection (BUG-319).** It keeps an old deployment serving its own server actions for a time, so a page loaded before a deploy meets no stale action. Vercel's docs say projects created after 2024-11-19 have it on by default, and this project, created 2026-01-31, carries a 12-hour maximum age (read 2026-12-22). So first confirm in its settings whether the move already turned it on, then the owner keeps it or turns it off.
2. **Web Analytics (DEBT-464).** It is not in the app, and its privacy notice is unpublished. The owner's 2026-08-11 ruling and Hobby's commercial-use term kept it out; only the ruling is left. Re-plan the activation and the notice, or decline it. This record delegates no purchase or activation.
3. **An hourly start of the release and advisory watches from outside GitHub (DEBT-543).** This is DEBT-523's option 7. An advisory can wait a day to be seen; the owner accepted that on 2026-12-06 until this move. A Vercel cron can now run hourly. It needs a workflow-starting token outside GitHub, and dispatched runs do not count for `scheduled_checks_stopped`. Done when it ships or the owner declines it, and `scheduled-checks.ts`'s comment that a working schedule does not trip the check is corrected.
4. **The security program's adoption exception (2),** access and audit logs on Hobby, which the owner-adopted program reopens when the plan changes. **Decided 2026-12-23, at the owner's delegation:** Observability Plus stays on, and the program now says that runtime logs are kept for up to 30 days (its § 7 update and § 9 row of that date). The add-on had cost $0.02 in the billing cycle so far. The exception stays open for Vercel's audit logs, which need Enterprise, and for Neon Free.
5. **A spend budget.** Vercel can notify at 50%, 75% and 100% of an amount the owner picks, and pauses production at the limit only if told to. Its docs say that new Pro customers start with notifications at $200 a cycle, so first read what is set. The owner picks the amount and whether it may pause.

**Adopted 2026-10-17 (DEBT-524 step 8):** at that Pro recheck, remove a workaround only after equivalent failure-detection evidence or the owner's explicit acceptance of the remaining risk. Longer log retention alone does not detect a stopped schedule, a missing deployment, an expired read token or a Sentry failure. Preserve AUDIT-015's independent alert/schedule detection and each record's positive verification; a quiet log window is not proof of delivery.

## Verification

- [x] Owner: the team's plan reads Pro. Read `pro`, active, on 2026-12-22.
- [ ] Owner: the five decisions above are recorded (decision 4 is).
- [ ] Engineering: each workaround above is re-checked against Pro's limits and corrected, and the CPU use is explained. Any retired control has equivalent detection evidence or the owner's explicit risk acceptance, and positive-verification obligations stay covered.

## Related

- AUDIT-015: the audit that found it.
- DEBT-534: Neon Launch, still due before the first live sale.
- DEBT-548: nothing checks that the live site answers.

Corrected 2026-11-15: BUG-319 closed on 2026-10-23, so its Skew Protection decision is now a Waiting row. DEBT-464's Web Analytics row joins the Pro re-check. The re-check list names the monitor and watcher constants, ADR-027's cron note and the security program's audit-log exception. Since 2026-11-02 one custom firewall rule is in use, the handshake rate limit, which takes Hobby's one rate-limit slot. Web Analytics is available on Hobby; it is off by ruling, not by plan. The plan was re-read as `hobby` on 2026-11-15. The empty Resolved and receipt header lines are removed.

Corrected 2026-12-06: DEBT-543's Waiting row joins the Pro re-check, the rows the move fires now join this record as Active work, and the supply-chain policy's cron note moved to `:176-177`.

Corrected 2026-12-22: the move happened before the first live sale, after Vercel paused the team, so the record is retitled, drops to P3 and is now active work. The DEBT-464 and DEBT-543 Waiting rows and BUG-319's plan trigger moved here.

Corrected 2026-12-23: the SPEC-017 Waiting row's traffic read changed from one day to seven, and runtime logs are kept for up to 30 days, not one. Both need Observability Plus, which the team has. Owner decision 4 is made, so four are open. The re-check list's line numbers are refreshed.
