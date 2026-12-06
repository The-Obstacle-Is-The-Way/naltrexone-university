# DEBT-543: GitHub Now Starts the Watches Only One to Three Times a Day

**Status:** Open — the owner chose option 1 on 2026-12-06; this record closes into a Waiting row
**Priority:** P3
**Date:** 2026-12-06

---

## Summary

GitHub has started two of this repository's scheduled watches less often since October. This week a gap between two runs of the release watch passed 24 hours, which fires DEBT-523's Waiting trigger. That trigger reopens the choice DEBT-523 declined: starting the watches from outside GitHub (its option 7).

- **The release watch** opens an issue when `main`'s head has no passing CI run on `main`, or no successful GitHub deployment to `Production`. It backs up the promotion guide's check, which the promoting session makes in its first minute.
- **The upstream advisory watch** opens an issue for each new upstream advisory unless GitHub's review rules it out. Dependabot takes a median of 1.8 days for direct dependencies and 5 days for indirect ones (`docs/policies/supply-chain.md`). So this watch is how the policy's same-day rule for urgent advisories learns of one, and the gap between its runs sets how late that is.

## Evidence

Read on 2026-12-06 with `gh run list --workflow <file> --event schedule`. Every run read succeeded.

- **Fewer runs.** In the weeks starting on Sundays from 2026-10-18, the release watch ran 39, 33, 26, 25, 23, 19 and 14 times. The advisory watch ran 30, 25, 22, 22, 19, 18 and 12 times. In the last week each ran one to three times a day.
- **The schedules ask for more.** The release watch is due hourly (`23 * * * *`), and the advisory watch every three hours (`23 */3 * * *`). The hourly schedule, with three times the slots, got only a few more runs a week than the three-hourly one, 14 against 12 in the last week, so adding slots buys few runs.
- **The longest gaps, 2026-11-29 to 12-05.** The release watch's was 26.7 hours, from 12-02 13:56Z to 12-03 16:39Z. The advisory watch's was 25.9 hours, from 12-03 02:31Z to 12-04 04:27Z. In the release watch's first week, to 2026-10-23, the longest was 7.2 hours (DEBT-523).
- **No alert yet, and none due.** Once a day the renewal job raises `scheduled_checks_stopped` if a watch has had no successful scheduled run for 24 hours (`src/adapters/jobs/scheduled-checks.ts`). Its Sentry monitor shows it ran at about 09:54Z each day. On 12-03 it ran about 20 hours into the release watch's gap and 7.4 hours into the advisory watch's. Sentry's server project has no `scheduled_checks_stopped` issue in 30 days.

## Impact

- **Later detection.** An advisory published just after a run can wait a day to be seen, which can break the same-day rule. A push to `main` that GitHub drops waits as long for the release watch, though the promoting session's own check comes first.
- **A false alarm, sooner or later.** With gaps longer than the check's 24 hours, a daily check can fall more than 24 hours after a watch's last run. It then raises `scheduled_checks_stopped` for a schedule that is late, not stopped. A gap of 26.7 hours gives a day's check about a one-in-nine chance of landing that late (an inference, if the check's time is unrelated to the gap's).
- **The runbook would misread it.** `docs/architecture/observability.md`'s row for `scheduled_checks_stopped` reads a day without a scheduled run as a stopped schedule. It has no case for a late one.
- **Stale cadence claims.** The promotion guide calls the release watch hourly and expects its issue "within hours of a missed release". The supply-chain policy's cadence reasoning assumes several runs a day.
- **The October decision rested on two facts.** The token's cost still holds. The other no longer does: the longest gap then was under a third of the check's 24 hours.

## Options

1. **Accept the slower watches until the Pro move.** Keep both schedules and the 24-hour check. Add a late case to the runbook: a scheduled run created after the alert means the schedule was late, and a by-hand dispatch can wait. Correct the cadence claims. Revisit option 4 at the Pro move (DEBT-512). Until then an advisory can take about a day to be seen.
2. **Widen the check's window as well,** to 36 hours. That ends most false alarms, but a stopped schedule then takes up to 60 hours to report, against 48 today. It changes a decided threshold.
3. **Check releases inside the renewal job.** The job could compare `main`'s head, and its CI runs, with the commit production was built from. It would use the read-only GitHub token it already holds, and run once a day whatever GitHub's scheduler does. That production's build exposes its commit SHA is an inference not yet checked. This option does nothing for the advisory watch.
4. **Start the watches from outside GitHub, hourly.** This is DEBT-523's option 7. It needs a token that can start this repository's workflows, held outside GitHub. Today the app's Vercel environment holds only a read-only Actions token. Vercel's Hobby plan runs a cron job at most once a day (`docs/policies/supply-chain.md`), so before the Pro move, an hourly start needs another scheduler, and that vendor would then hold the token. A daily start from the renewal job would cut the worst gap only from 26.7 hours to about 25, since Hobby's cron fires within an hour of its time. Dispatched runs also do not count for the check.

Not considered further: starting the watches on other GitHub events, such as a merged pull request or CI's completion. A dropped push raises no event, quiet days raise none, and such runs do not count for the check.

## Resolution (decided)

Option 1, chosen by the owner on 2026-12-06 from this record's options. Until the first live sale no customer pays for the app, so a day's delay in seeing an advisory costs little. The fix that would remove it needs a workflow-starting token on another vendor's service now, or a Vercel cron after the Pro move. The Pro move is the point where the token buys an hourly start and customers make it worth having. The runbook's late case stops a false alarm from sending anyone to repair a schedule that only ran late.

The pull request that filed this record made the changes:
- **The runbook** (`docs/architecture/observability.md`, `scheduled_checks_stopped`): a watch with no scheduled run for a day is late or stopped; a scheduled run created after the alert, or created in the day before it and still running when it fired, means it was late; if that run succeeds, nothing needs repair. Its by-hand dispatch at the first alert stays, since a dispatch does not count for the check and cannot hide a stop.
- **The cadence claims:** the promotion guide now expects the release watch's issue within about a day of a missed release, and the supply-chain policy records the advisory watch's runs and the owner's acceptance. DEBT-512's Pro re-check list gains the Waiting row below.
- **Option 4's revisit** waits in a Waiting row, for the Pro move, as option 1 says. So does one code comment: `src/adapters/jobs/scheduled-checks.ts` says a working schedule does not trip the 24-hour check, which no longer holds. Correcting it needs a code change and its own E2E run, so it goes with that decision.

## Verification

- [x] The owner's decision is recorded here, with its date.
- [x] The runbook's late case and the cadence corrections are in the pull request that filed this record.

## Related

- DEBT-523 (closed): the watches, the 24-hour check (its option 6), and option 7's first decline.
- DEBT-509 (closed): the advisory watch.
- DEBT-512: the Pro move, which allows an hourly Vercel cron.
