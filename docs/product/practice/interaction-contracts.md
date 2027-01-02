# Practice Engine: Interaction Contracts

> **Parent:** [Practice](./README.md)
> **Scope:** Click-by-click UI contracts for tutor and exam modes — buttons, persistence, locking, navigation, and post-session flows
> **Related:** [Practice Modes](./modes.md) (lifecycle/data), BS-055 (exam decisions), BS-064 (Tutor/Quick choice modality decision)
> **Status:** Current implementation. Historical BS-055 rationale remains, but the contracts below now describe shipped behavior; follow-up deltas are tracked separately in debt docs where noted.

---

## 1. Design Principles

These principles govern both modes. They are derived from BS-055 first-principles analysis and informed by common digital-assessment patterns. The key point for this repo is the contract itself, not the brand-specific precedent.

1. **"Submit" means one thing per mode.** In tutor mode, Submit = "reveal feedback for this question." In exam mode, Submit = "finalize the entire exam." There is no per-question submit in exam mode.
2. **Buttons don't move.** Action bar slots are fixed per mode. The user builds spatial memory — shifting button positions causes misclicks.
3. **Keep a choice through in-session navigation.** In an exam, save a new choice before moving on. A restored choice can be stale if another tab has changed it (R40). An unsaved choice lives only on this page until a save or the timer's final submission reaches the server.
4. **Exam answers are drafts until submission.** Choices lock during a save and at zero. You can change them again if the save finishes with time left or the server confirms time remains. Submission makes the answers final.
5. **Tutor answers are locked after feedback.** Once you see the correct answer, your response is permanently recorded. This prevents gaming.
6. **Choice activation and choice selection are distinct signals.** In Tutor and Quick Practice, pointer activation commits immediately; keyboard/AT radio selection only selects until `Submit` or `Enter` commits the selected choice. In Exam, selection remains a mutable draft.

### Datetime representation at the controller boundary

Controller action-output datetimes must be ISO 8601 strings. Schema-backed output fields in `src/adapters/controllers/` must use `z.string().datetime()` or its nullable equivalent; pass-through output fields without a controller output schema must still be ISO strings produced from `Date.toISOString()`. `z.date()` and date-like epoch `z.number()` fields are not allowed at the controller action-output boundary.

**2026-09-21 scoped status correction:** DEBT-397 is resolved and closed. PR #378 migrated `SaveExamDraftAnswerOutputSchema.latestAnsweredAt` and `SaveExamDraftAnswerOutputSchema.draftSavedAt` to nullable ISO strings; `practice-controller.ts` serializes both with `toISOString()`. They are no longer current violations. The rest of this document's July verification date is unchanged.

Domain entities and application use cases may keep `Date` objects where date math belongs. The controller adapter is responsible for serializing those `Date` values to ISO strings before returning an action output. This keeps the boundary JSON-native and consistent with persisted practice-session JSON while avoiding per-field exceptions such as the `latestAnsweredAt` / `draftSavedAt` Date drift resolved by DEBT-397.

Controller input schemas are separate from this output-boundary rule. Client-supplied datetimes should enter as ISO 8601 strings, preferably with `z.string().datetime()`. Relaxed input parsing or coercion such as `z.coerce.date()` is allowed only inside a controller adapter that immediately converts the input into domain/application `Date` values; those parsed `Date` values and any epoch numbers must not leak into controller action outputs.

---

## 2. Tutor Mode Contract

### Mental model

Flashcard-style learning. Pointer users get instant choice-to-feedback. Keyboard and assistive-tech users can browse the native radio group safely, then commit the selected choice with `Submit` or `Enter`. Each question is a self-contained learn-then-advance cycle.

### Flow

```text
Question displayed
  → Pointer activation on a choice: selected choice is submitted immediately
  → Keyboard/AT radio selection: choice is selected but uncommitted
  → User clicks Submit or presses Enter to commit the selected choice
  → Feedback appears (correct/incorrect, explanation, clinical pearl)
  → Answer is locked — choices become non-interactive
  → User clicks Next to advance
```

