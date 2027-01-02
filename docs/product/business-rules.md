# Business Rules and Their Tests (Rule-to-Test Register)

Each rule below states, in plain language, something the system guarantees a learner or a subscriber. The lines under it name the tests that prove it. A clinician or the owner can read what the product promises without reading code, and a developer can see where each promise is pinned.

`tests/rule-to-test-register.test.ts` checks the register on every `pnpm test`.
- Every named file must exist and still contain a test declaration with the named title that is not excluded by the static checks below. The file is parsed, and these do not count:
  - a test that is commented out, skipped, todo or skipped by its options;
  - a conditional test (`runIf`, `skipIf`);
  - a test declared under a condition: an `if` or ternary branch, after `&&`, `||` or `??`, in a `switch` case or in a `catch` block.

  This is a declaration check, not proof of execution (BUG-361). A test in a loop, a `try` block or a `finally` block currently counts, even when that code does not execute. Titles built at run time, and tests reached through renamed aliases of `it`, are outside what the check reads; write proofs as plain `it`, `test` or `.each` declarations.
- Every rule must name at least one test.
- A malformed heading or proof line, or a repeated rule number, is reported rather than skipped. Renaming or deleting a test that proves a rule fails the check until the register is updated in the same change.

`tests/rule-proof-reporter.mts` also checks actual results at the end of each unfiltered unit, browser and integration run. Each lane independently requires its assigned proofs to have run and passed; the full gate requires all three lanes. Ordinary titles must be unique in their named source file and bind to that declaration's runtime location. Parameterized proofs carry literal `meta.ruleProof` file/title options; at least one generated result and every case must pass. The two shared factories explicitly require both their fake and Postgres consumers. Shared proofs also require that metadata. A repository JS/TS source scan validates annotation ownership, including imported helpers; dependency, build and vendored-skill outputs are excluded.

An explicit focused, watch or sharded run, or a run started through Vitest's API that covers only part of a lane, prints `SKIPPED` for this audit and is not a full-lane receipt; Stryker's partial mutation runs use `vitest.stryker.config.mts`, which leaves the reporter out. Hidden configuration filters on an otherwise unfiltered command fail. End-to-end proof lines run under Playwright, outside these lanes, so only the declaration check covers them. The required configurations prohibit `.only`, register the reporter and collect declaration locations; the package and CI command checks keep their full runs unfiltered. No saved result is reused. This proves execution and passing results for the registered identities, not the quality of assertions inside a test.

