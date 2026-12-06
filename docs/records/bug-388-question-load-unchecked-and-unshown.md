# BUG-388: A Question's Load Went Unchecked in E2E and Unshown in Review Mode

**Status:** Verifying — promotion; due 2026-12-13
**Priority:** P3
**Date:** 2026-12-06

---

## Summary

Two faults hid a question page's load.

- **E2E checked nothing.** `waitForQuestionLoadingToFinish`, the helper meant to wait until a question has loaded, looked for text the page never shows, so it passed at once.
- **Review mode showed nothing.** While a review page's question loaded, the page showed its header and no loading status, so neither a user nor the helper could see the load.

This came to light when a question page stalled during a local E2E run on 2026-12-06. The helper passed in 3 ms while the page still showed "Loading question…", and the test failed 30 seconds later on a missing answer choice rather than on the load.

The stall was in the test browser, not in the app. A probe that held the same server action unanswered showed the page's 10-second timeout working, with an error and a Try again button by 13 seconds.

## Evidence

- **The helper.** `waitForQuestionLoadingToFinish` (`tests/e2e/helpers/question.ts`) waited for the exact text "Loading question" to be hidden. Only `loading.tsx`, the route's fallback, renders that text, and renders it hidden. The question page's status reads "Loading question…", which an exact match never finds. In the failing run the helper passed between 14:10:02.778Z and 14:10:02.781Z while the page was still loading. `submitQuestionForOutcome` and `session-review-navigation.spec.ts` call the helper. The specs' own inline waits use `/Loading question/i`, which matches the page's text.
- **The review-mode gap.** The status rendered only when `loadState.status === 'loading' && !isLoadingPreviousAttempt`. In review mode `isLoadingPreviousAttempt` starts true, and "Loading review…" renders only once the question is ready. Rendered with `loadState: loading`, `mode: review` and `isLoadingPreviousAttempt: true`, the view's text is the header alone ("Question", its subtitle, Back to Dashboard), with no `output` or status element. The gate came from BUG-159's 2026-02-26 fix for a review-mode flicker of the Submit controls. That record asked for a loading state until the review was ready, and it did not need the question-load status hidden. Even with the right text, the helper would have passed at once on the review pages `session-review-navigation.spec.ts` opens.
- **The stall.** `pnpm test:e2e` ran on a branch that changes no application code, head 6195adbc9 of #1807. One test failed and 91 passed: `review-mode-audit.spec.ts`, "history questions: correct and incorrect open review mode", on its first load of the second question. The Playwright trace shows:
  - the test's 10 earlier server actions (6 `getQuestionBySlug`, 4 `submitAnswer`) each answered within 87 ms;
  - `POST /app/questions/placeholder-02-buprenorphine-induction-timing`, which `.next/server/server-reference-manifest.json` identifies as the `getQuestionBySlug` action, started at 14:10:02.731Z and had no response when the context closed at about 14:10:36.6Z. Its timings are unset, so the trace cannot say whether it reached the server;
  - the page's last request was at 14:10:02.773Z and its last video frame at 14:10:02.745Z. On every earlier load, Clerk's browser script called `/v1/environment` and `/v1/client` about 0.4 seconds after loading; on this one it never did;
  - the snapshot taken at close shows "Loading question…", Submit disabled, and the page's navigation.

  The rerun passed 92 of 92, and so did the next two heads' runs.
- **The app's timeout works.** On 2026-12-06 a probe spec, signed in with the stored session, routed that question's `getQuestionBySlug` request and never answered it. Counted from the held request, the page showed "Loading question…" at 0 and 5 seconds. At 13, 25 and 45 seconds it showed "Request timed out. Please try again." with a Try again button. It answered `page.evaluate` at every sample, and Clerk had loaded by 5 seconds. A hung action therefore does not leave a user on the loading state: `question-page-logic.ts` races the load against `QUESTION_LOAD_TIMEOUT_MS` (10 seconds), and in production `page.tsx`'s `maxDuration = 30` also ends a hung action.
- **The stall's cause is unknown.** The page's script went quiet as the action started: no request, no repaint, and Clerk never loaded. That fits a stalled renderer in the test browser, but the machine's load at 14:10Z was not recorded, and the trace cannot show whether the page's timer ran.

## Impact

- **E2E:** tests that used the helper went on before the question had loaded, so a slow or failed load surfaced later as a missing element, which misled diagnosis.
- **Users:** on a review page, the area below the header stayed empty while the question loaded, with no status for a screen reader to announce. A normal load takes well under a second, and a hung one ends in the timeout's error, so this is minor.

## Options

1. **Show the status in both modes, and wait for it as the page renders it.** Drop the review-mode gate on "Loading question…". Keep the text in one constant that the page and the helper share. Have the helper wait for the page's "Question" heading, then for the status to go. Proved red first.
2. **One status for the whole review load:** show "Loading review…" from the start in review mode, and have the helper wait for either text. The helper's job is the question's load, and two texts for one wait is a branch the tests do not need.
3. **Leave both.** Rejected: the helper checks nothing, and the review page hides its load.

## Resolution (decided)

Option 1.

- The page shows "Loading question…" whenever the question loads, in either mode. Review mode then shows "Loading review…" while it loads the previous attempt. The Submit controls stay hidden until the review is ready, as BUG-159 requires.
- `app/(app)/app/questions/[slug]/question-loading-status.ts` exports `QUESTION_LOADING_STATUS`. It imports nothing, so Playwright can load it. The page renders the constant, and the helper waits for it to go.
- The helper first waits for the page's level-1 "Question" heading. The heading and the status render together from the page's first render, and the route's fallback shows neither, so a page still on its fallback cannot pass the wait.
- Tests pin each side. The helper's tests expect the literal "Loading question…", and the heading wait before it. The page's tests expect that literal in a polite `output` while loading, in both modes. If someone changes the text, the helper follows and the tests fail. If the page stops rendering it, the page's tests fail.

The stalled page stays recorded here with its trace and is not investigated further, since the probe shows the app recovering from a hung action. Another stall would be a new record with its own trace and the machine's load at the time.

## Verification

- [x] Red first, three tests:
  - the helper's text test failed against the old helper, which looked for "Loading question";
  - the helper's heading test failed against the helper without the heading wait;
  - the page's review-mode test failed against the gated status.
- [x] Changing the constant fails both the helper's test and the page's test.
- [ ] The full gate, `pnpm test:e2e` included, passes with the fixed helper and page.
- [ ] Promoted to production.

## Related

- BUG-159 (closed): the review-mode flicker fix that added the gate.
- BUG-389: a unit-test flake under load, seen on the same day.
- The E2E guide (`docs/guides/testing/e2e-tests.md`): product projects run with zero retries, so a failure is investigated rather than rerun away.
