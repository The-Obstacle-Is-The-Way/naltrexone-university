# BUG-408: Retried Marks Vanish on the Next Question

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P4
**Date:** 2027-01-01

---

## Summary

In the review of a finished session, the navigator marks each question the learner has retried. The mark was gone as soon as they opened another question.

## Evidence

Found on 2027-01-01 while checking BUG-401's fix in a production build of the question page, over repository fakes, with the live code (`94ff9472a`) and Next.js 16.5.2.

1. Open the review of a finished tutor session with two questions. Retry question 1. The navigator says "Question 1: Unanswered, Retried".
2. Press **Next**. It now says "Question 1: Unanswered". Press **Previous**, and the mark is back.

Next.js gives each question its own page, because the slug is part of the path. `app/(app)/app/questions/[slug]/hooks/use-question-page-session-navigation.ts` kept the marks in a ref of that page, so question 2's page started without them. Going back shows question 1's page as it was left.

The tests changed the question inside one page, which the app never does, so they passed. `docs/product/practice/retries.md` said the mark "persists while navigating within the same review visit".

The same run logged the page's reads. Next.js sends them one at a time, and the learner's saved answer came last: question, session, bookmark, rating, answer.

## Impact

A learner working through a session cannot see which questions they have already retried. No answer is lost: every retry is stored and counted.

## Options

1. Keep the marks outside the page, in memory, until the app is loaded again. The decision of 2026-03-01 (DEBT-266) was for marks that are not stored on the server, and this keeps to it.
2. Read them from the stored retries, which name their session. The marks would also survive loading the app again. That is a new feature, with a new query, and DEBT-266 decided against it.
3. Keep the session's rows outside the page too. That saves one read per question, but the server's answer for one learner could then outlive their sign-out in the same tab.

## Resolution (decided)

Option 1. The marks hold only each session's retried slugs. The server still decides which rows the learner sees.

The page also asks for the saved answer before the bookmark and the rating, so a review that is opened shows its answer two reads sooner.

A mark now also outlasts the review: it is still there when the learner leaves and opens the same session's review later in the same tab. It stays true, so the documents now say "until the app is loaded again" instead of "one visit".

**What stays.** Each question reads its session's rows again.

## Verification

- [x] `use-question-page-session-navigation.browser.spec.tsx` gives each question its own page, as Next.js does, and failed first. Another session's review stays unmarked, and a page shown again gets the new marks.
- [x] `use-question-page-model-review-hydration.browser.spec.tsx` checks that the saved answer is asked for first, and failed first.
- [x] The production build with the fix keeps the mark on question 2, and on question 1 after going back.
- [x] On the dev preview, the Retried mark was still there after moving on and back. Promoted on 2027-01-01 (#1937).

## Related

BUG-401, whose fix gives each review its own state. BUG-398 covers the practice screens' needless reads.
