# DEBT-551: Exam Timing Cannot Be Adjusted per Session

**Status:** Open — test whether the timed exam has an equivalent accessible path
**Priority:** P3
**Date:** 2026-12-23

---

## Summary

Exam mode assigns the same number of seconds per question to everyone. Determine whether a learner needing more time can complete the same assessment. The [accessibility review](../business/legal-review.md#accessibility) covers course status, timing exceptions and accommodations. No legal determination follows from the timer alone.

## Evidence

`src/domain/services/exam-timer.ts` computes the allotment from the question count and `EXAM_SECONDS_PER_QUESTION` (72 in `time-constants.ts`). The server enforces expiry, including in `src/application/use-cases/save-exam-draft-answer.ts`. The [business rules](../product/business-rules.md) distinguish tutor mode’s immediate feedback from exam marking and end-of-session review. Untimed tutor mode changes the experience.

## Impact

A longer client countdown alone would still leave the learner unable to save answers at the original deadline. Switching modes changes what is revealed before submission.

## Options

1. Offer an adjusted or untimed exam with the same feedback and review rules. Keep any timing choice authoritative for the life of the session.
2. Verify another equivalent way to complete the assessment, including assistive technology and an accessible request route.

## Resolution

Open. Exercise the alternatives with the owner and record the chosen functional requirement. Keep private requests and medical details out of the repository and timer data. If a change is needed, start with failing tests and determine how existing sessions retain their original deadlines.

## Verification

- [ ] Verify parity of questions, delayed feedback, marking, submission and review. Document any timing exception and who accepted the alternative.
- [ ] For changed timing, test default and adjusted sessions before, at and after expiry. Cover reload, resume, multiple tabs, server timing, saves, marking, final draft grace and finalization. Prove persistence against Postgres and check keyboard and screen-reader interaction.

## Related

BUG-396 tracks a separate focus issue. See `src/domain/services/exam-timer.test.ts` for existing boundary tests.
