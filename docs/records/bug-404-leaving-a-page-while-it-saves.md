# BUG-404: Leaving a Page While It Saves Leaves a Control Stuck or Wrong

**Status:** Resolved — fixed in #1933, verified on the dev preview and promoted in #1935
**Priority:** P2
**Date:** 2026-12-31

---

## Summary

Leaving a page while it was saving something could leave a control wrong when the learner came back. Fixed in #1933.

- **Start session** stayed on "Starting…" until a reload.
- An opened row in **History** stayed on "loading".
- **Bookmark** could show a question as saved when it was not, and a rating could do the same.

## Evidence

Found while fixing how the session page behaves after a return (DEBT-557, #1932). Next.js hides a page the learner leaves instead of closing it, and shows the same one if they return soon ([its guide](https://nextjs.org/docs/app/guides/preserving-ui-state)). A reply can arrive while the page is hidden.

- Start session and History asked "is the page still mounted?" before clearing their busy state, so the busy state survived. The React team [advises against that check](https://github.com/reactwg/react-18/discussions/82).
- Bookmarks and ratings asked the same question before giving up the finished request's idempotency key. Press **Bookmark**, leave before the reply, remove the bookmark on the Bookmarks page, come back and press **Bookmark** again. The second save reused the key, so the server repeated its first reply and saved nothing.

## Impact

A learner had to reload to start a session, or believed in a bookmark that was not there. Answers and scores were not affected.

## Options

1. Clear the busy state and give up the key when the request ends, even while the page is hidden.
2. Clear the busy state when the page hides. The request is still running, so the learner could send it twice.

## Resolution (decided)

Option 1. The rule for new controls is in `.claude/rules/frontend.md`, "Leaving a page and coming back". A feedback report keeps its key on purpose: the learner never saw the thanks, so sending it again must not store a second report.

**Known limit.** When the reply to a start is lost, the next **Start session** repeats that request, as the key rules require. It can then open a session the learner has already finished or abandoned. `idempotency-protocol-contract.md` states this beside the start rules.

## Verification

- [x] Each fix has a test that failed first. `app/(app)/app/leaving-a-page.browser.spec.tsx` uses 12 controls, leaves, returns and uses each one again. Breaking the code in eight ways failed the matching tests.
- [x] On the dev preview, 2026-12-31: left during a start, a bookmark, a rating, an answer, an ended session and a History row, then returned. Each control worked.
- [x] #1935 took the fix to production on 2026-12-31. The health, sign-in and log checks passed.

## Related

DEBT-557 covers the practice session page itself.
