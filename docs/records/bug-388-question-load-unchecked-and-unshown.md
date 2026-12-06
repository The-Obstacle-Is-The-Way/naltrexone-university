# BUG-388: A Question's Load Went Unchecked in E2E and Unshown in Review Mode

**Status:** Verifying — closes as Resolved: promoted to production on 2026-12-06
**Priority:** P3
**Date:** 2026-12-06

---

## Summary

Two faults hid a question page's load.

- **E2E checked nothing.** `waitForQuestionLoadingToFinish`, the helper meant to wait until a question has loaded, looked for text the page never shows, so it passed at once.
- **Review mode showed nothing.** While a review page's question loaded, the page showed its header and no loading status, so neither a user nor the helper could see the load.

They came to light when a question page stalled during a local E2E run on 2026-12-06. The helper passed in 3 ms while the page still showed "Loading question…", and the test failed 30 seconds later on a missing answer choice, not on the load. Why the page stalled is unknown. The evidence below points to the page's tasks stopping rather than to the app's load logic, but does not prove it.

## Evidence

- **The helper.** `waitForQuestionLoadingToFinish` (`tests/e2e/helpers/question.ts`) waited for the exact text "Loading question" to be hidden. Only `loading.tsx`, the route's fallback, renders that text, as screen-reader text. The question page's status reads "Loading question…", which an exact match never finds. `submitQuestionForOutcome` and `session-review-navigation.spec.ts` call the helper. The specs' own inline waits use `/Loading question/i`, which matches the page's text. A failed load would also have passed the helper, since the error card replaces the status.
- **The review-mode gap.** The status rendered only when `loadState.status === 'loading' && !isLoadingPreviousAttempt`. In review mode `isLoadingPreviousAttempt` starts true, and "Loading review…" renders only once the question is ready. Rendered with a loading state in review mode, the view's text is the header alone ("Question", its subtitle, Back to Dashboard), with no status element. The gate came from BUG-159's 2026-02-26 fix for a review-mode flicker of the Submit controls. That record asked for a loading state until the review was ready; it did not need the question's status hidden. Even with the right text, the helper would have passed at once on the review pages `session-review-navigation.spec.ts` opens.
- **The stall.** In `pnpm test:e2e` on a branch that changes no application code, one test failed and 91 passed: `review-mode-audit.spec.ts`, "history questions: correct and incorrect open review mode", on its first load of the second question. Its Playwright trace shows:
  - the test's 10 earlier server actions each answered within 87 ms;
  - the page's `getQuestionBySlug` action, identified through the build's server-reference manifest, was sent and never answered. The trace cannot say whether it reached the server;
  - Clerk's browser script and UI bundle finished downloading just before the action. On every earlier load Clerk then called its API within about half a second. On this one it never did, and the page made no request of any kind after that moment;
  - when the test failed, 30 seconds after the action was sent, Playwright's live page snapshot still showed "Loading question…" with Submit disabled.

  The rerun passed 92 of 92, and so did the next two heads' runs.
- **The app's timeout works when the server hangs.** On 2026-12-06 a probe spec, signed in with the stored session, routed that question's `getQuestionBySlug` request and never answered it. At 13, 25 and 45 seconds after the held request, the page showed "Request timed out. Please try again." with a Try again button. It answered `page.evaluate` at every sample, and Clerk had loaded by 5 seconds. `question-page-logic.ts` races the load against a 10-second timeout, and in production the page's `maxDuration = 30` also ends a hung action.
- **The stall's cause is unknown.** In the failing run that timeout never surfaced, although the page answered Playwright's snapshot 30 seconds in. The timeout skips its error only when the load is stale or unmounted, and nothing in the trace shows a second load. But Clerk's own start-up, which our load logic does not touch, also stopped at the same moment. That fits the page's tasks stopping in the test browser rather than a fault in our logic. The machine's load at the time was not recorded.

## Impact

- **E2E:** tests that used the helper went on before the question had loaded, so a slow or failed load surfaced later as a missing element, which misled diagnosis.
- **Users:** on a review page, the area below the header stayed empty while the question loaded, with no status for a screen reader to announce. A normal load takes well under a second, and a hung server ends in the timeout's error, so this is minor.

## Options

1. **Show the status in both modes, and wait for the load as the page shows it.** Drop the review-mode gate on "Loading question…". Keep the text in one constant that the page and the helper share. Have the helper wait for the page's "Question" heading, then for the status to go, then check that no error card shows. Proved red first.
2. **One status for the whole review load:** show "Loading review…" from the start in review mode, and have the helper wait for either text. The helper's job is the question's load, and two texts for one wait is a branch the tests do not need.
3. **Leave both.** Rejected: the helper checks nothing, and the review page hides its load.

## Resolution (decided)

Option 1.

- The page shows "Loading question…" whenever the question loads, in either mode. Review mode then shows "Loading review…" while it loads the previous attempt. The Submit controls stay hidden until the review is ready, as BUG-159 requires.
- `app/(app)/app/questions/[slug]/question-loading-status.ts` exports `QUESTION_LOADING_STATUS`. It imports nothing, so Playwright can load it. The page renders the constant, and the helper waits for it to go.
- The helper has three steps:
  1. It waits for the page's level-1 "Question" heading. The route's fallback shows neither the heading nor the status, so a page still on its fallback cannot pass.
  2. It waits for the visible status to go.
  3. It checks that no visible error card shows. A failed load therefore fails the wait itself, with "the question failed to load".

  Only visible matches count, because Next keeps recently visited pages in the DOM, hidden.
- Tests pin each side. The helper's tests expect the literal "Loading question…", the heading wait before it and the error-card check after it. The page's tests expect that literal in a polite `output` while loading, in both modes. If someone changes the text, the helper follows and the tests fail. If the page stops rendering it, the page's tests fail.

The stall stays recorded here and is not investigated further. The app recovers from a hung server, and the trace holds no more evidence. Another stall would be a new record with its own trace and the machine's load at the time.

## Verification

- [x] Red first, four tests:
  - the helper's status test failed against the old helper, which looked for "Loading question", and again until the status counted only visible matches;
  - the helper's heading test failed against the helper without the heading wait;
  - the helper's error-card test failed against the helper without the check, and again until the check counted only visible cards;
  - the page's review-mode test failed against the gated status.
- [x] Changing the constant fails both the helper's test and the page's test.
- [x] The full gate, `pnpm test:e2e` included, passes with the fixed helper and page.
- [x] Promoted to production on 2026-12-06. Practice Core Flows passed first against the `dev` preview built from `cd40809d3`, which showed review mode's "Loading question…" and then "Loading review…"; the written result is on #1815. #1817 merged the promotion into `main` at 20:55:52Z as `80c6fbaa3`. `main`'s `test` passed at 21:11:09Z, production took that deployment at 21:11:11Z, and the site's health check answered 200.

## Related

- BUG-159 (closed): the review-mode flicker fix that added the gate.
- The E2E guide (`docs/guides/testing/e2e-tests.md`): product projects run with zero retries, so a failure is investigated rather than rerun away.