### Action bar layout

**Before feedback, no selected-uncommitted choice (question 2+):**

```text
[ Previous ]
```

**Before feedback, selected-uncommitted choice (question 2+):**

```text
[ Previous ]  [ Submit ]
```

**After feedback (question 2+):**

```text
[ Previous ]  [ Next (default) ]  [ Bookmark ]
```

**Q1 (no Previous):**

```text
[ Submit when selected-uncommitted / Next after feedback ]  [ Bookmark after feedback ]
```

**Contract rules:**
- Previous occupies position 1 when available. On Q1 it is omitted; there is no spacer.
- Pointer activation on a choice bypasses the visible selected-uncommitted state by submitting immediately. This preserves the 2026-05-04 click-to-grade product decision.
- Keyboard/AT radio selection creates the selected-uncommitted state. Submit occupies the next primary slot in that state and is hidden after feedback is revealed.
- Enter inside the answer-choice fieldset commits the currently selected-uncommitted choice. Space remains native radio selection and does not commit.
- Next appears only after feedback has rendered, when there are more questions.
- Bookmark occupies the trailing slot after feedback exists.

### Persistence

- Answer is persisted via `submitAnswer` when a pointer choice activation commits immediately, or when the selected-uncommitted choice is committed via Submit/Enter. One-shot, permanent.
- `attempts` table unique constraint `(practiceSessionId, questionId)` enforces single-answer-per-question.
- `timeSpentSeconds` = `now - questionLoadedAt`, captured at submit time.

### Locking

- Per-question, on submit. Once feedback is shown, the answer cannot be changed.
- This is correct because the user has seen the correct answer.

### Implementation note

Tutor mode is unchanged by BS-055's exam overhaul, but its input contract was clarified by BS-064 and BUG-274. `ChoiceButton` arms a transient pointer flag on wrapper primary-button `pointerdown` (secondary buttons never arm); the subsequent radio `change` consumes that flag to report pointer activation, while unarmed changes report non-pointer selection. Held pointer activations stay armed until `change`; stale arms are cleared by arrow/Space keydown, context menu, window blur, and pointer/click cleanup when no radio change follows. `usePracticeSessionQuestionFlow` selects either way, commits only pointer selections in Tutor, and keeps Exam's existing draft-only guard ahead of the commit path. Enter commits only when pressed on the radio inputs themselves — focusable content inside choice markdown (links) keeps its native Enter behavior. On commit, focus moves to the answer feedback region, since the activated control (Submit button or radio) is removed or disabled by the feedback state.

**Known issue (AF-8, accepted):** a keyboard-reached selected-uncommitted choice is discarded by pre-feedback navigation (Previous, question navigator) — the selection was never persisted, so nothing is lost server-side, but the visible selection does not survive the round-trip. Tutor mode has no draft mechanism (drafts are exam-only by design); fixing this would require one. Accepted as a known limitation of the keyboard two-step, matching the pre-existing AF-5 class; revisit if tutor drafts ever exist.

---

## 3. Exam Mode Contract (Current Implementation)

### Mental model

Paper exam. Select answers, navigate freely, change your mind, hand it in when done.

### Flow

```text
Question displayed
  → User may select a choice (local draft, highlighted)
  → User clicks Next / Previous / navigator button / Review & Submit
  → Leaving the question persists a new selection as a draft, and the time spent
  → While time remains, the user can revisit a question and change the draft
  → Review stage shows answered / unanswered / marked counts
  → The user confirms submission, or the server processes an expired exam
  → Feedback and scores become visible
```

### Reopening a session

Opening, resuming or retrying a session starts with `getSessionQuestion`. It returns the first unanswered question, reports that every question is answered or confirms the session is over. If every choice is saved, an active exam opens **Review & Submit**. The learner can still open any available question or submit. A fully answered tutor session stays open until the learner ends it (R42).

