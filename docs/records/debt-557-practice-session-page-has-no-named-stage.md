# DEBT-557: The Practice Session Page Has No Named Stage

**Status:** Open — build step 1 once #1927 and BUG-399’s fix merge, if the owner agrees; due 2027-01-12
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

A practice session is always in one stage: the learner is answering, every question is answered, or the session is over. The server can tell which. It does not say, so the page works the stage out from refused requests, empty answers and loose flags. When it gets that wrong, the learner sees the wrong screen.

The missing design is a state machine: one named stage at a time, the data each stage holds, and the events that move between stages. [Practice Modes](../product/practice/modes.md#2-session-lifecycle) draws the stages. No type in the code matches the drawing.

## Evidence

Read on `dev` at `99af67013` on 2026-12-30.

**The server works out whether a session is active, expired or ended, then drops the answer.** `getPracticeSessionTiming` (`src/domain/services/exam-timer.ts`) returns it as `state`. `getPracticeSessionTimingSnapshot` (`src/application/shared/practice-session-timing.ts`), which builds the timing the page receives, leaves `state` out.

**The page learns that a session is open from a refused request.**

- It first asks for the session's results (`bootstrapSessionSummary` in `use-practice-session-page-model.ts`). For an open session, `GetPracticeSessionSummaryUseCase` refuses with `CONFLICT` and no reason. The page takes that as "still open", and only then asks for a question.
- `EndPracticeSessionUseCase` sends the same code, also with no reason, for the opposite fact: "Practice session already ended". Only the English message differs.
- In July this branch took an unrelated sign-in conflict for an open session. DEBT-456 narrowed what the page accepts and kept both bare refusals as scoped exceptions, since the server still sends them. The code calls them "legacy" (`isLegacyReasonlessConflict`), but every opening of an unfinished session goes that way. Two tests pin it: "loads active session questions only after summary bootstrap reports an active session" and "returns CONFLICT when the session is still active".

**An empty answer has three meanings.** `GetNextQuestionUseCase` returns `null` for a tutor session with every question answered, for an exam with every question answered, and for an exam it has just graded because time ran out. Each needs its own screen.

**The page keeps no stage.**

- Nine hooks track its progress in 27 `useState` values and 30 refs. No single one says which stage the page is in. The whole page holds 36 and 49, and no reducer. Before its first split, on 2026-02-06, it held 17 and 1.
- `PracticeSessionPageView` takes 45 props, 30 of them optional, and picks the screen with a chain of checks. With no session details it assumes a tutor session.
- `isTimerActive`, which decides whether the exam clock runs, needs six conditions.
- `useQuestionFlowCore` stores the question, the choice, the answered flag and the result twice each, once in state and once in a ref.

**Fifteen bugs on this page fit one of two descriptions:**

- **It misread the stage, the mode or the answered lock:** BUG-122, BUG-128, BUG-255, BUG-256, BUG-258, BUG-277, BUG-282, BUG-347 and BUG-399.
- **A late reply changed a screen that had moved on:** BUG-085, BUG-133, BUG-134, BUG-194, BUG-196 and BUG-230.

BUG-128 and BUG-399 are the same screen ten months apart: an exam titled "Tutor Session". BUG-128's fix kept the mode the page already had. After a reload there is none to keep.

**The exam results are the exception.** DEBT-350 gave them a named stage in April (`examResultsSubstage`), and the [interaction contracts](../product/practice/interaction-contracts.md) draw it as a state machine. None of the bugs above found since then is inside it.

**This was named before.** DEBT-116 (2026-02-06) called the flow "genuinely a state machine", and step 1 of its recommended fix was a `useSessionStateMachine()` hook. The file was split into smaller ones and that hook was never written. DEBT-173, two days later, measured its result in lines: 1,141 down to 456. DEBT-353, in April, ruled out a reducer "unless the extracted seams prove that necessary".

## Impact

- **Learners** can meet a wrong screen at a bad moment, such as an exam that seems to be gone. BUG-399 is the one case known to be live. It has its own record and fix.
- **Every opening of an unfinished session,** a new one included, waits for a request that must fail before the page asks for a question.
- **Every fix costs more.** It has to keep the existing flags in agreement, so it tends to add another.
- **It is not urgent.** The page's count has held since July (35 and 48). Since October its production code has changed only in one comment and in formatting. Hence P3.

## Options

1. **Keep fixing cases as they appear.** Nothing to build. A learner or an audit finds each one.
2. **Name the stage, first in the server's reply and then on the page.** *Recommended.* Two pull requests that can each ship alone, with no new dependency.
3. **Option 2 with a state-machine library** such as XState. It checks more and draws the chart. It also adds a dependency and a notation, for one page with few stages.
4. **A data-fetching library** such as TanStack Query. It would handle late replies to reads, but it has no idea of a stage. DEBT-320 deferred it.
5. **Rewrite the page in one go.** Too much risk in the code that holds a learner's exam answers.

## Resolution (decided)

Option 2, chosen by the filing session on 2026-12-30. Not started. #1927 and BUG-399's fix edit the same files, so they go first, and the owner decides whether step 1 is worth building now.

**Step 1: one request opens a session.** A use case returns one of three shapes, and the page shows what it is given. The names are a sketch:

```ts
type OpenedSession =
  | { stage: 'answering'; mode: Mode; item: SessionItem }
  | { stage: 'all-answered'; mode: Mode; review: SessionReview }
  | { stage: 'ended'; mode: Mode; summary: SessionSummary };
```

Every shape carries its mode, so TypeScript rejects a stage without one. Ending an ended session sends the `AlreadyEnded` reason the code already has. Both scoped exceptions then go, from the page and from `idempotency-protocol-contract.md`.

**Step 2: the page holds one stage.** A reducer holds one value of that kind, plus "opening" and "could not open". Replies, the timer and buttons become events, and an event that does not fit the current stage is ignored. Move one stage per commit and delete the flags it replaces. Build this with the next change to the page's behavior, not for its own sake.

**What stays:**

- DEBT-461's NO-GO. Each surface keeps its own idempotency keys, rotation, caching and retries, and the request-order guard that DEBT-529 made required. This record changes one read and how one page stores its stage. It does not merge request code across surfaces.
- The server alone judges time (BUG-347). An active exam's reply carries no correctness ([exam answer secrecy](../product/practice/exam-answer-secrecy.md)).
- A fully answered tutor session stays open until the learner ends it (BUG-399).

## Verification

Step 1:

- [ ] A browser test, failing first: opening an unfinished session sends one request to learn its stage, and none that the page expects to be refused.
- [ ] Use-case tests cover a tutor session and an exam in each stage, and an exam whose time ran out.
- [ ] The view has no default mode. A guard rejects page code that reads a `CONFLICT` without a reason as a stage.

Step 2:

- [ ] A table test runs every event in every stage, including a late reply, expiry and a session finished in another tab.
- [ ] The existing browser specs pass with their assertions unchanged.
- [ ] The counts above are taken again and are lower.

## Related

- BUG-399: the live case.
- DEBT-456 (closed): the scoped exceptions.
- DEBT-461 and DEBT-529 (closed): the request protocols, and the owner's ruling on them.
- DEBT-116, DEBT-173, DEBT-320, DEBT-350 and DEBT-353 (closed): earlier work on this page.
