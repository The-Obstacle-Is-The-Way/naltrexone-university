# BUG-393: A History Review That Fails to Load Has No Back Link

**Status:** Open
**Priority:** P3
**Date:** 2026-12-17

---

## Summary

When a question review opened from History fails to load, the page shows its error and no "Back to History". Reviews opened from the dashboard, bookmarks, a session or its summary keep their Back link in the same state. The pattern registry's exit for this page is "Route back to History".

## Evidence

All in `app/(app)/app/questions/[slug]/`. The page has two places for the link, and a failed History review loses both:

- **The top link** is never shown for History (`shouldShowTopBackLink` in `question-page-client.tsx`), because the bottom bar carries it there.
- **The bottom bar** is hidden while `isLoadingPreviousAttempt` is true. In a review that flag starts true (`hooks/use-question-page-previous-attempt.ts`). When the question itself fails to load, the hook's effect returns early, so the flag stays true until a load succeeds.

**Reproduced on 2026-12-17** with a temporary browser test, not in the tree, that rendered `QuestionPageClient` with a question load answering `NOT_FOUND`:

|Opened from|Review|Back link|
|---|---|---|
|History|yes|none|
|History|no|Back to History|
|Dashboard, bookmarks or summary|yes or no|the origin's Back link|

**The same gap when only the saved answer fails to load.** The page then shows "Could not load your previous answer" and hides the bottom bar by design (`isReviewHydrationError`), so a History review has no Back link there either. This one is read from the code.

## Impact

- Any failed load reaches it: a timeout, an address with a malformed ID, or a question the learner can no longer see.
- The app's own History link still works, but opens History without the tab and filters the Back link would have restored.

## Options

1. **Show the top Back link for History when an error has hidden the bottom bar.** A failed submit, or a failed load outside review, keeps the bar and its link. Loading is left as it is, so the link does not appear at the top and then move on every review.
2. **Clear the loading flag when the question fails to load.** The bottom bar returns with its disabled Submit button, and the second state is not covered.
3. **Leave it.** Rejected: a failed page should not be the one without its exit.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-17 after a second agent's challenge. The fix also updates the top-link rule in `docs/architecture/question-rendering.md`.

## Verification

- [ ] Red first: a History review whose question load fails shows one "Back to History" link, with the filters of its `historyHref`.
- [ ] The same when only the saved answer fails to load.
- [ ] A History review that loads still shows the link once, in the bottom bar.
- [ ] A failed submit in a History review, and a failed History load outside review, each still show the link once.

## Related

DEBT-265, whose change added the second state's rule. BUG-388, which fixed this page's loading status.
