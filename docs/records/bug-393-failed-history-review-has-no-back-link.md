# BUG-393: A History Review That Fails to Load Has No Back Link

**Status:** Open
**Priority:** P3
**Date:** 2026-12-17

---

## Summary

When a review from History fails on the initial question load or cannot load the saved answer, the page shows its error and no "Back to History". Reviews opened from the dashboard, bookmarks, a session or its summary keep their Back link in the same state. The pattern registry's exit for this page is "Route back to History".

## Evidence

All in `app/(app)/app/questions/[slug]/`. The page has two places for the link, and an initial failure loses both:

- **The top link** is never shown for History (`shouldShowTopBackLink` in `question-page-client.tsx`), because the bottom bar carries it there.
- **The bottom bar** is hidden while `isLoadingPreviousAttempt` is true. In a review that flag starts true (`hooks/use-question-page-previous-attempt.ts`). When the initial question load fails, the hook's effect returns early, so the flag stays true until a load succeeds.

**Reproduced on 2026-12-17** with a temporary browser test, not in the tree, that rendered `QuestionPageClient` with a question load answering `NOT_FOUND`:

|Opened from|Review|Back link|
|---|---|---|
|History|yes|none|
|History|no|Back to History|
|Dashboard, bookmarks or summary|yes or no|the origin's Back link|

**The same gap when only the saved answer fails to load.** The page then shows "Could not load your previous answer" and hides the bottom bar by design (`isReviewHydrationError`), so a History review has no Back link there either.

Corrected 2026-12-17: a failed reload can keep the link. In a component check with a saved answer, **Practice Again**, a failed submit and a failed **Try again** reload left the loading flag false and one bottom link with the original History filters.

## Impact

- A timeout, a malformed ID or a question the learner can no longer see can cause the initial load to fail.
- The app's own History link still works, but opens History without the tab and filters the Back link would have restored.

## Options

1. **Show the top Back link for History when an error has hidden the bottom bar.** A failed submit, or a failed load outside review, keeps the bar and its link. Loading is left as it is, so the link does not appear at the top and then move on every review.
2. **Clear the loading flag when the question fails to load.** The bottom bar returns with its disabled Submit button, and the second state is not covered.
3. **Leave it.** Rejected: a failed page should not be the one without its exit.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-17 after a second agent's challenge. The fix also updates the top-link rule in `docs/architecture/question-rendering.md`.

## Verification

- [ ] Red first: a History review whose initial question load fails shows one "Back to History" link, with the filters of its `historyHref`.
- [ ] The same when only the saved answer fails to load.
- [ ] A History review that loads still shows the link once, in the bottom bar.
- [ ] A failed submit in a History review, and a failed History load outside review, each still show the link once.
- [ ] After **Practice Again** and a failed submit, make **Try again** fail to reload the question. The bottom bar still has the only Back link, with the original filters.

## Related

DEBT-265, whose change added the second state's rule. BUG-388, which fixed this page's loading status.
