# BUG-396: Removing a Bookmark Drops Keyboard Focus, and Only the First Removal Is Announced

**Status:** Open
**Priority:** P3
**Date:** 2026-12-22

---

## Summary

On the Bookmarks page, confirming "Remove bookmark" drops keyboard focus to the page body. A keyboard or screen-reader user starts again from the top of the page after each removal. "Bookmark removed." also appears only for the first removal: after a second or third in a row, nothing says that it worked.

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
- **Not established.** Safari and Firefox. A failed removal: the page then renders a different root element (`page.tsx`, the `errorMessage` branch), so its rows probably remount and lose focus too.

## Impact

The removal itself always works. Someone clearing several bookmarks by keyboard tabs through the header again each time, and a screen-reader user hears nothing after the first. A reload with the query still in the address probably shows the message again for a removal already announced or missed.

## Options

1. **Give each removal its own signal, announce it, and move focus to the page heading.** The redirect names the removed question, so each removal is a new value. The component that announces it also cleans the address and focuses the heading, as the session summary does for its own (`session-summary-view.tsx`). The heading is there when the list becomes empty.
2. **The same signal, but focus the next row's Remove button.** Fewer keys for several removals. It needs a rule for the last row and the empty list, and it puts focus on another destructive control.
3. **Move focus without changing the signal.** Rejected: the effect that would do it does not run for the second removal.
4. **Leave it.** Rejected: the fix is small.

## Resolution

Recommended: option 1.

## Verification

- [ ] Red first, in E2E, because a browser spec does not run Next's router: by keyboard, remove bookmarks in a row until the list is empty. Each removal is announced, puts focus on the heading and leaves no query in the address.
- [ ] A removal that fails keeps focus on the page's content, or this record says why not.
- [ ] On the dev preview, by keyboard, the same.
