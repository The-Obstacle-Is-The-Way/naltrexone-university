# DEBT-512: The Move to Vercel Pro Leaves Hobby Workarounds and Decisions Open

**Status:** Open — the owner's five decisions are made and live; re-check each Hobby workaround
**Priority:** P3
**Date:** 2026-10-08

---

## Summary

Production ran on Vercel's Hobby plan, which [Vercel's terms](https://vercel.com/legal/terms) limit to personal or non-commercial use, although the live pricing page and checkout already counted as commercial under its [fair-use definition](https://vercel.com/docs/limits/fair-use-guidelines#commercial-usage). The owner had accepted that until the first live sale. Vercel paused the team for passing Hobby's CPU allowance first, and the owner moved it to Pro on 2026-12-22, before any live sale. The terms no longer bar the app.

The owner's decisions are made. What remains is the re-check: the workarounds for Hobby's limits (one-hour runtime logs, a daily cron that can start anywhere in its hour, three custom firewall rules) are still in the code and the guides.

## Evidence

- **The plan.** Vercel's API reported the team's billing plan as `hobby`, active, on 2026-10-08 and again on 2026-11-15, and as `pro`, active, on 2026-12-22. The Pro period starts 2026-12-22T01:53:20Z.
- **The pause.** Vercel paused the team at 2026-12-17T19:17:44Z, naming function CPU time as the exceeded limit. The home page answered 402 when a session loaded it on 2026-12-21. The upgrade lifted the pause within minutes. DEBT-548 covers why no alarm named it.
- **Pro's limits,** from Vercel's docs on 2026-12-22: [runtime logs](https://vercel.com/docs/logs/runtime) kept for a day, or 30 days with Observability Plus, which the team has (a read on 2026-12-23 returned entries 42 hours old); [cron](https://vercel.com/docs/cron-jobs/usage-and-pricing) precise to the minute, and as often as every minute; [40 custom firewall rules](https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing), any of them a rate limit. On 2026-12-22 the two crons started 34 and 20 seconds into their minute, and a log read at 10:13Z still held the 08:00Z run.
- **Past the credit,** Pro bills usage on demand and pauses production only if a [spend budget](https://vercel.com/docs/spend-management) is set to. The first two days of the cycle used $0.78, most of it builds.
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
- DEBT-511's cron timing, ADR-027's statements that the renewal cron's start window is 09:00–10:00 UTC (`:50`, `:92`) and the observability guide's one-hour log note (`docs/architecture/observability.md:57-58`);
- the start window of 09:00 to 10:00 UTC in the alert table (`docs/architecture/observability.md:387`) and in the requeue command's output (`scripts/operations/requeue-renewal-notice.ts:154`), the Hobby note on the cron receipt (`docs/architecture/environments.md:269`), and the DEBT-501 Waiting row's one-hour log note;
- the same hour-wide windows and one-hour log limits in the observability guide (`:362`, `:403`, `:406`) and in the requeue guide's steps on timing and the manual run (`:41`, `:72`);
- the comment on the reconcile watch (`src/adapters/jobs/stripe-reconcile-watch.ts`), which gives Hobby's cron timing as its reason;
- the firewall's custom-rule table in `docs/architecture/security.md`, for Pro's rule limits (the SPEC-017 Waiting row's traffic read now covers seven days, checked 2026-12-23);
- what used the CPU time: 3.99 of Hobby's 4 hours from 2026-11-18 to 2026-12-17. Find whether production or the previews spent it, and whether any of it is waste.

The owner had five decisions here. All five were made on 2026-12-23, at the owner's delegation:
1. **Skew Protection (BUG-319): kept on, at 12 hours.** Vercel's plan change had left it on, and production proved it: a request pinned to the previous release, 2.6 hours old, was answered by it, and one pinned to a 27-hour-old release was answered by the current one. It costs nothing and ends the stale-page failures BUG-319 was about, within its window. It also keeps replaced releases running, so the migration guide now makes a contracting migration wait until they stop, and the promotion guide says how to cut off a release with a security bug.
2. **Web Analytics (DEBT-464): on, for four public pages.** The owner chose it on 2026-08-10 and parked it on 2026-08-11 until Pro. It answers a question nothing else does before launch: whether visitors reach the pricing page, and from where. The home, pricing, Terms and Privacy pages are counted, without cookies or their query strings, and nothing is counted while a person signs in, pays or studies. The Privacy Policy, a footer notice and the security program change in the same release. It departs from DEBT-464's plan in three ways. The component sits in the public pages' layout rather than the root one, so the script never loads in the question bank and always comes with its notice. It uses the package's React component rather than its Next.js one, which put the names of query-string keys into the page's route and sent them past the filter. The referrer header becomes `strict-origin` rather than `origin`, which also sends nothing to an insecure site.
3. **An hourly start of the release and advisory watches (DEBT-543, DEBT-523's option 7): declined.** It needs a token that can start this repository's workflows, held in production, where today there is only a read-only one. The gain is hours. GitHub's gaps have shrunk again, to 11.2 hours at most from 2026-12-16 to 12-23, against 26.7 in the first week of December, the renewal job alerts when a watch is a day late, and the promoting session checks each release itself. `scheduled-checks.ts` no longer says that a working schedule cannot trip that alert.
4. **The security program's adoption exception (2),** access and audit logs on Hobby, which the owner-adopted program reopens when the plan changes: Observability Plus stays on, and the program now says that runtime logs are kept for up to 30 days (its § 7 update and § 9 row of that date). The add-on had cost $0.02 in the billing cycle so far. The exception stays open for Vercel's audit logs, which need Enterprise, and for Neon Free.
5. **A spend budget: two of them.** The team already had one of $20 beyond the plan's credit, with email warnings and no pause; it stays as the early warning. The site's project now has one of $200 a cycle, which pauses production. A warning alone does not stop a bill, and nobody may read one overnight. A pause is an outage, so the limit sits at about 16 times current usage, where only a runaway reaches it. Review it before the first live sale, when an outage starts to cost more than the bill.

`docs/architecture/environments.md` holds the settings, how to check them and how to undo a pause.

**Adopted 2026-10-17 (DEBT-524 step 8):** at that Pro recheck, remove a workaround only after equivalent failure-detection evidence or the owner's explicit acceptance of the remaining risk. Longer log retention alone does not detect a stopped schedule, a missing deployment, an expired read token or a Sentry failure. Preserve AUDIT-015's independent alert/schedule detection and each record's positive verification; a quiet log window is not proof of delivery.

## Verification

- [x] Owner: the team's plan reads Pro. Read `pro`, active, on 2026-12-22.
- [x] Owner: the five decisions above are recorded.
- [x] Both budgets read back as active on 2026-12-23: $20 for the team without a pause, $200 for the project with one.
- [x] After promotion #1900, on 2026-12-23: a visit to a counted page on production sent one view, without the page's query string, and the script set no cookie. Sign-in loaded no script, and in a local build of the same app code only the four counted pages include the component, so the question bank sends none. The Privacy Policy is live with its new date, and its dated record holds the receipt.
- [ ] Engineering: each workaround above is re-checked against Pro's limits and corrected, and the CPU use is explained. Any retired control has equivalent detection evidence or the owner's explicit risk acceptance, and positive-verification obligations stay covered.

## Related

- AUDIT-015: the audit that found it.
- DEBT-534: Neon Launch, still due before the first live sale.
- DEBT-548: nothing checks that the live site answers.

Corrected 2026-11-15: BUG-319 closed on 2026-10-23, so its Skew Protection decision is now a Waiting row. DEBT-464's Web Analytics row joins the Pro re-check. The re-check list names the monitor and watcher constants, ADR-027's cron note and the security program's audit-log exception. Since 2026-11-02 one custom firewall rule is in use, the handshake rate limit, which takes Hobby's one rate-limit slot. Web Analytics is available on Hobby; it is off by ruling, not by plan. The plan was re-read as `hobby` on 2026-11-15. The empty Resolved and receipt header lines are removed.

Corrected 2026-12-06: DEBT-543's Waiting row joins the Pro re-check, the rows the move fires now join this record as Active work, and the supply-chain policy's cron note moved to `:176-177`.

Corrected 2026-12-22: the move happened before the first live sale, after Vercel paused the team, so the record is retitled, drops to P3 and is now active work. The DEBT-464 and DEBT-543 Waiting rows and BUG-319's plan trigger moved here.

Corrected 2026-12-23: the SPEC-017 Waiting row's traffic read changed from one day to seven, and runtime logs are kept for up to 30 days, not one. Both need Observability Plus, which the team has. Owner decision 4 is made, so four are open. The re-check list's line numbers are refreshed.

Corrected 2026-12-23: the four decisions still open are made, and each now states its outcome instead of its question. The re-check list drops the supply-chain policy's cron notes, corrected in the same change, and follows the lines that change moved.
