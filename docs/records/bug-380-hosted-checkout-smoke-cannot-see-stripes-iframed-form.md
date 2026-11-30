# BUG-380: The Hosted Checkout Smoke Cannot See Stripe's Iframed Form

**Status:** Verifying — closes as Resolved: the first scheduled hosted run on `main` after the fix's promotion passed on 2026-11-30
**Priority:** P3
**Date:** 2026-11-15

---

## Summary

The scheduled `Stripe hosted Checkout compatibility` workflow has failed every run since 2026-11-12 23:39Z. Stripe's hosted Checkout page now renders its form (contact, payment method, card fields and the terms box) inside an `iframe`. The helpers in `tests/e2e/helpers/stripe-hosted-checkout.ts` look for those controls on the top-level page with `page.getByRole` and `page.getByLabel`, which do not search inside frames, so they find nothing. No repository change caused it: Stripe changed its markup, as it did on 2026-09-29 and 2026-10-12 (BUG-340).

## Evidence

- **Runs.** `gh run list --workflow stripe-hosted-checkout-smoke.yml`: success on 11-10, 11-11 and 11-12 17:39Z (`911adb61`), then failure on 11-12 23:39Z (`9a92612a`, manual), 11-13, 11-14 and 11-15 (scheduled). Between the two heads, the only code change is the `@sentry/nextjs` 11.11.0 update (4826c0a7), which does not touch Stripe's page.
- **Failures** (run 43735624645). Four of the five journeys fail:
  - trial start, trial add-card and portal trial cancellation fail in `acceptHostedCheckoutTerms` at `tests/e2e/helpers/stripe-hosted-checkout.ts:127`: `getByRole('checkbox', { name: /I agree to .*Terms of Service and Privacy Policy/i })`, element not found after 30 seconds;
  - paid annual checkout fails earlier, in `fillHostedCheckoutTestCard` at `:74`: within 30 seconds the poll sees no Card radio, no "Pay with card" button and no card-number field;
  - the paid portal cancellation passes; it never opens hosted Checkout.
