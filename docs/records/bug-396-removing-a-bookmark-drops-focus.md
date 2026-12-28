# BUG-396: Removing a Bookmark Drops Keyboard Focus, and Only the First Removal Is Announced

**Status:** Resolved — fixed in #1910, verified on the dev preview and promoted in #1917
**Priority:** P3
**Date:** 2026-12-22

---

## Summary

On the Bookmarks page, confirming "Remove bookmark" drops keyboard focus to the page body. Focus is then on nothing, so a screen-reader user can lose their place. "Bookmark removed." also appears only for the first removal: after a second or third in a row, nothing says that it worked.

## Evidence

- **Reproduced** on 2026-12-22 at `cb729d6f0`, with a one-off Playwright test in Chromium against a local database. It removed three bookmarks in a row by keyboard, from a list of seven. Each row went.

  | Removal | Message | Focus after | Query left in the address |
  | --- | --- | --- | --- |
  | First | shown | `body` | none |
  | Second | not shown | `body` | `?toast=bookmark_removed` |
  | Third | not shown | `body` | `?toast=bookmark_removed` |

  Focus was also seen on the `body` on the dev preview at `85d273e73`.
- **Next Tab, measured before the fix on 2026-12-26.** In local Chromium, removing three bookmarks down to zero left focus on `body` each time. After the first removal the next Tab left the document (`document.hasFocus()` was false). After the second and last it went to “Skip to content”. A failed removal with an invalid question ID also left focus on `body` and the error in the address.
- **Cause.** The dialog returned focus to the button in the disappearing row. Every success sent the same `toast=bookmark_removed`. The mounted toast skipped a code it had already handled, including the address cleanup. A failed removal changed the page root and repeated the same error code.

## Impact

The removal itself always works. A screen-reader user can lose their place each time and hears nothing after the first removal. A reload with the query still in the address probably shows the message again for a removal already announced or missed.

## Options

1. **Give each removal its own signal, announce it, and move focus to the page heading.** The redirect carries a value unique to each removal, such as the form's idempotency key. A question's ID is not enough: it repeats when a question is bookmarked and removed again, and Next.js can keep the hidden page and its refs (`cacheComponents`). The component that announces the removal handles each value once, cleans the address and focuses the heading, as the session summary does for its own (`session-summary-view.tsx`). The heading is there when the list becomes empty.
2. **The same signal, but focus the next row's Remove button.** Probably fewer keys for several removals. It needs a rule for the last row and the empty list, and it puts focus on another destructive control.
3. **Move focus without changing the signal.** Rejected: the effect that would do it does not run for the second removal.
4. **Leave it.** Rejected: the fix is small.

## Resolution

Option 1. The heading survives the empty state. The redirect uses the form’s idempotency key for a success and a fresh signal for each failure. The heading consumes the query and takes focus without scrolling. A replay can remount the page, so the browser remembers successful signals across mounts for the life of the document and shows one toast per success. Each failure gets its own server-rendered `ErrorCard`. The page dismisses it at the next submission or on departure, even when Next.js caches the page.

Corrected 2026-12-26: measured the next Tab and failed removal, then verified the fix in local Chromium with `tests/e2e/bookmarks.spec.ts`. The tests check live regions and focus. Screen-reader speech, Safari and Firefox remain unverified.

Corrected 2026-12-28: a failure must remain visible beyond the toast lifetime. The first inline version restored an old alert on browser Back. A second failure could also replace the dismissal of the first. The browser now remembers each dismissed signal across remounts. Keyboard tests cover the return link and Back to both recent and older entries.

## Verification

- [x] Red first in E2E. Three keyboard removals down to zero each produced one status message, focused “Bookmarks” and cleared the query. The next Tab reached “Go to Practice” each time. The test waits for each message to disappear. Replaying a completed request produced no second message.
- [x] Going to a question and back announced nothing and did not refocus the heading.
- [x] Two failed removals with the same form key each produced a distinct alert that outlasted the toast, focused the heading and cleared the query. Returning by link or browser Back restored neither the alert nor heading focus.
- [x] On 2026-12-28 on the dev preview after #1910, four keyboard removals reached an empty list, including three in a row. Each produced one status and focused “Bookmarks”. Tab reached “Go to Practice” even on the empty page. Replaying a success produced no new status or focus change. Two failures with the same key each focused the heading and produced a new alert that stayed visible past 3.1 seconds. Each response cleared the query. Returning by link or Back, including Back to an older failure, restored no alert and did not refocus the heading.

All 25 Practice Core Flows checks passed in Chromium on the dev preview. One extra failure after two Back presses took over 12 seconds to show its alert and focus the heading. Repeating the sequence took 279 ms. The cause of the delay is unknown. #1917 has the QA and production checks.