This register replaces the Gherkin acceptance-test harness this file once proposed. That harness was considered and not adopted ([ADR-019's amendment](../adr/adr-019-test-quality-practices.md#amendment--2026-10-03), DEBT-465's decision). Its design is in this file's history up to commit `91a24f3e`.

## How to use it

- **A new business rule** gets a numbered `### R<n>.` heading and at least one proof line, in the same change that introduces it.
- **Prove a rule with the lowest test that can:**
  - a domain or use-case unit test for an application rule;
  - real Postgres (`tests/integration/`) for a rule that lives in storage or SQL;
  - end-to-end only for what nothing lower reaches.
- **Renaming a test that proves a rule** means updating its line here.
- **Parameterized or shared tests** also use `{ meta: { ruleProof: { file: 'path', title: 'exact test title' } } }` as literal declaration options. Update both fields with the register when moving or renaming the proof.
- **Format.** A proof line is ``- `path`: `exact test title` ``. Copy the title verbatim, including an `it.each` template such as `%s` or `$name`.
- **Numbering.** Rules keep their numbers. R1–R17 are the backlog this file listed before the decision, and R18–R23 were added with DEBT-493 and DEBT-465 Part 3, and R24, R25 and R32 with BUG-343, R30 with BUG-349, R31 with BUG-351, and R33 and R34 with BUG-385, and R36 with DEBT-512, R37 with DEBT-414 F19b, R38 with DEBT-549, R39 with DEBT-552, R40 and R41 with BUG-398's pull request, R42 with BUG-399, R43 with BUG-400 and BUG-401, R44 with BUG-411, and R45 with DEBT-558.

## Practice sessions

### R1. An unfinished practice session blocks starting a new one until it is resumed or abandoned.

- `src/application/use-cases/start-practice-session.test.ts`: `throws CONFLICT when an incomplete session exists`
- `tests/integration/session-attempt-repository.integration.test.ts`: `maps the real duplicate-incomplete-session constraint to the resume-or-abandon conflict`
- `src/application/use-cases/discard-practice-session.test.ts`: `frees the incomplete-session slot so the user can start over`

### R45. An exam that the learner has abandoned closes in every other tab once the server tells that tab so. The page then offers only the way to the dashboard.

- `app/(app)/app/practice/[sessionId]/practice-session-stages-exam.browser.spec.tsx`: `an exam page offers only the way out when the exam is gone and %s`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-abandoned-exam.browser.spec.tsx`: `closes before zero when the learner returns to the tab`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-abandoned-exam.browser.spec.tsx`: `stays open when the server misses only a question`

A tab asks the server when the learner comes back to the page, or presses a button that needs an answer. With a question open it also asks when the learner looks at the tab again. **Review & Submit** does not.

### R42. Reopening a fully answered, active exam opens Review & Submit. Reopening a fully answered tutor session leaves it open. If opening a question grades an expired exam, the learner sees the results.

- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-reentry.browser.spec.tsx`: `reopens a fully answered exam on Review & Submit without ending it`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-reentry.browser.spec.tsx`: `keeps a fully answered tutor session active even when its read has to be retried`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-reentry.browser.spec.tsx`: `shows the summary if opening a question from review graded the expired exam`

### R4. Tutor mode shows the answer and explanation at once; an active exam reveals no correctness until it ends.

- `src/domain/value-objects/practice-mode.test.ts`: `returns true for tutor mode`
- `src/domain/value-objects/practice-mode.test.ts`: `returns false for exam mode when not ended`
- `src/application/use-cases/submit-answer-tutor.test.ts`: `grades a session answer against the revision the item was bound to`
- `src/application/use-cases/get-practice-session-review.test.ts`: `redacts correctness for active exam sessions`

### R5. During an active exam, answers are saved as drafts only; answering a question for grading is refused.

- `src/application/use-cases/submit-answer-exam.test.ts`: `rejects active exam sessions before inserting an attempt or recording an answer`
- `src/application/use-cases/save-exam-draft-answer.test.ts`: `saves a draft answer for an active exam session without changing latest answer fields`

### R6. Finalizing an exam grades each drafted answer and records each unanswered question as omitted and incorrect.

- `src/application/use-cases/finalize-exam-answers.test.ts`: `finalizes drafted answers and records omitted exam questions as incorrect attempts`
- `src/application/use-cases/get-practice-session-review.test.ts`: `marks ended exam terminal-null question states as omitted incorrect rows`

### R7. A final draft saved at the last second still counts within the grace window; one arriving later is dropped, and the exam still finalizes.

- `src/application/use-cases/finalize-exam-answers-final-draft.test.ts`: `applies the flush within the deadline grace window`
- `src/application/use-cases/finalize-exam-answers-final-draft.test.ts`: `drops a flush arriving after the grace window and still finalizes`
- `tests/integration/bug-regression-exam-draft-bounds.integration.test.ts`: `BUG-371 finishes an exam whose final draft arrives a day late, dropping the draft`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `sends a final draft after a backgrounded exam resumes beyond grace so the server decides its cutoff`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-cached.browser.spec.tsx`: `submits the choice first on return when the learner leaves %s the submission at zero`
- `app/(app)/app/practice/[sessionId]/hooks/use-exam-timer-sleep.browser.spec.tsx`: `sends the last answer without asking for the time first when $moment finds no time left`

The server owns expiry. The browser counts down from server remaining time, using monotonic elapsed time, and refreshes on return. That clock can pause while a device sleeps, so after a sleep the page asks until the server answers (BUG-407). At zero the page locks the choices, sends the draft before it asks for the time again, and retries with the same draft and elapsed time. That submission has a route of its own, and a retry does not wait for the time. So once the page knows that the time is up, a slow request already on its way cannot hold the draft back past the grace window (BUG-412). If a save reports expiry first, use the draft sent with that save. If a confirmed submission is already in progress, wait for its result before retrying. Editing reopens only if a check requested after zero shows time left for the same server deadline. Manual early submission remains allowed. An expired, unfinalized exam still appears as unfinished, and draft review hides correctness. Summary and completed feedback require committed finalization.

- `src/application/use-cases/finalize-exam-answers-deadline.test.ts`: `refuses timer finalization before expiry even without a final draft`
- `src/application/use-cases/finalize-exam-answers-deadline.test.ts`: `keeps early exam finalization endedAt at now`
- `src/adapters/controllers/practice-controller-finalize-idempotency-conflicts.test.ts`: `retries an early expiry with the same key and grades its final draft at the server deadline`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `keeps the choice at zero through a failed finalization and retry`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `shows an unexpected failure at zero and retries the captured choice`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-expiry-races.browser.spec.tsx`: `keeps a late question locked at zero after a failed expiry and a failed timing check`
- `app/(app)/app/practice/[sessionId]/hooks/use-exam-timer.browser.spec.tsx`: `rechecks a refused expiry without waiting for a pre-expiry read or applying its result`
- `app/(app)/app/practice/[sessionId]/hooks/use-exam-timer-sleep.browser.spec.tsx`: `asks every five seconds after a sleep until the server answers`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `keeps the draft frozen when a positive sample requested before zero arrives during submission`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `allows changes again when the server corrects a premature expiry`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `resynchronizes a premature expiry without losing the selection after a failed save`
- `src/application/use-cases/expired-exam-read-policy.test.ts`: `requires committed finalization before summary or completed feedback`
- `src/application/use-cases/expired-exam-read-policy.test.ts`: `lists the unfinished exam and its draft review without grading it`

### R40. When an exam is open in two tabs or on two devices, each sends only choices made there. A save or final submission with no local choice preserves the stored choice. If the server keeps a different draft, the app tells the learner and keeps their new choice selected for retry. The first successful submission ends the exam for both. At expiry, only the submitting tab can include its unsaved choice, subject to R7.

- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow-unsaved-choice.browser.spec.tsx`: `keeps the newer choice when a tab with more time that still shows the older one moves on`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow-unsaved-choice.browser.spec.tsx`: `saves the choice the learner came back to here over a newer one from the other tab`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow-unsaved-choice.browser.spec.tsx`: `announces a new choice that was not kept, stays on the question and saves it on the next try`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow-unsaved-choice.browser.spec.tsx`: `grades the newer choice when time runs out in a tab that still shows the older one`
- `src/application/use-cases/finalize-exam-answers-final-draft.test.ts`: `grades the choice saved in another tab when the final flush carries none`
- `src/application/use-cases/finalize-exam-answers-final-draft.test.ts`: `applies the flushed selection even when its cumulativeMs is below a persisted draft`
- `src/application/use-cases/save-exam-draft-answer.test.ts`: `rejects ended sessions`

The fake and Postgres run the same ordered saves and reload checks in `tests/shared/exam-draft-overlap-contract.ts`. The Postgres integration suite also holds one write open while a second connection tries to update the same draft.

### R41. During an exam save, the learner cannot change the choice or navigate to another question. A failed save leaves the choice selected while the exam is active. After a competing edit notice, retry navigation (R40). For a save error with Try again, that button retries the save and reloads the same question. Manual submission requires confirmation even if the review could not load. A failed submission shows the error and permits retry. Once the server confirms the exam has ended, only the results read can be retried.

- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-reentry.browser.spec.tsx`: `retries the live choice on a question reopened after a failed review`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-exam-save.browser.spec.tsx`: `requires confirmation to submit without a review after a failed read`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-exam-save.browser.spec.tsx`: `remembers the exam when both a review question and the next review read fail`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-exam-save.browser.spec.tsx`: `shows a failed exam submission on review and locks the questions while retrying`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-exam-save.browser.spec.tsx`: `takes no other choice while $button saves an exam choice`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-exam-save.browser.spec.tsx`: `saves the choice and stays on its question when Try again follows a failed exam save`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow-unsaved-choice.browser.spec.tsx`: `saves the choice the learner went back to after a stored change lost its reply`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow-unsaved-choice.browser.spec.tsx`: `grades the choice the learner went back to when time runs out after a lost reply`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-expiry-races.browser.spec.tsx`: `retries only results after %s reports that another tab submitted`

### R8. Only an unfinished exam can be discarded. A tutor session, whose answers are graded attempts, can only be ended, so its attempts are never deleted. Discarding a session that is already gone is a silent success.

- `src/application/use-cases/discard-practice-session.test.ts`: `rejects discarding a tutor session and leaves it intact`
- `src/application/use-cases/discard-practice-session.test.ts`: `is idempotent when the session is missing or already discarded`
- `src/application/use-cases/end-practice-session.test.ts`: `rejects generic end for an active exam session`
- `src/application/use-cases/expired-exam-read-policy.test.ts`: `discards an expired unfinalized exam without grading its saved draft`

### R9. Marking a question for review exists only inside an unfinished exam before its server deadline. Expiry refuses the mark, and the mark never finalizes the exam; the page answers the refusal with the expiry flush, carrying the on-screen answer.

- `src/application/use-cases/set-practice-session-question-mark.test.ts`: `persists marked-for-review state for exam sessions`
- `src/application/use-cases/set-practice-session-question-mark.test.ts`: `throws CONFLICT for tutor sessions`
- `src/application/use-cases/set-practice-session-question-mark.test.ts`: `throws CONFLICT when session is already ended`
- `src/application/use-cases/set-practice-session-question-mark.test.ts`: `allows a mark one millisecond before expiry`
- `src/application/use-cases/set-practice-session-question-mark.test.ts`: `refuses a mark %i ms after expiry without finalizing the exam`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-timer.browser.spec.tsx`: `flushes the on-screen answer when the server refuses a mark after its deadline`

### R16. With unchanged input choices, a learner sees a question's choices in a stable order, seeded by both the learner and the question.

- `src/application/shared/shuffled-choice-views.test.ts`: `returns deterministic output for the same user and question`
- `src/application/shared/shuffled-choice-views.test.ts`: `uses the userId in the shuffle seed`
- `src/domain/services/shuffle.test.ts`: `produces different seeds for different questionIds`

### R17. Repeating a start request with the same idempotency key starts exactly one session, even when the requests overlap.

- `src/adapters/controllers/practice-controller-session-lifecycle.test.ts`: `keeps successful starts idempotent when idempotencyKey is reused`
- `src/adapters/shared/with-idempotency.test.ts`: `waits for an in-progress request and returns the stored result`
- `tests/integration/start-session-idempotency.integration.test.ts`: `starts one session for two overlapping requests with one key, and both receive it`

### R23. A practice session holds 1 to 200 questions; the practice starter offers 1 to 100.

- `src/adapters/controllers/practice-schemas.test.ts`: `accepts a session of %i questions`
- `src/adapters/controllers/practice-schemas.test.ts`: `refuses a session of %i questions`
- `app/(app)/app/practice/practice-page-logic-session-handlers.test.ts`: `offers sessions of 1 to 100 questions, within what the server accepts`

## Scores and content changes

### R18. A question is in one of four states, derived when it is read from its status, its withdrawals and its unlifted holds: available, withdrawn, under review or retired.

- `src/domain/value-objects/question-availability.test.ts`: `derives a %s question with withdrawn=%s and underReview=%s as %s`
- `tests/shared/question-availability-contract.ts`: `$name, read through either revision`
- `tests/shared/question-availability-contract.ts`: `$name, read by id`
- `tests/shared/question-availability-contract.ts`: `$name, read as an outline`

A hold blocks its exact revision from activation. A published replacement remains available without lifting the old hold. Once unpublished, any unresolved hold keeps the question Under review and unscored. A direct lift of the last hold leaves an omitted question Retired; it does not republish it.

- `tests/integration/content-hold-scope.integration.test.ts`: `lifts a named old hold after retirement without republishing or rewriting history`
- `tests/integration/content-hold-scope.integration.test.ts`: `keeps an old revision held on rollback until its named hold is lifted`
- `tests/integration/content-hold-scope.integration.test.ts`: `lifts an old hold while its replacement stays live and never retargets a later hold`
- `tests/integration/content-hold-scope.integration.test.ts`: `requires a named key return for a hold-ID lift and rolls back an unnamed lift`

### R19. A question no longer available shows its content only to a learner who answered it, never on an omitted or unanswered item, whether it was withdrawn, is under review or was retired.

- `tests/integration/withdrawn-question-review.integration.test.ts`: `finalizes an exam with an unanswered item, then hides it from every review once withdrawn`
- `src/application/use-cases/get-previous-attempt.test.ts`: `reveals nothing for an omitted attempt on a question %s`
- `src/application/use-cases/get-previous-attempt.test.ts`: `still reveals the revision a learner answered on a question %s`

### R20. An item counts toward a score when the learner had a fair chance at it, recorded when its session ends, and its content is not now in doubt (withdrawn, under review, or key-corrected). A retired question keeps counting, and activity counts (total answered, the streak) count every answer. Scored items with no correct answers display 0%; only a zero score denominator displays a dash.

- `src/domain/services/scoring.test.ts`: `with a fair chance %s, counts an item whose question is %s: %s`
- `app/(app)/app/shared/session-score-presentation.test.tsx`: `agrees across the session screens for $mode with $name`
- `tests/integration/scores-when-content-changes.integration.test.ts`: `agrees across the summary, History and the Dashboard as content changes during and after an exam`
- `src/application/use-cases/get-user-stats.test.ts`: `leaves a withdrawn question out of accuracy, not out of activity`

### R21. An answer graded on an answer key corrected since is left out of every score, says so on review, and returns to the Incorrect practice filter. A stored grade is never changed. The seed's whitespace normalization alone does not correct an answer key.

- `tests/shared/attempt-score-contract.ts`: `$name`
- `tests/integration/answer-key-normalization.integration.test.ts`: `$name agrees between question reads and aggregate scores`
- `tests/integration/question-repository-key-corrections.integration.test.ts`: `includes a latest answer whose key was corrected since, but not one whose stem was reworded`
- `tests/integration/seed-revision-append.integration.test.ts`: `keeps a graded attempt on its revision and grade after a key correction`
- `components/question/question-update-notice.test.tsx`: `says the attempt is not scored and links to the corrected question`

### R43. The review of an answered question shows one version throughout: the one the learner answered, with that answer and that version's explanation. From a review, a new answer goes only to the current version, which the review of a replaced one links to.

An item the learner left unanswered has no answer of theirs to show. Its review shows the version their session asked.

If the learner did answer, and the answer key of the version they answered was corrected since, the review leaves its explanation out and says why, because it was written for the old answer ([F-5's ungraded form](../design-system/pattern-registry.md#f-5-feedback-answer-card)).

- `src/application/use-cases/get-question-for-view.test.ts`: `shows the revision the learner answered for a question still published`
- `src/application/use-cases/get-question-for-view.test.ts`: `shows an unanswered item of a finished session as its bound revision while the question is published`
- `app/(app)/app/questions/[slug]/question-page-client-updated-question.browser.spec.tsx`: `explains the version it shows when the learner answers the newer one between its two reads`
- `app/(app)/app/questions/[slug]/question-page-client-updated-question.browser.spec.tsx`: `shows nothing of a session review in the review from Bookmarks`
- `app/(app)/app/questions/[slug]/question-page-client-updated-question.browser.spec.tsx`: `takes a new answer on the current version only`
- `components/question/feedback-ungraded.test.tsx`: `says why the explanation is not shown`

### R26. A release built from unchanged content keeps the question's current revision, even when the same content was stored in an earlier revision.

- `tests/integration/content-release-revision-matching.integration.test.ts`: `keeps the live revision after a key regression and repair`
- `tests/integration/content-release-revision-matching.integration.test.ts`: `does not reuse a staged %s release that names an older identical revision`

### R22. An exam's submit warning counts only the unanswered questions that would be scored.

- `src/application/use-cases/get-practice-session-review-content-changes.test.ts`: `counts the scored items left unanswered in an active exam`
- `src/domain/services/scoring.test.ts`: `in %s mode, answered: %s, question %s: counts %s`
- `app/(app)/app/practice/[sessionId]/components/exam-review-view.browser.spec.tsx`: `omits the unanswered warning when no unanswered item will be scored`

### R27. Stage and activation previews name answer-key changes separately from other content changes. Activation refuses a reviewed plan if its key-change list has changed.

Bootstrap's reviewed plan also binds its frozen list of earlier revision candidates. That list is history metadata, never selectable content.

A changed key that matches earlier history needs an explicit return name, reason and authority. Earlier history means activated release items plus the frozen bootstrap list; later unpublished revisions do not count. The rule also applies to key-changing rollbacks and hold lifts. Activation binds the return list to its reviewed plan.

- `tests/integration/content-release-key-returns.integration.test.ts`: `names a stale-key return in both previews and records the named return and later repair decisions`
- `tests/integration/content-release-key-returns.integration.test.ts`: `does not treat a later %s-only stage as earlier publication`
- `tests/integration/content-release-key-returns.integration.test.ts`: `invalidates a preview when intervening activations turn its new key into a return`
- `tests/integration/content-release-key-returns.integration.test.ts`: `refuses an unnamed key-returning hold lift atomically and accepts its explicitly named decision`

- `tests/integration/content-release-bootstrap-candidates.integration.test.ts`: `refuses a bootstrap preview after only its historical candidate set changes`
- `tests/integration/content-release-bootstrap-candidates.integration.test.ts`: `never publishes historical candidates when activating or rolling back the bootstrap`

- `tests/integration/content-release-key-preview.integration.test.ts`: `compares %s in both previews`
- `tests/integration/content-release-key-preview.integration.test.ts`: `prints each staging change by kind without publishing the preview`
- `tests/integration/content-release-key-preview.integration.test.ts`: `canonicalizes stored correct text as the seed does before comparing keys`
- `tests/integration/content-release-key-preview.integration.test.ts`: `refuses an old preview when lifting a hold changes the compared key`

### R31. After bootstrap, ordinary release commands admit only source commits at or after the highest admitted commit on the content repository's main first-parent history. Rollback preserves that watermark. The first release after the bootstrap starts from the commit the owner verified against live content, or a later one.

The first sourced stage names that verified baseline and initializes the watermark. Bootstrap still adopts the live bank and does not prove its source. Draft and permanent-archive dispositions remain explicit decisions bound to the activation plan. A source-free release can be activated by the ordinary command only if it was activated before.

- `scripts/content-release/content-source.test.ts`: `archives the selected main commit and ignores dirty working files`
- `scripts/content-release/content-source.test.ts`: `refuses a merged side-branch commit and a rewritten main watermark`
- `tests/integration/content-release-source.integration.test.ts`: `starts the first release after the bootstrap only from the verified baseline or later`
- `scripts/content-release/content-source.test.ts`: `refuses a snapshot older than the verified baseline`
- `tests/integration/content-release-source.integration.test.ts`: `previews without a watermark write, then binds source identity and the activation plan`
- `tests/integration/content-release-source.integration.test.ts`: `re-reads the watermark after waiting for the release-pointer lock`
- `tests/integration/content-release-source.integration.test.ts`: `refuses a legacy unactivated release but rolls back a previously activated legacy release without lowering the watermark`
- `tests/integration/content-release-source.integration.test.ts`: `binds different dispositions of one commit to distinct manifests and activation plans`

## Subscription and billing

### R2. Without an entitled subscription, practice, bookmarks and statistics are refused as unsubscribed, and a page whose data is refused sends the learner to Pricing.

- `src/adapters/controllers/require-entitled-user-id.test.ts`: `throws UNSUBSCRIBED when the user is not entitled`
- `src/adapters/controllers/practice-controller-session-lifecycle.test.ts`: `returns UNSUBSCRIBED from startPracticeSession when not entitled`
- `src/adapters/controllers/practice-controller-session-lifecycle.test.ts`: `returns UNSUBSCRIBED from endPracticeSession when not entitled`
- `src/adapters/controllers/practice-controller-session-lifecycle.test.ts`: `returns UNSUBSCRIBED from discardPracticeSession when not entitled`
- `src/adapters/controllers/practice-controller-session-lifecycle.test.ts`: `returns UNSUBSCRIBED from finalizeExamAnswers when not entitled`
- `src/adapters/controllers/bookmark-controller.test.ts`: `returns UNSUBSCRIBED from setBookmark when not entitled`
- `src/adapters/controllers/bookmark-controller.test.ts`: `returns UNSUBSCRIBED from getBookmarks when not entitled`
- `src/adapters/controllers/stats-controller.test.ts`: `returns UNSUBSCRIBED when not entitled`
- `app/(app)/app/shared/redirect-if-unsubscribed.test.ts`: `sends a learner whose data check found no subscription to Pricing`
- `app/(app)/app/dashboard/page.test.tsx`: `sends a learner without a subscription to Pricing instead of a bare refusal`
- `app/(app)/app/bookmarks/page.test.tsx`: `sends a learner without a subscription to Pricing instead of a bare refusal`
- `app/(app)/app/shared/redirect-on-unsubscribed.test.ts`: `starts a full navigation to Pricing when the action finds no subscription, and still returns the result`
- `tests/app-client-action-imports.test.ts`: `wraps every controller action in the Pricing redirect`

### R3. Access ends the instant the paid period ends, whatever the subscription's status says.

- `src/domain/services/entitlement.test.ts`: `returns false for active with expired period`
- `src/domain/services/entitlement.test.ts`: `returns false when currentPeriodEnd is exactly now`
- `src/domain/services/entitlement.test.ts`: `returns false for pastDue with expired period`

### R10. A first checkout carries a free trial that ends at the exact time shown before the buyer agrees to it, and never sooner than seven full days after it starts, however long checkout takes. A buyer who finishes at once gets a little over eight days. An offer too old to keep that promise is refused and shown again. Anyone who has had a subscription gets no trial; a subscription still current refuses a second checkout.

- `src/domain/services/trial-offer.test.ts`: `leaves seven full days after the last moment a checkout may stay open`
- `src/application/use-cases/create-checkout-session-offers.test.ts`: `passes the displayed trial end to the gateway for a first-time user`
- `app/payment-forms.browser.spec.tsx`: `starts the %s trial that Pricing showed`
- `src/application/use-cases/create-checkout-session-offers.test.ts`: `accepts a displayed trial offer until its last moment and not after`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-dated-trials.test.ts`: `creates a page at the last moment that leaves seven full days, and none after it`
- `src/application/use-cases/create-checkout-session-offers.test.ts`: `does not pass a trial to the gateway for a user with an existing subscription row`
- `src/application/use-cases/create-checkout-session.test.ts`: `returns ALREADY_SUBSCRIBED when a subscription is still current`

### R44. Nobody is held to terms that someone else accepted. A checkout, or a card for a trial, starts only on the current terms, and only for the person they were shown to. Anything else starts nothing. If checkout refuses the terms, the page shows the signed-in person the current offer, with its opt-in unticked.

- `src/application/use-cases/create-checkout-session-offers.test.ts`: `refuses %s before any provider effect`
- `app/pricing/page.browser.spec.tsx`: `sells no %s plan on terms that someone else accepted, and asks again`
- `src/application/use-cases/create-trial-payment-method-setup-session.test.ts`: `refuses terms that someone else was shown, even with the same plan and end`
- `app/payment-forms.browser.spec.tsx`: `adds a card to the trial that the banner names`

### R11. A scheduled cancellation keeps access until the trial or paid period ends, stops renewal notices and replaces the direct action on Billing with a scheduled notice. In the app, a trial with a scheduled cancellation promises no renewal and offers no card, and a card added through a setup records no renewal consent if the app recorded the cancellation first, even when the setup began before it. Billing and email state the cutoff in UTC, Eastern and Pacific time, naming a different local date or year.

- `src/domain/services/entitlement.test.ts`: `keeps access until the period ends when cancellation is scheduled`
- `app/(app)/app/billing/page.test.tsx`: `states the $name cancellation cutoff with UTC, Eastern and Pacific times`
- `src/application/shared/renewal-notice-email-format.test.ts`: `distinguishes both occurrences of the repeated fall-back hour`
- `tests/integration/send-renewal-notices-job.integration.test.ts`: `selects only active, renewing annual subscriptions in the supplied window`
- `tests/integration/send-renewal-notices-job.integration.test.ts`: `lists active, renewing monthly subscriptions in id order, after a cursor`
- `tests/e2e/stripe-hosted-portal-cancellation.spec.ts`: `a paid subscriber cancels without obstruction; renewal stops and access continues to the period end`
- `src/domain/services/trial-ending.test.ts`: `ends a trial whose cancellation is scheduled, whether or not a card is saved`
- `app/(app)/app/layout-shell.test.tsx`: `states when access ends instead of a renewal or a card once cancellation is scheduled`
- `app/(app)/app/billing/billing-trial-card.test.tsx`: `states that a trial with cancellation scheduled ends without a charge (saved card=%s)`
- `src/application/use-cases/create-trial-payment-method-setup-session.test.ts`: `refuses before Stripe when the trial has a scheduled cancellation`
- `src/adapters/controllers/stripe-webhook-controller-trial-setup.test.ts`: `detaches the card and records no renewal consent once the trial has a scheduled cancellation`
- `tests/integration/trial-payment-method-setup-operations.integration.test.ts`: `persists the %s terminal reason and time for the holding claim`
- `tests/integration/stripe-webhook-trial-setup-cancellation.integration.test.ts`: `records no consent and detaches the card when the cancellation lands while Stripe is called`

### R38. Billing offers separate cancellation and management actions and email support. Cancellation opens Stripe review for the signed-in learner’s own current trial or paid subscription. Visiting Billing, opening review and going back without confirming leave renewal unchanged.

- `app/(app)/app/billing/page.test.tsx`: `offers separate management and cancellation forms and an email link for trial and paid subscribers`
- `app/(app)/app/billing/billing-client.browser.spec.tsx`: `reaches cancellation by keyboard and disables only that form while opening review`
- `src/application/use-cases/create-portal-session.test.ts`: `checks the local owner again after the provider read`
- `src/application/use-cases/create-portal-session.test.ts`: `withholds the URL if the customer changes while opening the session`
- `src/adapters/controllers/billing-controller-portal.test.ts`: `rechecks cancellation on each visit without reading or replacing a keyed management result`
- `tests/integration/actions.stripe.integration.test.ts`: `resolves only the signed-in subscriber from Postgres and refuses a repeat after cancellation is scheduled`
- `tests/e2e/sign-in-pages.spec.ts`: `a signed-out Billing link keeps Billing as the sign-in destination`
- `tests/e2e/billing-cancellation.spec.ts`: `scheduled cancellation states the prior US evening without horizontal overflow`
- `tests/e2e/stripe-hosted-portal-cancellation.spec.ts`: `a trial learner meets no payment-method update in the portal, and cancelling keeps access to the trial end`
- `src/application/use-cases/send-renewal-acknowledgment.test.ts`: `sends the exact acknowledgment text and HTML`
- `src/application/use-cases/send-due-renewal-notices-content.test.ts`: `sends the exact annual renewal notice text and HTML`

### R37. A card is saved only when the buyer, subscription, plan and trial end match the agreement recorded at checkout and saving starts at least one minute before that end. A card that arrives later, or for a trial that has changed, is removed and recorded as no agreement to pay. If a card was saved in time and the trial became a paid plan at the agreed time, a late report still records the original agreement. A different or unrecognized paid plan also alerts support to check the charge.

- `src/domain/services/trial-card.test.ts`: `allows a card until one minute before the trial ends`
- `src/application/use-cases/create-trial-payment-method-setup-session.test.ts`: `refuses before Stripe when the displayed trial end is not the current one`
- `src/application/use-cases/create-trial-payment-method-setup-session.test.ts`: `refuses checkout consent for %s with the same end`
- `src/application/use-cases/create-trial-payment-method-setup-session.test.ts`: `refuses another displayed plan even when both trials end at the same instant`
- `src/adapters/controllers/stripe-webhook-controller-trial-setup.test.ts`: `saves the card on the running trial and records consent to its exact end`
- `src/adapters/controllers/stripe-webhook-controller-trial-setup-changed-trial.test.ts`: `saves no card and records no consent when %s`
- `src/adapters/controllers/stripe-webhook-controller-trial-setup-changed-trial.test.ts`: `records the consent of a card saved in time, without saving it again`
- `src/adapters/controllers/stripe-webhook-controller-trial-setup-changed-trial.test.ts`: `keeps the original consent and alerts when the paid plan is %s`
- `src/adapters/controllers/stripe-webhook-controller-trial-setup-refusal.test.ts`: `keeps a refusal whose card could not be removed, and finishes it on the next delivery`

### R12. A repeated or out-of-order billing event never applies twice and never moves a subscription back to an older state.

- `tests/integration/stripe-event-repository.integration.test.ts`: `claims an event once without overwriting its type or processed state on replay`
- `src/adapters/controllers/stripe-webhook-controller.test.ts`: `does not reprocess an event completed between peek and lock`
- `tests/integration/bug-regression-subscription-observation-version-fence.integration.test.ts`: `rejects the reverse-commit webhook observation and retries with current state`
- `src/adapters/controllers/stripe-webhook-controller-version-fence.test.ts`: `stores neither an older read nor its consent after a declined cancel of the same subscription`
- `src/adapters/jobs/reconcile-stripe-subscriptions-version-fence.test.ts`: `cancels nothing when a declined cancel of the higher-ranked subscription lands after its read`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `refreshes a processed completion if the stored version changes after the Stripe read`

### R24. A checkout never hands back a Session once the customer holds a live subscription, including one that started while the checkout request ran: it expires that Session and refuses. A Session handed back before another Checkout completes stays completable until R25's sweep reaches it (BUG-343).

- `src/adapters/gateways/stripe/stripe-checkout-sessions-completed-in-flight.test.ts`: `refuses %s with ALREADY_SUBSCRIBED and leaves no open Session when the first Checkout completes after the subscription check`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-completed-in-flight.test.ts`: `refuses with ALREADY_SUBSCRIBED when the Session it expires for another plan completed first`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-completed-in-flight.test.ts`: `refuses with ALREADY_SUBSCRIBED when the Session it could not inspect completed before its expire`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-completed-in-flight.test.ts`: `refuses with ALREADY_SUBSCRIBED instead of reusing an open Session when another completed after the subscription check`

### R25. When the webhook stores a completed subscription Checkout's subscription, it ends the customer's other open subscription Checkout pages created before that event. Without a usable event time, it leaves the other pages alone and reports the evidence failure. If an attempted expiration fails, Stripe sends the event again. A listed page the sweep finds completed while it works through its list is logged and alerted as a second subscription. The daily reconcile, on a run that reaches the customer, keeps one of the blocking subscriptions among the customer's 100 newest (it reads one page), an entitled one with the latest period end first, and cancels the others (a failed Stripe retrieval or listing of the customer's subscriptions, a user-ID mismatch, a write of the kept subscription that throws, including version conflicts that outlast their retries, or a failed Stripe cancel stops that customer's cancels and is logged as a failed row; a write the stored row's guard declines does not), so it may cancel the earlier one; the owner refunds any charge by hand (BUG-343).

- `src/adapters/gateways/stripe/stripe-checkout-sessions-completion-sweep.test.ts`: `expires the customer's other open subscription Sessions and keeps the completed one`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-completion-sweep.test.ts`: `throws when an open Session cannot be expired, so the webhook is retried`
- `src/adapters/controllers/stripe-webhook-controller-completion-sweep.test.ts`: `asks the gateway to expire the customer's other open Checkout Sessions created before the event, after storing the subscription`
- `src/adapters/controllers/stripe-webhook-controller-completion-sweep.test.ts`: `fails the delivery when the sweep fails, and sweeps again when Stripe sends the event again`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `never sweeps newer checkouts when the signed event lacks a usable time (%s), even on replay`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-completion-sweep.test.ts`: `keeps a Session created after the completion's event, which belongs to a later checkout`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-completion-sweep.test.ts`: `logs an error, and goes on, when another Session completed too`
- `src/domain/services/subscription-canonicalization.test.ts`: `sorts entitled candidates ahead of later non-entitled candidates`
- `src/domain/services/subscription-canonicalization.test.ts`: `sorts by later period end within the same entitlement tier`
- `src/adapters/jobs/reconcile-stripe-subscriptions-duplicates.test.ts`: `cancels duplicate blocking subscriptions when dryRun is disabled`

### R32. A checkout hands back only the page it ranks newest among the customer's open subscription Checkout pages, whether it created that page or found it open, and only when that page sells the plan, the terms and the trial end this buyer accepted. A newer page for another offer stays open for the request that made it, and this buyer is shown the current offer. First it ends the customer's other open pages among the ten it lists, and it refuses when it cannot list them, cannot end one, or when the only page it holds has passed its expiry during the request. A failed attempt to end a page does not carry over: the next request that has to end it tries afresh. It ranks the pages as it last read them, so a page another request ended in the meantime can still be handed back: that link no longer completes, and no two pages stay open. A page another request creates after the listing stays open until a later request hands it back, after ending the older ones, or ends it (BUG-343).

- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `leaves one open Session when a trial checkout that could neither read nor expire the earlier page is retried`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `leaves one open Session when a checkout that could not expire the other plan's page is retried`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `refuses a reuse that cannot expire another open Session`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `refuses to hand back a page it found when the open Sessions cannot be listed`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `refuses to hand back a page it created when the open Sessions cannot be listed`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `serves a buyer switching plans on the next press although Stripe answered the first expire with a server error`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `leaves a concurrent create's Session open and unreturned beside the one a reuse handed back, until a later request expires the first`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `refuses, and leaves open, a newer Session a concurrent request created for the other plan`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-dated-trials.test.ts`: `replaces an open page whose trial would end at another time`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-dated-trials.test.ts`: `refuses a newer page for the same plan whose trial ends at another time, and leaves it open`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `hands back a dead link, and leaves no page open, when another request expired the Session a reuse found`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `refuses a reuse whose found Session expires before the reconcile, with no other Session open`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `refuses a reused page that expires during the final subscription check`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-one-exit.test.ts`: `reuses the only open Session after one more open-Session listing and no expire`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-concurrency.test.ts`: `expires superseded concurrent different-plan creates so one completable session survives`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-reconciliation.test.ts`: `throws when reconciliation cannot expire a superseded checkout session`

### R33. Every checkout page the app opens offers only cards, card wallets included. A checkout never hands back or reuses a page that offers more, such as one opened before this rule: it ends that page and opens a card-only one.

- `src/adapters/gateways/stripe/stripe-checkout-sessions.test.ts`: `offers only cards on the %s Checkout`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-trials.test.ts`: `creates a customer-less setup Checkout Session with signed server-owned consent state`
- `src/adapters/gateways/stripe/stripe-checkout-sessions.test.ts`: `expires a same-price open session that offers more than cards and creates a card-only one`
- `src/adapters/gateways/stripe/stripe-checkout-sessions.test.ts`: `replaces a Session opened under the same key without the allow-list, through the request-fingerprint key`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-reconciliation.test.ts`: `expires a racing Session that offers more than cards and keeps the card-only one`
- `src/adapters/gateways/stripe/stripe-checkout-sessions-tail-jump.test.ts`: `continues from an open tail that offers more than cards without handing it back`

### R34. Once the app has set a stored card-paid subscription's invoice payment methods to cards, the invoices it creates offer only cards, on Stripe's hosted invoice page and in payment recovery. A subscription whose default payment method, or its customer's invoice default, is not a card keeps the methods it has, since Stripe says a payment from a default left out of the list fails; so does one whose update Stripe refuses for good, or whose answer the app cannot read, which is logged.

- `src/adapters/gateways/stripe/stripe-subscription-invoice-methods.test.ts`: `sets card-only invoice payment methods on %s`
- `src/adapters/gateways/stripe/stripe-subscription-invoice-methods.test.ts`: `leaves a Subscription on the Dashboard configuration when %s is not a card, since its payments would fail`
- `src/adapters/gateways/stripe/stripe-subscription-invoice-methods.test.ts`: `logs a lasting refusal and gives up without failing`
- `src/adapters/gateways/stripe/stripe-subscription-invoice-methods.test.ts`: `logs an answer it cannot read and gives up without failing`
- `src/adapters/controllers/stripe-webhook-controller-card-only-invoices.test.ts`: `asks the gateway to set the stored subscription's invoice payment methods to cards, after storing it`
- `src/adapters/controllers/stripe-webhook-controller-card-only-invoices.test.ts`: `fails the delivery when the step fails, and asks again when Stripe sends the event again`

### R39. A subscription Checkout needs proof of the original offer and deadline. The webhook saves the agreement and queues one buyer copy together or flags a local exception. A resend can supply a missing agreement for the same buyer and subscription. It never replaces an agreement or sends a second copy. A daily check reports missing agreements and missing copies on current subscriptions after one hour.

- `tests/integration/stripe-checkout-consent.integration.test.ts`: `persists one $plan $offer agreement when a subscription event arrives first`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `stores the subscription and alerts on $case without a buyer copy`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `refuses a later paid period even on a delayed first report (processed %s)`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `recovers a converted %s from its original end`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `alerts on a rejected %s completion and replay without displacing the current subscription`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `recovers one missing agreement under concurrent resends of the same processed event`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `serializes recovery across two processed event IDs for one Session`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `holds the event and user locks before looking up a processed Session`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `refuses recovery when the local mapping changes (%s)`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `reports an existing paid agreement conflict after renewal (%j)`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `preserves the original trial agreement and copy when verification later fails`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `never replaces an existing conflicting Session or requeues its delivery`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `never sends a second copy to a changed address, even under another event ID`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `rolls back interrupted recovery and retries it without altering the processed event`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `detects a missing webhook after Checkout success and clears the gap on late delivery`
- `tests/integration/renewal-consent-records.integration.test.ts`: `detects a subscription with no completion after grace, including a returning user with an old creation date`
- `tests/integration/renewal-consent-records.integration.test.ts`: `requires an initial Checkout record for that subscription even with setup, price-change or earlier subscription evidence`
- `tests/integration/renewal-consent-records.integration.test.ts`: `reports an older agreement without a linked acknowledgment and accepts any delivery status or destination`
- `tests/integration/cron-routes.integration.test.ts`: `reports an unreadable Checkout consent check without stopping notices or reporting a clean run`

### R30. The first observed subscription termination starts the retention clock. Replay preserves existing evidence and starts retention for a newly recovered agreement on a canceled subscription. Consent evidence is kept for at least three UTC calendar years after acceptance or one year after that termination, whichever is later. A longer stored floor is preserved. February 29 plus one year is March 1.

- `tests/shared/renewal-consent-termination-contract.ts`: `keeps the first observation, retention and updatedAt on $name replay`
- `tests/shared/renewal-consent-termination-contract.ts`: `keeps the consent floor when it outlasts the termination floor`
- `tests/shared/renewal-consent-termination-contract.ts`: `retains a leap-day termination through March 1 of the next year`
- `tests/shared/renewal-consent-termination-contract.ts`: `preserves an existing retention floor longer than either calendar floor`
- `tests/shared/renewal-consent-termination-contract.ts`: `records exactly one of two concurrent first observations`
- `src/adapters/controllers/stripe-webhook-controller-subscription-writes.test.ts`: `starts legal retention when the write guard declines a canceled subscription`
- `src/adapters/controllers/stripe-webhook-controller-subscription-writes.test.ts`: `starts legal retention at the processing time when an older event is first processed after the cancellation`
- `tests/integration/stripe-checkout-consent.integration.test.ts`: `starts retention on observed cancellation even during recovery and keeps it after account deletion`

## Account

### R13. Deleting an account removes the learner's data and their Stripe customer; billing events that arrive later are acknowledged, not used to recreate anything.

- `src/adapters/controllers/clerk-webhook-controller-deletion.test.ts`: `deletes the Stripe customer and local user when receiving user.deleted`
- `tests/integration/controllers-webhooks.integration.test.ts`: `deletes the user and cascades stripe data on user.deleted`
- `tests/integration/bug-regression-post-deletion-webhook-fk.integration.test.ts`: `returns 200, warns, and records a non-failed event when the local user was deleted`

## Feedback and bookmarks

### R14. Feedback on a question attaches only to the learner's own attempt or session, and only when it contains that question.

- `src/application/use-cases/validate-feedback-context.test.ts`: `rejects an attempt owned by another user with NOT_FOUND`
- `src/application/use-cases/validate-feedback-context.test.ts`: `rejects a session that does not contain the question with VALIDATION_ERROR`
- `src/application/use-cases/validate-feedback-context.test.ts`: `rejects an attempt for a different question with VALIDATION_ERROR`

### R15. Only an available question can be newly bookmarked, and removing a bookmark twice is harmless. An existing bookmark survives the question becoming unavailable, and names its state.

- `src/application/use-cases/set-bookmark.test.ts`: `throws NOT_FOUND when adding an unpublished question`
- `src/application/use-cases/set-bookmark.test.ts`: `returns bookmarked=false when removing an already absent bookmark`
- `src/application/use-cases/get-bookmarks.test.ts`: `labels a bookmarked question that is %s`

## Privacy

### R36. Web Analytics counts views of the home, pricing, Terms and Privacy pages only, by path and without the query string, and each of those pages tells the visitor so.

- `components/marketing/web-analytics.test.ts`: `sends nothing for %s`
- `components/marketing/web-analytics.test.ts`: `removes the query string and fragment from a counted address`
- `components/marketing/web-analytics.browser.spec.tsx`: `names a counted page by its path alone, whatever the query string holds`
- `components/marketing/marketing-layout.test.tsx`: `tells visitors about the analytics on every page that collects them`
- `tests/e2e/web-analytics.spec.ts`: `does not load the analytics script on a page that is not counted`

## Renewal recovery

### R28. Retrying a quarantined renewal notice requires an operator, a reason and evidence for the current attempt; an unknown outcome also requires confirmation that nothing was sent.

- `src/application/use-cases/requeue-renewal-notice-delivery.test.ts`: `requeues an unknown outcome only with no-send confirmation and preserves an audit entry`
- `src/application/use-cases/requeue-renewal-notice-delivery.test.ts`: `rejects missing operator evidence and accepted rows`
- `src/application/use-cases/requeue-renewal-notice-delivery.test.ts`: `rejects an unknown outcome without no-send confirmation`
- `tests/shared/renewal-notice-provider-report-contract.ts`: `refuses to requeue on a no-send confirmation once a report has proved the send`
- `src/application/use-cases/requeue-renewal-notice-delivery.test.ts`: `refuses confirmation for an older attempt before the command starts`
- `tests/integration/requeue-renewal-notice.integration.test.ts`: `refuses evidence inspected before a newer %s attempt existed (%s)`
- `tests/integration/requeue-renewal-notice.integration.test.ts`: `preserves an audit entry written before inspected attempt counts existed`
- `tests/integration/requeue-renewal-notice.integration.test.ts`: `rejects a stale requeue after another operator leaves the notice %s`
- `tests/integration/requeue-renewal-notice.integration.test.ts`: `rejects a stale requeue after reports store an email ID`

## Renewal delivery evidence

### R35. A report can settle a notice before the send returns or after its response is lost. A known email ID takes precedence over a conflicting tag. An earlier email whose ID was lost can still stop the notice and alert the operator. After requeue, the audit keeps the replaced ID and additional failed IDs that could not settle the notice. A late delivery cannot reverse a recorded failure on that email. A replay of either failed email counts as a failure and alerts the operator.

- `src/application/use-cases/dispatch-renewal-notice-delivery.test.ts`: `keeps the $report report when the provider then $ending`
- `tests/shared/renewal-notice-provider-report-contract.ts`: `settles a quarantined send whose $report report arrives later`
- `tests/shared/renewal-notice-provider-report-contract.ts`: `changes nothing while the notice is $state`
- `src/application/use-cases/dispatch-renewal-notice-delivery.test.ts`: `$action while the new one is accepted`
- `src/application/use-cases/dispatch-renewal-notice-delivery.test.ts`: `fails and alerts when the provider returns the failed email again`
- `app/api/webhooks/resend/route.test.ts`: `alerts once for a signed early bounce even when it is replayed`
- `tests/shared/renewal-notice-provider-report-contract.ts`: `uses the stored email ID when the tag names a different in-flight notice`
- `tests/shared/renewal-notice-provider-report-contract.ts`: `keeps a notice $state when a bounce beats the same email's delivery`
- `tests/shared/renewal-notice-provider-report-contract.ts`: `fails and alerts when a requeue replays the second failed email`
- `tests/integration/renewal-notice-provider-report-contract.integration.test.ts`: `refuses a requeue that would overwrite a concurrent second bounce`
- `tests/integration/renewal-notice-provider-report-contract.integration.test.ts`: `takes the second bounce if requeue commits while the report waits`

## Renewal scheduling

### R29. Annual and monthly anniversary reminders are first eligible 39 days before renewal and are not scheduled inside the 30-day minimum or outside the 39-day maximum; a repeat run preserves an already accepted reminder instead of creating and sending another.

- `tests/integration/cron-routes.integration.test.ts`: `selects %s reminders from 30 through 39 days and does not resend them`