- **Page snapshots** (the run's `stripe-hosted-checkout-test-results` artifact, `error-context.md` per test, and the same in the first red run 43330728923). Outside the frame, the page shows only the banner, the plan summary and the footer. The form sits under an `iframe` with no accessible name. Inside it are the Email field, the payment method (now `button "Card"`, not the `radio "Card"` the helper expects), the terms box and the Subscribe button. The snapshot was taken before Card expanded, so it does not show where the card fields sit; they may be in a nested frame.

## Impact

- The lane is blind. It exists to catch Stripe-owned Checkout changes that break the journeys the required E2E cannot reach: the trial's terms consent and setup-mode card save (DEBT-414 F03b) and portal cancellation (DEBT-414 F04). While it is red, a real regression in those journeys would go unseen.
- Nothing suggests buyers are affected: Stripe's page renders its own form; live checkouts were not checked.
- The failures ran three days without a record. The workflow opens no issue when a scheduled run fails. GitHub emails a scheduled run's failure to whoever last changed its cron line, which `git blame` shows is the owner's account in both Stripe workflows; whether that arrives depends on their email settings.

## Options

1. **Find the form's controls in whichever frame holds them.** Playwright 1.65.0's `page.frameLocator()` with no selector "starts the search in any frame on the page - the main frame or any of the iframes" (`playwright-core/types/types.d.ts:3004-3007`). Its source walks the whole frame subtree, nested frames included (`_anyFrameCandidates` in `lib/coreBundle.js`), and a match in two frames throws "frameLocator() matched elements in multiple frames." So it covers Stripe's iframe, a nested card frame and the old frameless page alike, with no dependence on frame order. Inside it, choose card by the `Card` button as well as the old radio and "Pay with card" layouts.
2. **Retire the hosted lane.** This removes the maintenance, but also the only check of the consent and cancellation journeys on Stripe's own pages. Rejected.
3. **Report a failed scheduled run as an issue assigned to the owner,** through the assigned-issue path the watchers use since BUG-377. No workflow reports its own failed run today. It would have surfaced this on 11-13. It adds one job and a small script.

## Resolution (decided)

Options 1 and 3, in one code pull request (option 3 chosen by the owner on 2026-11-15).

- **Option 1.** Every locator in `tests/e2e/helpers/stripe-hosted-checkout.ts` starts from `page.frameLocator()`, with no selector. It replaces both an `iframe` `.first()` and a page fallback, and fails loudly if a control ever matches in more than one frame. Red first against the saved snapshot shape, then the helper change.
- **Option 3.** A small new script under `scripts/watchers/`, run with `GH_TOKEN`, calls `syncAlertIssue` with `createGithubAlertIssues(repositoryOwner())` (`scripts/watchers/github-alert-issues.ts`, `scripts/lib/github-issues.mts`), one title per workflow. Both scheduled Stripe workflows, hosted Checkout and provider contracts, gain a separate job that `needs:` the test job, holds `issues: write`, and runs on every scheduled run that was not canceled (`if: ${{ !cancelled() && github.event_name == 'schedule' }}`; a bare `failure()` gate could not close the issue). When the test job failed, it opens or updates the issue with the run's link; when it passed, `syncAlertIssue(…, null)` closes the issue. The job acts only when no newer scheduled run of the workflow has completed without being canceled, since each workflow's concurrency group already runs them in order but a re-run of an older scheduled run is still a `schedule` event. So a stale pass cannot close a newer failure's issue, and a canceled newer run cannot silence an older run's failure. If the job itself fails, re-running it reports the failure until a newer scheduled run completes; after that, a lasting failure is reported by the newer run, and a one-off failure whose report also failed is lost, an accepted limit. The test job's token stays at `contents: read`, the only permission either workflow grants today. Red first in `tests/ci-workflow.test.ts` and in the script's own test, with `MemoryIssues`.

Then dispatch a hosted run on the fix branch.

**As built.**
- **Every control.** Every Stripe Checkout control the helpers touch is found through `checkoutForm`, `page.frameLocator()` with no selector, in `tests/e2e/helpers/stripe-hosted-checkout.ts`. The paid journey's Subscribe press moves into the helpers as `subscribeOnHostedCheckout`.
- **Three more changes.** The first local run on the fix found three more 2026-11 changes:
  - Stripe ticks its terms and save-information boxes a moment after the click, so `check()`, which reads the state at once, reported no change; the helpers click, then wait for the state;
  - the CVC field is named "Security code";
  - setting the expiry's whole value at once leaves it empty, so the expiry and CVC are typed as digits.
- **The fixture spec.** `tests/e2e/hosted-checkout-frames.spec.ts` runs the helpers in the required lane against routed pages, with no network: the 2026-11 form in an iframe with the card in a nested frame and boxes that tick late, the email shown as text or as an empty field, the frameless page before 2026-11-12, and a control in two frames, which must fail.
- **The report job.** `scripts/watchers/scheduled-run-report.ts` runs in a `report` job in both scheduled Stripe workflows, holding `issues: write` and `actions: read`. It compares run ids, since a re-run keeps its run's id. Unlike the Resolution, any newer scheduled run that was not canceled supersedes a run, finished or not, since that run reports for itself; waiting for it to finish let a passing re-run of an older run close a newer failure's issue while the newer run was itself re-run (CodeRabbit's third review). A test job that ran out of time reads `cancelled`, and counts as a failure, since the report job does not run when the workflow itself is canceled. Each failing run links itself, so every red day emails the owner again until a scheduled run passes. Its tests are `scripts/watchers/scheduled-run-report.test.ts` and `tests/scheduled-run-report-workflows.test.ts`.

## Verification

- [x] The helpers find every control they touch inside Checkout's iframe, and on a page without one: the card choice (`Card` button, radio or "Pay with card"); the card number, expiry, CVC, name and postal code fields, even in a nested frame; the save-information and terms boxes; the Email field; `getByText(email)`; and the Subscribe (or start-trial) and Save buttons. Proven by `hosted-checkout-frames.spec.ts` (seven cases), and by a local `pnpm test:e2e:stripe-hosted` run against Stripe TEST on 2026-11-29 that passed all five journeys (06:49:27Z–06:51:45Z).
- [x] A dispatched `Stripe hosted Checkout compatibility` run on the fix branch passes all five journeys: run 46239446657, 2026-11-29 07:45:34Z–07:49:35Z, with its report job skipped, as a dispatched run's is.
- [x] The report's decisions, red first in the tests above, against `MemoryIssues`: a failed scheduled run opens or updates the owner's issue, and the next green one closes it, while a passing re-run of an older run leaves it open, even while the newer run is itself re-run, a failing re-run whose only newer run was canceled still opens it, and a re-run of the newest run's job still acts. No hosted run has executed the report job yet.
- [x] The first scheduled run on `main` after the fix's promotion passes, and its report job succeeds and prints `Scheduled run report: none` or `closed`, not `superseded`, which shows its token can list the workflow's runs and search the repository's issues. A superseded report searches no issues, so that run does not count; the next one that is not superseded does. Passed 2026-11-30 by scheduled run 46529954387, on `main` at 39a578ab, which carries the fix (#1764, promoted in #1766). GitHub created it at 22:43:52Z for the 09:23Z schedule. All five journeys passed, from 22:46:19Z to 22:48:08Z, and the report job succeeded and printed `Scheduled run report: none`. A pull request's E2E held the shared Clerk user until 22:46:26Z, an overlap of 18 seconds, during global setup, which passed.

Opening, assigning and closing an issue from this job first run on a hosted run when the lane next fails and then recovers, an accepted limit: the job cannot be run hosted except on a schedule. The same path, `syncAlertIssue` with `createGithubAlertIssues(repositoryOwner())` under a job's `issues: write` token, opened #1761 from the upstream-fix watch on 2026-11-28, and `github-actions[bot]` assigned it to the owner at 23:45:57Z.

## Related

- BUG-340: Stripe renamed Checkout's save-information box on 2026-10-12.
- DEBT-414: F03b and F04 are the journeys this lane observes.
- BUG-377: assigned issues for scheduled jobs.
- BUG-343: its TEST-mode re-run completed hosted Checkout pages through these helpers on 2026-11-29, so it waited for this fix.
- BUG-373: the add-card button twice failed locally (2026-11-01 and 11-02) to open its dialog, its traces lost. If the fixed lane fails at "Add a card to keep access", keep the trace and file a bug.

Corrected 2026-11-26: the 2026-11-22 date lapsed while BUG-343's and BUG-321's fixes went first. This fix is the next code pull request, now due 2026-12-02.
