# BUG-398: Practice Screens Read Far More Than They Show

**Status:** Verifying — recheck production practice traffic, runtime logs and Sentry; due 2027-01-12
**Priority:** P3
**Date:** 2026-12-29

---

## Summary

The practice screens read more than they display and repeated work after answers.

- **Question buttons.** A session's row of buttons, its summary and an exam's review loaded every question in full, with its choices, explanations and tags. They show each question's text preview, status and marks.
- **A wasted refresh.** The buttons loaded three times per question: after the answer, when "Next" cleared the result, and when the next question arrived. The second had nothing new to show.
- **Quick Practice.** Its three badge counts were three requests after every answer.
- **A repeated read.** Reading a session's questions fetched each question's current revision, then fetched the same revision again as the one the session is bound to.

Next.js sends a page's server actions [one at a time](https://nextjs.org/docs/app/guides/server-actions), so each needless request also delays the learner's next click.

## Evidence

A browser trace on 2026-12-29 prompted the investigation. The navigator hook refreshed when a result was cleared, before the question changed. Quick Practice requested each badge separately. The full question reads included content the lists never display. See the navigator and Quick Practice browser tests and `tests/integration/practice-statement-budget.integration.test.ts`.

Corrected 2026-12-30: removed extrapolations from the local run and made the production check require evidence of traffic. Server Sentry can miss errors returned by a controller.

## Impact

The extra requests can delay the next action. A long session also repeats more unused question data. The production latency effect remains unmeasured (DEBT-525).

## Options

1. **Read only what each screen shows, once.** *Chosen.*
2. **Cache published questions between requests.** DEBT-349 holds this, and its triggers have not fired. The needless requests would remain.
3. **Return the new button state with the saved answer,** so that nothing is reloaded. It could take the two remaining refreshes to none, but changes what the answer action returns and how the page keeps its state. Left for later: the refreshes are now small.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-29. Keep the existing rules for which questions and answers a learner sees.

- `QuestionRepository.findOutlinesForSession` reads what a list of questions shows or scores, in one statement, or up to four for mixed content, including revised and retired questions. The buttons, the summary and the end of a session use it.
- `findByIdsForSession` reads a revision separately only when the question has moved on from it.
- `countAvailableQuestionsByStatus` answers all three badges in one request with a single count statement, in addition to access checks.
- The buttons reload for a new answer, not when "Next" clears the old one.

**The guard.** `tests/integration/practice-statement-budget.integration.test.ts` runs the real actions against Postgres and fails if one sends more statements than its budget, or if the number grows with the session. A shared contract runs the same cases through the fake and the real repository, so an outline and a full read agree on a question's availability and corrected key.

## Verification

- [x] Deliberately reintroducing the extra reads, refresh or count errors failed the corresponding tests. The shared contracts check behavior against fakes and Postgres.
- [x] One statement returns the same counts as the individual queries for the tested filter combinations on Postgres (`tests/integration/question-status-counts.integration.test.ts`).
- [x] Checked production after #1927 shipped in #1930 on 2026-12-31 from 06:29:32 to 06:38:29 UTC. Request logs showed no session or Quick Practice requests. There were no runtime entries to assess and no errors in server or browser Sentry.
- [ ] By 2027-01-12, check again for real requests to both paths. Since #1935 (2026-12-31), session pages read questions with `getSessionQuestion`. Record the deployment and window. Check [runtime logs](../architecture/observability.md) by path and message, including `Unhandled error in controller`, and check server and browser Sentry. Investigate new errors. If traffic or logs are missing, keep this open and set the next check. Never exercise a live learner account for this check.

## Related

- DEBT-450: finalizing an exam and the dashboard's queries, parked until production shows a need. This change sends less data for both, and leaves the loop that saves each question as it was.
- DEBT-349: caching published questions between requests.
