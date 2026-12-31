# DEBT-557: The Practice Session Page Has No Named Stage

**Status:** Blocked — await #1927 and BUG-399’s fix, then the owner’s decision on steps 1 and 2; follow-up due 2027-01-12
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

A practice session is always at one stage: the learner is answering, checking an exam before submitting it, or looking at results. The server knows whether a question is left to answer and whether the session is over. It does not say so. It sends an empty answer or an unexplained refusal, and the page guesses. When the guess is wrong, the learner sees the wrong screen.

The missing design is a state machine: a named list of stages, the data each one holds, and the events that move between them. [Practice Modes](../product/practice/modes.md#2-session-lifecycle) draws the stages. No type in the code matches the drawing.

Corrected 2026-12-30: after a second agent's challenge, ten bugs that were not about the stage came out, two went in, and the plan now names the existing answer instead of adding a request.

## Evidence

Read on `dev` at `99af67013` on 2026-12-30, before #1927 (the capacity audit), which changes this page.

**One empty answer means three things.** For a session, `GetNextQuestionUseCase` returns `null` when a tutor session has every question answered, when an exam has, and when it has just graded an exam whose time ran out. A `null` carries no mode, so `PracticeSessionPageView` assumes a tutor session (`sessionInfo?.mode ?? 'tutor'`).

- Five bugs ended on the same card, "No more questions found.": BUG-125, BUG-128, BUG-226, BUG-256 and BUG-399.
- The tutor title on an exam was recorded three times: BUG-128 in February, BS-054 in March and BUG-399 in December.
- BUG-256's fix kept the `null` and added a recovery step for the page's first load only.

**One refusal means two opposite things.** To open a session, the page first asks for its results (`bootstrapSessionSummary`). For an open session, `GetPracticeSessionSummaryUseCase` refuses with `CONFLICT` and no reason, and the page takes that as "still open". `EndPracticeSessionUseCase`, `FinalizeExamAnswersUseCase` and the session repository's `end()` send the same code, also with no reason, for "already over". DEBT-456 kept the page's two uses as scoped exceptions, because the server still sends them. BUG-282 and part of BUG-347 came from a refusal that gave no reason.

**The page keeps no stage.** The page's folder and the three shared hooks it builds on (question flow, bookmarks and feedback) hold 36 `useState` values and 49 refs, and no reducer. None of them says which stage the page is in. Before its first split, on 2026-02-06, the page held 17 and 1. `PracticeSessionPageView` takes 45 props, 30 of them optional, and picks the screen with a chain of checks. #1927 adds two more flags, for an exam that is over or out of time (`completedExamId` and `serverExpiry`).

**It was named early.** DEBT-116 (2026-02-06) recommended a `useSessionStateMachine()` hook. BS-002 (2026-02-09) found "strong server-side guards" but "weak client-side state management". The large file was split into smaller ones. That hook was never written.

**Where a stage was named, it held.** DEBT-350 gave the exam results one in April (`examResultsSubstage`). None of the bugs above found since then is inside it.

**What a named stage would not fix.** Late replies are a separate problem. BUG-085, BUG-134, BUG-194, BUG-196 and BUG-230 needed request guards, and those stay.

## Impact

- **Learners** can meet the wrong screen at a bad moment, such as an exam that seems to be gone. The cases known today are being fixed by #1927 and under BUG-399. None of them loses a saved answer, hence P3.
- **Every opening of an unfinished session,** a new one included, waits for a request that must be refused before the page asks for a question. The delay has not been measured.
- **Each fix costs more.** It has to keep the existing flags in agreement, so it tends to add another.

## Options

1. **Keep fixing cases as they appear.** Nothing to build. A learner or an audit finds each one.
2. **Name what the server sends, then the page's stage.** *Recommended.* Three steps that ship separately, with no new dependency.
3. **Add one "open session" request** that returns the stage with its data. More code, and questions loaded later would still get the empty answer.
4. **Add a library,** such as XState for stages or TanStack Query for late replies (deferred in DEBT-320). Neither names what the server sends.
5. **Rewrite the page in one go.** Too much risk in the code that holds a learner's exam answers.

## Resolution (decided)

Option 2, chosen by the filing session on 2026-12-30. Not started. #1927 and BUG-399's fix change the same files, so they go first. Then re-check the evidence, and the owner decides whether to build steps 1 and 2.

**Step 1: name the answer.** For a session, `GetNextQuestionUseCase` stops returning `null` and says which case it is. The names are a sketch:

```ts
type SessionQuestionReply =
  | { stage: 'question'; item: NextQuestion | UnavailableSessionQuestion }
  | { stage: 'all-answered'; mode: PracticeMode }
  | { stage: 'over'; mode: PracticeMode };
```

On opening, the page asks this first. It then shows the question, an exam's Review & Submit screen, a tutor session's **End session** card, or the results. Every reply carries the mode, so the tutor default goes, and TypeScript makes every later load handle the same three cases. An exam that another tab has just finished is `over`, not an error. A finished session opens in two requests instead of one.

This keeps BS-054's rule: the page learns whether a session is over before it loads anything else, and not from an error.

**Step 2: name the refusal.** Everything that refuses because a session is over sends the `AlreadyEnded` reason the code already has: `EndPracticeSessionUseCase`, `FinalizeExamAnswersUseCase` (done in #1927), both refusals in the repository's `end()`, and its fake. The page's last exception then goes, from the code and from `idempotency-protocol-contract.md`.

**Step 3, later: name the page's stage.** A reducer (one function that takes the current stage and an event, and returns the next stage) replaces the flags. Build it with the first change to the page's behavior after step 1, not for its own sake. It adds a stage check to each request's own guard and never replaces the guard. It accepts "already over" at every stage.

**What stays:**

- DEBT-461's NO-GO: each surface keeps its own idempotency keys, rotation, caching and retries. So does the request-order guard from DEBT-529.
- The server alone judges time (BUG-347), and an open exam's reply carries no correctness ([exam answer secrecy](../product/practice/exam-answer-secrecy.md)).
- A fully answered tutor session stays open until the learner ends it (BUG-399).

## Verification

- [ ] Step 1, use-case tests, failing first: each case in both modes, an unavailable question, an exam whose time ran out, and one that another tab finished first.
- [ ] Step 1, browser tests, failing first: opening an unfinished session sends one request to find its stage and expects no refusal. "Try again" and a question opened from Review & Submit handle all three cases. The view has no default mode.
- [ ] Step 2: `practice-session-writes.integration.test.ts`, which pins the missing reason today, expects `AlreadyEnded` from the repository and its fake. A browser test shows the results of a session that another tab ended. A guard rejects page code that reads a `CONFLICT` without a reason.
- [ ] Step 3: a table test covers every event at every stage. The existing browser specs pass with their assertions unchanged, and the flags the reducer replaces are gone.

## Related

BUG-399 is the live case. The closed records cited here are in the ledger.
