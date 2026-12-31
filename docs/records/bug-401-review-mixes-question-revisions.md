# BUG-401: Review Can Pair an Older Question With a Newer Explanation

**Status:** Open — bind both review reads to the same answer
**Priority:** P2
**Date:** 2026-12-30

---

## Summary

A review by slug looks up the latest attempt twice. If the learner answers an updated question in another tab between those reads, the page can explain a different version from the one it shows.

## Evidence

History and Bookmarks link to a review without an attempt or session ID (`history/components/history-questions-tab.tsx:518-522` and `bookmarks/page.tsx:142-147` under `app/(app)/app/`). Under `src/application/use-cases/`, `get-question-for-view.ts:120-124` and `get-previous-attempt.ts:99-110` each select the latest attempt. In `questions/[slug]/hooks/`, `use-question-page-model.ts:137-175,229-241` and `use-question-page-previous-attempt.ts:94-108` run the two reads in order.

1. In a controller test with repository fakes, answer published revision A. Publish B with a different stem, distractor and explanation. Open History review and let the first read select A.
2. Add a standalone attempt on B before the second read. It returns B's explanation and a correct choice ID missing from A.
3. A Chromium test gave the two replies to the question page. It showed A's stem and choices beside B's explanation. A fresh first read selected B.

## Impact

A learner can study the wrong feedback. Reloading after the other tab finishes gives a consistent review.

## Options

Return the reviewed attempt ID with the question and use it for the second read, or load both parts together.

## Resolution (decided)

Bind both parts to one answer. Preserve an explicit absence of a reviewable answer and the existing rules for session reviews.

## Verification

- [ ] Reproduce the two-tab ordering first. Show a single revision's stem, choices, selection, feedback and update notice in History and Bookmarks.
- [ ] Check a pinned attempt, a session item, no prior answer, an omission, a corrected key and an active exam.
- [ ] Link the PR that binds the two standalone review reads, separate from the DEBT-557 audit. Record its promotion and browser check.

## Related

ADR-021 and BUG-400. This happens during review, before a retry.
