# BUG-398: Practice Screens Read Far More Than They Show

**Status:** Verifying — after promotion, check server Sentry for new errors from the practice actions; due 2027-01-12
**Priority:** P3
**Date:** 2026-12-29

---

## Summary

Nothing fails and no result is wrong. But the practice screens asked the database for much more than they show, and asked again after every answer:

- **Question buttons.** A session's row of buttons, its summary and an exam's review loaded every question in full, with its choices, explanations and tags. They show each question's text preview, status and marks.
- **A wasted refresh.** The buttons loaded three times per question: after the answer, when "Next" cleared the result, and when the next question arrived. The second had nothing new to show.
- **Quick Practice.** Its three badge counts were three requests after every answer.
- **A repeated read.** Reading a session's questions fetched each question's current revision, then fetched the same revision again as the one the session is bound to.

Next.js sends a page's server actions [one at a time](https://nextjs.org/docs/app/guides/server-actions), so each needless request also delays the learner's next click.

## Evidence

Measured on 2026-12-29 at `a1579d529`, against local Postgres with synthetic data: 958 questions, 5,000 learners and about a million answers.

**How often the screens ask, for each answered question.**

- The buttons load twice, not three times.
- The Quick Practice badges take one request and 4 statements, not three requests and 12.

**How much less data the database sends.**

|Read|20 questions|100 questions|
|---|---|---|
|One refresh of the buttons|86%|88%|
|Ending a session|81%|83%|
|Submitting an exam|53%|42%|
|A whole tutor session, start to end|83%|88%|

The dashboard sends 40% less and the history page 43% less, for a learner with 200 answers.

**How much work it saves a server.** In a local load test of the whole app, the new code used about 10% less processor time for each answer. Old and new code each ran three times in turn, and every new run was below every old one. The test leaves out the extra refresh that the old page also sent. It compares the two versions, and does not say how many people the live site can serve.

## Impact

Learners waited longer than needed for the next question, most of all in long sessions, where every answer reloaded every question. Production has no representative traffic to measure it on (DEBT-525).

## Options

1. **Read only what each screen shows, once.** *Chosen.*
2. **Cache published questions between requests.** DEBT-349 holds this, and its triggers have not fired. The needless requests would remain.
3. **Return the new button state with the saved answer,** so that nothing is reloaded. It could take the two remaining refreshes to none, but changes what the answer action returns and how the page keeps its state. Left for later: the refreshes are now small.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-29. It changes no price, text or policy, and no learner sees anything different.

- `QuestionRepository.findOutlinesForSession` reads what a list of questions shows or scores, in one statement, or up to four when a question was unpublished or revised since. The buttons, the summary and the end of a session use it.
- `findByIdsForSession` reads a revision separately only when the question has moved on from it.
- `countAvailableQuestionsByStatus` answers all three badges in one request and one statement.
- The buttons reload for a new answer, not when "Next" clears the old one.

**The guard.** `tests/integration/practice-statement-budget.integration.test.ts` runs the real actions against Postgres and fails if one sends more statements than its budget, or if the number grows with the session. A shared contract runs the same cases through the fake and the real repository, so an outline and a full read agree on a question's availability and corrected key.

## Verification

- [x] Each change was red first: the budget test, the shared contract, and one test for each of the two hooks.
- [x] The one-statement counts equal the three separate counts, for every mix of filters, on Postgres (`tests/integration/question-status-counts.integration.test.ts`).
- [ ] After promotion, server Sentry shows no new error from the practice actions.

## Related

- DEBT-450: finalizing an exam and the dashboard's queries, parked until production shows a need. This change sends less data for both, and leaves the loop that saves each question as it was.
- DEBT-349: caching published questions between requests.
