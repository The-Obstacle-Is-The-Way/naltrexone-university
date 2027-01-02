# BUG-415: Feedback Fails on an Answer Given Outside the Session

**Status:** Resolved — fixed in #1941, verified on the dev preview and promoted in #1945
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

While reviewing a session, a learner can give an answer that does not count for that session. Every rating and report on that answer failed.

## Evidence

A second agent found it on 2027-01-01 by reading, looking for more faults like BUG-403. A page test through the real controller and use case then showed "Couldn't save rating".

Such an answer comes about in two ways:

1. The review cannot load the saved answer, and the learner chooses **Answer as new**.
2. The address names a session that still runs, and the learner presses **Submit**. No link in the app leads there.

The server stores both answers without a session. The page sent the new answer's ID together with the session from its address. The server refuses a pair that does not belong together, with "Feedback attempt is not part of the supplied session" (`validate-feedback-context.ts`, BUG-260).

The page has sent that pair since feedback was added on 2026-06-02, and the server has refused it since 2026-06-28. The older page tests replied with stubs that accept any pair (DEBT-560).

## Impact

Rare, because a read has to fail first. The rating or report was lost, and the page said so. The answer was stored.

## Options

1. Keep the session that an answer belongs to with the answer on the page, and send that one.
2. Let the server ignore a session that does not match. That hides the next mistake of this kind.

## Resolution (decided)

Option 1. The answer on the question page has its own type, `QuestionPageAnswer`. Its session is the reviewed one for the saved answer and for a retry from the review. An answer given outside the session has none.

## Verification

- [x] `question-page-client-feedback.browser.spec.tsx`, through the real controllers and use cases: rate and report after **Answer as new**, while the session still runs, and on a retry, which still names the session. The first two failed before the fix.
- [x] On the dev preview on 2027-01-02, with the saved answer's read made to fail: **Answer as new**, then a rating and a report were both stored. Promoted the same day (#1945).

## Related

BUG-403 and BUG-406 are earlier faults of the same buttons. BUG-260 set the rule for the pair.