Next.js keeps the last few pages a learner leaves and [shows the same one on return](https://nextjs.org/docs/app/guides/preserving-ui-state). The page then reads the session again, with two exceptions. An exam question stays on screen while its choice is not saved yet or the exam is being submitted at zero, so the page can still save or submit that choice. On a return at zero, the submission goes ahead of the page's reads, because the server takes the last choice for only 15 seconds after zero (R7). An exam left on **Review & Submit** returns there, even if the review had failed to load, and the page reads the review again. The clock keeps running while the learner is away. That time does not count toward the question.

The review screen has no countdown. Time keeps running. If opening a question grades the expired exam, show the summary. If a question, review or navigator read reports that another tab has submitted, show the summary then too. If a completed session’s results fail to load, offer a retry without another submit action.

### Action bar layout

**Any question with a later one available:**

```text
[ Previous ]  [ Next ]
```

**Last available question:**

```text
[ Previous ]  [ Review & Submit ]
```

**Contract rules:**
- Previous occupies position 1 inside the primary navigation group when available. On Q1, that group contains only the forward control; there is no spacer.
- Position 2 inside the primary navigation group is the sequential progression control: `Next` while a later question is available. On the last available question, the label changes to `Review & Submit` and clicking it enters the review stage. Until the navigator loads, the question's place in the session decides.
- The footer holds navigation only. `Mark for review` lives in the question header rail (`data-testid="question-header-actions"`), beside the exam timer, not in the footer.
- There is no persistent header-level exam-exit CTA in the shipped exam flow.
- Next works without a selection. Send any new choice and elapsed time before advancing. Without a new choice, save only time that has advanced. This keeps a choice saved in another tab (R40).
- **No Submit button in the action bar.** The only submit is `Submit exam` inside the review stage.

### Persistence model: Save-as-draft + finalize

The server grades the drafts together after confirmed submission or expiry (BS-055). While review is open, the clock is hidden and the deadline still applies. The next expiry-aware request can finalize the exam.

#### Draft-save triggers

Next, Previous, numbered question buttons and Review & Submit save a new choice and elapsed time. During the save the choices and those controls are disabled. If the save fails while the exam is active, the question and its selection stay visible. A concurrent edit or a different choice kept by the server shows a notice. Try the navigation again (R40). For a save error with **Try again**, that button retries the save and reloads the question (R41).

At zero, lock the choices and wait for any submission already in progress. Submit the current draft and elapsed time if needed, before starting a check of the time left. Send them to the submission’s own route, not as a server action: Next.js sends a page’s server actions one at a time, so a slow one could hold them back past the grace window (BUG-412). If the exam has already ended, as from another tab, the submission brings its results. If the server rejects a save as expired first, use the draft sent with that save. Keep that snapshot for retries. Allow one quick retry if the server confirms zero. Otherwise pause 5 seconds before the next attempt, whether or not the timing check has answered. If this or any other request finds no such session, as after an abandon, close the exam instead, submit nothing more and offer only the way to the dashboard (R45). Reopen editing only if a timing check requested after zero shows time left for the same deadline (R7). There is no periodic save or guaranteed save on tab close, reload, a link out of practice or a crash. A learner who comes back while Next.js still keeps the page still has the choice ([Reopening a session](#reopening-a-session)). Another tab can submit only the answers already on the server and its own eligible final draft.

#### Draft storage

Drafts live in each question's `practice_session_question_states` row, in fields separate from the finalized answer:
- `draftSelectedChoiceId` (`uuid`, nullable)
- `draftSavedAt` (timestamp, nullable)
- `draftCumulativeMs` (integer, default 0)

`latestSelectedChoiceId`, `latestIsCorrect`, and `latestAnsweredAt` stay reserved for finalized answer state, written only when an answer is recorded: by `submitAnswer` in tutor mode and by finalization in exam mode. This was the design choice when exam drafts were added: adding explicit draft fields instead of redefining `latest*` kept summary and statistics semantics intact and avoided one field carrying two lifecycle meanings.

**Reader implication:** readers such as `GetNextQuestion`, `GetPracticeSessionReview`, and `GetIncompletePracticeSession` derive answered/unanswered state through `getEffectiveSelectedChoiceId` (`src/application/shared/practice-session-state.ts`). For an active exam it returns `draftSelectedChoiceId`, falling back to `latestSelectedChoiceId`; for every other session it returns `latestSelectedChoiceId`.

#### Finalization

Opening review from a question saves its draft. **Submit exam** always asks for confirmation. If the review fails to load, the learner can retry the read or confirm submission after a warning that unanswered scored questions count as incorrect. During submission, the review locks its question buttons and submit control. If submission fails, it shows the error and allows another attempt. After a lost response, a retry on the same page reuses the submission key. If a save, mark or submission reports that the exam has already ended, the page closes the question and review controls. **Try again** then reloads results without submitting again.

`src/application/use-cases/finalize-exam-answers.ts` grades the stored drafts, records omissions for unanswered items, ends the session and computes the summary in one transaction. A failed summary read inside the transaction rolls it back. A later failure to display results leaves the committed exam intact. Feedback and scores become visible after completion. The server applies the scoring exclusions in ADR-022.

#### Per-question time accumulation

Tutor and Quick Practice answers record `timeSpentSeconds = now - questionLoadedAt`, captured once on submit.

Exam questions use **stopwatch accumulation**, since a question can be visited several times. Two values per question live in client state:
- `cumulativeMs` (number) — total time spent across all visits
- `enteredAt` (timestamp, nullable) — when the current visit started

```text
On enter question:  enteredAt = Date.now()
On leave question:  cumulativeMs += (Date.now() - enteredAt); enteredAt = null
On draft save:      persist cumulativeMs as draftCumulativeMs alongside a new draft choice, if any
On finalize:        timeSpentSeconds = Math.floor(draftCumulativeMs / 1000)
```

Saved drafts never move backwards: a save older than the stored `draftSavedAt`, or carrying a smaller `cumulativeMs` than the stored `draftCumulativeMs`, is ignored, and finalization clamps the value to the draft limit. When this ignores a choice made here, the page says so, keeps it selected and can save it again (R40).

This handles revisits naturally: visit Q1 for 30s → jump to Q3 → come back to Q1 for 20s → Q1 total = 50s.

### Locking

- **Temporary.** You can revisit a question and change your answer. Choices lock during a save and at zero. You can edit again after a save finishes with time left or the server corrects an early zero.
- **Final.** Once the server grades the exam after submission or expiry, answers are final and feedback is available.

### Implementation note

The legacy pre-BS-055 behavior that differed from this contract (per-question submit in exam mode, locked answers, shifting action labels, no post-exam review stage) has now been retired by DEBT-321, DEBT-322, and BS-058. This section describes the shipped contract.

---

## 4. Quick Practice Contract

### Mental model

Lightweight, no-session question flow. Pointer choice → see feedback → get another question. Keyboard/AT choice → selected-uncommitted → Submit/Enter → see feedback.

### Flow

```text
Question displayed
  → Pointer activation on a choice submits immediately
  → Keyboard/AT radio selection chooses without submitting
  → User clicks Submit or presses Enter to commit the selected choice
  → Feedback appears immediately
  → Next button appears (or "Try again")
  → User clicks Next to get another question
```

### Contract rules

- Pointer activation preserves instant feedback; keyboard/AT selection never commits until Submit/Enter.
- Submit is visible only while a choice is selected but uncommitted.
- Next is gated behind feedback (not visible pre-submit). This is correct and safe.
- No session state, no persistence beyond the `attempts` table row.
- No navigator, no Previous.

### Current state

Quick Practice matches this contract. Next remains hidden before feedback.

---

## 5. Post-Session Flows

### Session summary

The summary shows answered and correct counts, accuracy over scored questions, duration, a breakdown and **New Session**. Available rows on a tutor summary link to question review. There is no separate **Review Answers** button for tutor sessions.

A successful exam submission opens post-exam review. **View Summary** opens the summary. Reopening an ended session goes directly to the summary.

### Summary ↔ Post-exam review re-entry loop

Both views stay at `/app/practice/[sessionId]`. **Review Answers** opens the first available question. An available breakdown row opens that question. If the requested item is missing, use the last available item viewed, then the first available item, then the first row. An untargeted review starts fresh. The cursor lasts only while the page stays open.

`enterPostExamReview()` fetches the completed questions and feedback. Re-entry reuses the in-memory payload or fetches it if missing. Only the latest request can update it.

The header shows the percentage and the number correct out of the scored items. The navigator shows results and each available item has inline feedback. There is no reattempt action. **View Summary** appears in the header and replaces **Next** on the last item. The bottom bar scrolls with the page and also offers **Previous** where applicable and a bookmark control for available items.

### Question review page (non-exam, standalone)

- Used primarily for History, Bookmarks, and Dashboard origins
- Also used by the fallback summary-link branch when `SessionSummaryView` is rendered without in-session re-entry callbacks
- The main `/app/practice/[sessionId]` exam results flow does **not** use this route; it stays in-session per DEBT-350
- Color-coded navigator (green = correct, red = incorrect, outline = unanswered)
- Full feedback content (explanation, clinical pearl, references)
- Bookmark action available (per BS-053)
- Navigation between questions in the session
- Exam-session review suppresses `Practice Again` / `Try Again`
- Non-exam review paths may still expose reattempt flows where the underlying attempt is not exam-owned

---

## 6. Shared Component Boundaries

Both modes share rendering components but must have separate action contracts. The following table defines the boundary:

| Component | Shared Across Modes | Mode-Specific Behavior |
|-----------|--------------------|-----------------------|
| `QuestionCard` | Yes — renders stem + choices | Threads pointer vs non-pointer choice origin and owns Enter-to-submit for selected-uncommitted Tutor/Quick choices; exam allows re-selection on revisit; tutor locks after submit |
| `ChoiceButton` | Yes — renders individual choice | Arms pointer activation on the label wrapper and consumes it on radio change; state variants differ (exam: selected/unselected only; tutor: selected/correct/incorrect) |
| `QuestionNavigator` | Exam only | N/A for tutor |
| `PracticeView` action bar | Shared document-flow placement + mode-specific button renderers | **Must branch explicitly.** Tutor/Quick: no Submit for pointer clicks; Submit appears only for selected-uncommitted non-pointer choices, then Next/End-session/Bookmark after feedback. Exam: Previous/Next-or-Review-&-Submit/Mark-for-review. Do not evolve as a single conditional matrix. |
| `PostExamReviewView` footer shell | Shared document-flow placement pattern | Keeps the post-exam sequential review controls at the end of the review content while the whole page scrolls naturally. |
| `question-flow-actions.ts` | Shared load logic | **Must branch on save.** Tutor: one-shot `submitAnswer`. Exam: draft-save on navigation boundary. |
| Review stage | Exam only | N/A for tutor |
| Feedback display | Shared rendering | Timing gated by mode (immediate vs deferred) |

---

## Related Documents

- [Practice Modes](./modes.md) — lifecycle, grading, concurrency (data layer)
- [Exam Answer Secrecy Policy](./exam-answer-secrecy.md) — when correctness/explanations are exposed
- BS-055 — full exam interaction analysis, decisions, and audit findings
- BS-064 — Tutor/Quick pointer-vs-keyboard answer modality decision
- [Bookmark Surface Policy](../../design-system/bookmark-surfaces.md) — where bookmark appears per surface
