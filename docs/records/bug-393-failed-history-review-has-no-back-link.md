# BUG-393: A History Review That Fails to Load Has No Back Link

**Status:** Verifying — promotion, once a failed History review shows its Back link on the dev preview; due 2026-12-29
**Priority:** P3
**Date:** 2026-12-17

---

## Summary

A review opened from History shows its error with no "Back to History" link when the question or the saved answer fails to load. Reviews opened from the dashboard, bookmarks, a session or its summary keep their Back link in the same state. The pattern registry gives this page one exit: "Route back to History".

## Evidence

`QuestionView` (`app/(app)/app/questions/[slug]/question-page-client.tsx`) has two places for the link:

- **At the top,** beside the heading. `shouldShowTopBackLink` leaves it out whenever the origin is History, because the bottom bar carries it.
- **In the bottom bar,** which `shouldRenderBottomActionBar` hides while the saved answer is loading or after it failed to load.

So a History review has no Back link whenever the bar is hidden. Three failures leave it hidden:

|What failed|Why the bar stays hidden|
|---|---|
|The first question load|`isLoadingPreviousAttempt` starts true in a review and can clear only after a question has loaded (`hooks/use-question-page-previous-attempt.ts`). A failed **Try again** changes nothing.|
|The saved answer, after its question loaded|The page shows "Could not load your previous answer." and hides the bar by design (`isReviewHydrationError`).|
|The question, on **Retry load** after the second failure|`reviewHydrationState` keeps `hydration_error` until a question loads.|

A failure that comes later keeps the bar and its link. After **Practice Again** or **Answer as new** both flags are clear, so a failed submit, or a failed reload after it, still shows "Back to History" once. So does a failed load outside review.

The first failure was reproduced on 2026-12-17 by rendering `QuestionPageClient` with a question load answering `NOT_FOUND`. The other origins kept their link.

## Impact

- A timeout, a malformed ID, or a question the learner can no longer see causes the first failure.
- The app's own History link still works. It opens History without the tab and filters the Back link restores.

## Options

1. **Show the top link for History when an error has hidden the bottom bar.** While a load is still running the page stays as it is, so the link does not appear at the top and then move on every review.
2. **Clear the loading flag when the question fails to load.** The bar returns with a disabled Submit button, and the second and third failures are not covered.
3. **Leave it.** Rejected: a failed page should not be the one without its exit.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-17 after a second agent's challenge. The link stays in exactly one place. The rule for the top link is also written in `docs/architecture/question-rendering.md` and `docs/design-system/layout.md`, and both change with it.

## Verification

- [x] Red first: a History review whose first question load fails shows one "Back to History" link, at the top, with the filters of its `historyHref`.
- [x] Red first: the same when only the saved answer fails to load, and when **Retry load** then fails to load the question.
- [x] A History review that is loading shows no link at the top, and one that has loaded shows the link once, in the bottom bar.
- [x] A failed submit in a History review, and a failed History load outside review, each still show the link once, in the bottom bar.
- [x] After **Practice Again** and a failed submit, a **Try again** that fails to reload the question leaves the link once, in the bottom bar, with the original filters.
- [x] In a local production build on 2026-12-22, at desktop and phone widths: a failed History review showed the link once, at the top, a loaded one showed it once, in the bottom bar, and the link opened History with its tab and filters.
- [ ] The same failure on the dev preview, before promotion.

## Related

DEBT-265, whose change hid the bar when the saved answer fails to load. BUG-388, which fixed this page's loading status. BUG-394, the same page.

Corrected 2026-12-22: added the third failure and `layout.md`'s copy of the rule, and separated the failures that hide the link from those that keep it.
