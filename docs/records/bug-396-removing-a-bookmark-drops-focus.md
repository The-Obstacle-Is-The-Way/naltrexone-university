# BUG-396: Removing a Bookmark Drops Keyboard Focus, and Only the First Removal Is Announced

**Status:** Open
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
- **Why focus drops, read from the code.** The confirm button closes the dialog and submits a form whose action redirects back to the page (`app/(app)/app/bookmarks/remove-bookmark.ts`). A closing dialog returns focus to the button that opened it. That button is in the row that then goes (`page.tsx`, `RemoveBookmarkControl`), and nothing moves focus on.
- **Why the later messages are missing, read from the code.** Every removal redirects with the same `toast=bookmark_removed`. `BookmarksToast` (`bookmarks-toast.tsx`) stays mounted, its effect depends on that value, and a ref skips a value it has handled. So a second removal looks like no change, and the address is not cleaned either.
- **Not covered by a test.** The E2E test removes one bookmark and reads neither the message nor focus.
- **Not established.**
  - Where the next Tab goes after a removal. Chromium normally continues from the place of a removed element, so it may not be the top of the page.
  - Safari and Firefox.
  - A failed removal. The page then renders a different root element (`page.tsx`, the `errorMessage` branch), so its rows probably remount and lose focus too. A second failure in a row redirects to the same `?error=remove_failed`, so its alert probably does not change and is not announced.

## Impact

The removal itself always works. A screen-reader user can lose their place each time and hears nothing after the first removal. A reload with the query still in the address probably shows the message again for a removal already announced or missed.

## Options

1. **Give each removal its own signal, announce it, and move focus to the page heading.** The redirect carries a value unique to each removal, such as the form's idempotency key. A question's ID is not enough: it repeats when a question is bookmarked and removed again, and Next.js can keep the hidden page and its refs (`cacheComponents`). The component that announces the removal handles each value once, cleans the address and focuses the heading, as the session summary does for its own (`session-summary-view.tsx`). The heading is there when the list becomes empty.
2. **The same signal, but focus the next row's Remove button.** Probably fewer keys for several removals. It needs a rule for the last row and the empty list, and it puts focus on another destructive control.
3. **Move focus without changing the signal.** Rejected: the effect that would do it does not run for the second removal.
4. **Leave it.** Rejected: the fix is small.

## Resolution

Recommended: the per-removal signal, which options 1 and 2 share. Measure where the next Tab goes first, then choose the heading or the next row.

## Verification

- [ ] Red first, in E2E, because a browser spec does not run Next's router: by keyboard, remove bookmarks in a row until the list is empty. Each removal is announced, puts focus on the chosen target and leaves no query in the address. Count the messages, or wait for the last one to go, so an earlier message cannot satisfy the check.
- [ ] Going to a question and back announces nothing and leaves focus alone.
- [ ] A removal that fails twice in a row is announced each time and keeps focus on the page's content, or this record says why not.
- [ ] On the dev preview, by keyboard, the same.
