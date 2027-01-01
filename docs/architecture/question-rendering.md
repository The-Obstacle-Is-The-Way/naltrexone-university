# Question Rendering Architecture

> **Type:** Current-Implementation Reference
> **Scope:** How questions are rendered, navigated, and state-managed across all viewing contexts in the current shipped implementation
> **Important:** [Interaction Contracts](../product/practice/interaction-contracts.md) remains the canonical click-by-click UI contract when surface details conflict.

---

## 1. Overview

Questions appear in **7 distinct viewing contexts** across the application (plus multiple “origin” variants on the question page). Each context shares the same core display components (`QuestionCard`, `ChoiceButton`, `Feedback`) but differs in navigation chrome, action bars, state management, and data sources.

This document describes the **current shipped behavior** and links to the interaction-contract SSOT for click-level details.

---

## 2. Viewing Contexts

| # | Context | Route Pattern | Entry Point |
|---|---------|---------------|-------------|
| A | **Tutor Mode** (active session) | `/app/practice/[sessionId]` | Practice landing → Start session (tutor) |
| B | **Exam Mode** (active session) | `/app/practice/[sessionId]` | Practice landing → Start session (exam) |
| C | **Exam Review Stage** (pre-submit review) | `/app/practice/[sessionId]` (same URL, different view) | Exam mode → click `Review & Submit` on the last question |
| D | **Post-Exam Review Stage** (post-submit, in-session) | `/app/practice/[sessionId]` (same URL, different view) | Exam Review Stage → `Submit exam` → confirm |
| E | **Ended Session Review** (post-session) | `/app/questions/[slug]?from=(summary|history)&mode=review&sessionId=...` | Session Summary → `Review Answers` / breakdown link, or History → Sessions tab → View breakdown → click question |
| F | **History Individual Review** (standalone) | `/app/questions/[slug]?from=history&mode=review` | History → Questions tab → Review |
| G | **Quick Practice** (ad-hoc, no session) | `/app/practice/quick` | Practice → Quick Practice |

Additional minor contexts (use same `/app/questions/[slug]` route):
- **Bookmarks Review:** `?from=bookmarks&mode=review`
- **Dashboard Review:** `?from=dashboard&mode=review&attemptId=...`
- **Practice-origin review contract:** `?from=practice&mode=review&sessionId=...` remains supported by `QuestionOrigin` and `getOriginUi()`, but current production callers do not emit it.

---

## 3. Component Map

### 3.1 Shared Components (Single Implementation)

These three components are the **core question UI**, shared across all contexts:

| Component | File | Purpose |
|-----------|------|---------|
| `QuestionCard` | `components/question/question-card.tsx` | Question stem + choice list |
| `ChoiceButton` | `components/question/choice-button.tsx` | Individual radio-style answer option |
| `Feedback` | `components/question/feedback.tsx` | Correct/incorrect banner + explanation + per-choice explanations |

**How context differences are handled — purely through props:**

| Prop | Tutor (active) | Exam (active) | Review (all) |
|------|---------------|---------------|--------------|
| `correctChoiceId` | Set after submit | `null` (hidden) | Set from attempt data |
| `disabled` | `false` until submitted (also `true` during pending/loading) | `false` while selecting a mutable draft (also `true` during pending/loading) | Locked while hydrated review state is showing, then re-enabled after `Try Again` / `Answer as new` resets local review state |
| `onSelectChoice` | Interactive | Interactive | Review pages become interactive only after the user enters a retry/new-answer path |

Feedback is conditionally derived by the parent before being passed into `QuestionSurfaceBody`:
- **Tutor active:** `feedbackResult = !isExamMode && hasBooleanCorrectness(props.submitResult) ? props.submitResult : null` (`app/(app)/app/practice/components/practice-view.tsx`)
- **Exam active:** Hidden (feedback deferred until review)
- **Review modes:** `questionSurfaceFeedback` in `app/(app)/app/questions/[slug]/question-page-client.tsx`. It is set when there is a result, or the answer to a question the session left unanswered, and no saved answer is loading

### 3.2 Navigator Components (Context-Specific)

| Component | File | Context | Navigation Method |
|-----------|------|---------|-------------------|
| `QuestionNavigator` | `app/(app)/app/practice/[sessionId]/components/exam-review-view.tsx` | Active session (tutor + exam) during **answering** | **Callback-based** (`onNavigateQuestion(questionId)`) |
| `ReviewQuestionNavigator` | `app/(app)/app/questions/[slug]/components/review-question-navigator.tsx` | Post-session review (History, Practice) | **Link-based** (`<Link href={toQuestionRoute(...)}>`) |

**Key difference:** `QuestionNavigator` uses callbacks to change question within the same SPA page state. `ReviewQuestionNavigator` uses Next.js `<Link>` navigation to route between separate question pages.

### 3.3 Sequential Navigation

| Implementation | File | Location |
|----------------|------|----------|
| Inline Previous/Next links | `app/(app)/app/questions/[slug]/question-page-client.tsx` | Bottom action bar (`data-testid="bottom-action-bar"`) |

Sequential navigation renders as inline `<Link>` elements in the question page bottom action bar. It only appears when `sessionNavigation` is non-null (requires `sessionId` in URL).

### 3.4 Action Bars (Document Flow, Context-Specific Buttons)

Keep action bars rendered inline per context in normal document flow. Do **not**
create a universal/shared action-bar shell here: active practice, exam review,
post-exam review, session summary, and question-page review all own different
button sets, so forcing them through one shared shell adds complexity without a
behavioral payoff.

| Context | File:Lines | Buttons |
|---------|-----------|---------|
| Practice answering UI (active sessions + quick practice) | `app/(app)/app/practice/components/practice-view.tsx` | Previous (session only), Submit (non-exam only), Next / Review & Submit (exam last question), Bookmark (non-exam only), Mark for review (exam only) |
| Exam Review Stage | `app/(app)/app/practice/[sessionId]/components/exam-review-view.tsx` | Submit exam (with AlertDialog confirmation) |
| Post-Exam Review Stage | `app/(app)/app/practice/[sessionId]/components/post-exam-review-view.tsx` | Previous, Next / Finish review, Bookmark |
| Session Summary | `app/(app)/app/practice/[sessionId]/components/session-summary-view.tsx` | Review Answers (exam only, when reviewable questions exist), New Session, View in History |
| Question page (all review origins) | `app/(app)/app/questions/[slug]/question-page-client.tsx` | Previous/Next (session review only), Submit (pre-answer), conditional Try Again / Practice Again (non-exam review of the current version only), Bookmark (review mode after bookmark hydration), Back link |

### 3.5 Back Links

Handled by `getOriginUi()` in `app/(app)/app/questions/[slug]/question-page-client.tsx`:

| Origin (`from=`) | `sessionId` present? | Back Label | Back Href |
|-------------------|---------------------|------------|-----------|
| `history` | Yes | "Back to History" | `historyHref` or `/app/history?tab=sessions` |
| `history` | No | "Back to History" | `historyHref` or `/app/history?tab=questions` |
| `summary` | Yes | "Back to Summary" | `/app/practice/{sessionId}` |
| `summary` | No | "Back to Practice" | `/app/practice` |
| `practice` | Yes | "Back to Session" | `/app/practice/{sessionId}` |
| `practice` | No | "Back to Practice" | `/app/practice` |
| `bookmarks` | — | "Back to Bookmarks" | `/app/bookmarks` |
| default | — | "Back to Dashboard" | `/app/dashboard` |

**Where the link sits.** Every origin but History shows it beside the page heading, and again in the bottom bar once the page has an answer or session navigation. History shows it in one place, the bottom bar. A review hides that bar until its saved answer has loaded. When an error leaves the bar hidden, History's link moves beside the heading, so the page keeps its exit, and it stays there through **Retry load** until the question is back. While a review first loads, History shows none. An error after **Practice Again** or **Answer as new** leaves the bar, and the link, in place (BUG-393).

`historyHref` is validated by `parseHistoryHref()` (`app/(app)/app/questions/[slug]/question-page-client.tsx`) to prevent open-redirect attacks — only `/app/history?tab=sessions|questions` URLs are allowed.

---

## 4. Context-by-Context Deep Dive

### Context A: Tutor Mode (Active Session)

```
Route:     /app/practice/[sessionId]
Server:    app/(app)/app/practice/[sessionId]/page.tsx
Client:    app/(app)/app/practice/[sessionId]/practice-session-page-client.tsx → PracticeSessionPageView → PracticeView
Page model: app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model.ts
State core: app/(app)/app/practice/shared/use-question-flow-core.ts
```

**Component hierarchy:**
```
PracticeSessionPage (server)
  └─ PracticeSessionPageClient
       └─ PracticeSessionPageView
            ├─ QuestionNavigator (if navigator data loaded; tutor + exam)
            └─ PracticeView
                 ├─ Header: "Tutor Session" / "Question X of Y — Explanations shown after each answer."
                 ├─ End session button (top-right)
                 ├─ QuestionCard (shared)
                 ├─ Feedback (shared) — shown immediately after submit
                 └─ Action bar: [← Previous] [Submit] [Next] [Bookmark]
```

**State management:**
- `question: NextQuestion | null` — current question from server
- `selectedChoiceId: string | null` — user's current selection
- `isAnswered: boolean` — whether answer is locked
- `submitResult: SubmitAnswerOutput | null` — correctness + explanation data
- `sessionInfo: { mode, index, total, isMarkedForReview, latestSelectedChoiceId, latestIsCorrect }`

**Data flow for "Next":**
1. User clicks "Next"
2. `onNextQuestion()` → `loadNextQuestion()` (`app/(app)/app/practice/[sessionId]/practice-session-page-logic.ts`, which calls `runLoadQuestionFlow()` in `app/(app)/app/practice/shared/question-flow-actions.ts`)
3. Clear the selection and previous submission.
4. `getSessionQuestion` returns a question, `all-answered` or `over`. A fully answered tutor session offers **End session**. An ended session loads results.
5. For a question, `setLoadState({ status: 'ready' })` triggers `syncQuestionStateFromDraftOrSession()`
6. Sync restores `selectedChoiceId` and `isAnswered` from `session.latestSelectedChoiceId`
7. In tutor sessions with prior answers, sync restores `submitResult` from `session.previousSubmission` (`app/(app)/app/practice/shared/use-question-flow-core.ts`)

### Context B: Exam Mode (Active Session)

Same component tree as Tutor, differentiated by `sessionInfo.mode === 'exam'`:

**Differences from Tutor:**
- `correctChoiceId` forced to `null` (`PracticeView` in `app/(app)/app/practice/components/practice-view.tsx`) — no green/red highlighting during exam
- Feedback hidden: `feedbackResult` is gated behind `!isExamMode` (`PracticeView`, same file)
- No per-question `Submit` button. The active exam footer (`ExamActionBar`) is `[Next]` on the first question, `[Previous] [Next]` on middle questions, `[Previous] [Review & Submit]` on the last question, and `[Review & Submit]` alone in a one-question exam.
- Draft answer state is persisted on navigation boundaries and when entering the review stage
- "Mark for review" button in the question header rail (`data-testid="question-header-actions"` in `app/(app)/app/practice/components/practice-view.tsx`)
- Last exam question swaps the bottom-bar label to `Review & Submit`; that click saves any pending draft and enters the exam review stage
- QuestionNavigator does **not** reveal correctness in exam mode (answered buttons are labeled "Answered", not "Correct/Incorrect")

### Context C: Exam Review Stage

When the user clicks `Review & Submit` on the last question, `PracticeSessionPageView` loads review data and switches to `ExamReviewView`:

```text
PracticeSessionPageView (app/(app)/app/practice/[sessionId]/components/practice-session-page-view.tsx — if (review) → ExamReviewView)
  └─ ExamReviewView
       ├─ Header: "Review & Submit"
       ├─ Stats cards: Answered / Unanswered / Marked
       ├─ Question list (each row: stem preview + "Open question" button)
       └─ Action bar: [Submit exam] (with AlertDialog confirmation)
```

**Navigation model:** This is a **checklist UI**, not sequential. "Open question" buttons call `onOpenReviewQuestion(questionId)` which navigates the session runner back to that question (re-entering PracticeView for that question). There is no "Previous/Next" here.

### Context D: Post-Exam Review Stage

Immediately after `Submit exam` finalizes an exam, the session runner stays on `/app/practice/[sessionId]` and switches to an inline review surface:

```
PracticeSessionPageView
  └─ PostExamReviewView
       ├─ Score banner: "Score: 60% (3/5)"
       ├─ QuestionNavigator (mode="review", correctness-colored)
       ├─ QuestionCard (shared)
       ├─ Feedback (shared)
       ├─ Top-right: [View Summary]
       └─ Bottom bar: [Previous] [Next / Finish review] [Bookmark]
```

**Navigation model:** This is a sequential in-session review. It is ephemeral: if the user reloads or reopens a completed session URL later, the page boots to the terminal Summary instead of recreating this stage.

**Notable contract:** No `Try Again` / `Practice Again` action exists here.

### Context E: Ended Session Review (History / Session Summary Entry)

```
Entry:     /app/history?tab=sessions → "View breakdown" → click question link
           or Session Summary → "Review Answers" / breakdown link
Route:     /app/questions/[slug]?from=(summary|history)&mode=review&sessionId={uuid}&historyHref={encoded}
Server:    app/(app)/app/questions/[slug]/page.tsx
Client:    app/(app)/app/questions/[slug]/question-page-client.tsx → QuestionView
Page model: app/(app)/app/questions/[slug]/hooks/use-question-page-model.ts
```

**Component hierarchy:**
```
QuestionPage (server)
  └─ QuestionPageClient
       └─ QuestionView
            ├─ Header: "Question" / origin-specific review subtitle
            ├─ ReviewQuestionNavigator (color-coded grid)
            ├─ Session progress label ("Question X of Y")
            ├─ QuestionCard (shared)
            ├─ Feedback (shared) — shown when `submitResult` exists
            └─ Action bar:
                 - [← Previous] / [Next →] when session navigation neighbors exist
                 - Non-exam hydrated review question: [Try Again]/[Practice Again] (+ [Submit] after reset)
                 - Exam-session hydrated review question: reattempt suppressed
                 - `session_unanswered` reveal: [Try Again] (then [Submit] after reset)
                 - `hydration_error`: explicit fallback card [Retry load] / [Answer as new]
                 - Version since replaced: no retry or [Submit]; the update notice and the fallback card link to the current version
                 - Hydrated review question: [Bookmark] after bookmark lookup resolves
                 - Back link matches origin (`Back to Summary` or `Back to History`); §3.5 says where it sits
```

**State management:**
- `useQuestionPageModel` loads question via `getQuestionBySlug()`
- The question's load and the submit keep separate statuses, which the page shows as one. The reviewed answer loads only when the question does, so a submit never brings it back
- When `mode=review`, calls `loadPreviousAttempt()` for the address's session or attempt, or else for the attempt the question was read for (`review.attemptId`). With none of them the learner has no answer to show, and the page asks for nothing. An older release, as after a rollback, names no attempt, and the page then asks for the latest. It classifies one of four hydration outcomes:
  - `attempt`
  - `session_unanswered`
  - `no_prior_attempt`
  - `hydration_error`
- Each review has its own state, by mode, session and attempt, because Next.js keeps one page per question whatever the rest of its address (BUG-401)
- Session navigation loaded via `getPracticeSessionReview({ sessionId })`, once for each question, because Next.js gives each question its own page
- Next.js sends the page's reads one at a time, so the saved answer is asked for before the bookmark and the rating
- Inline retry in this context submits standalone attempts with provenance (`retryOrigin=session_review`) when the review source is allowed to reattempt
- Retry marker (`wasRetried`) is kept in memory outside the page, until the app is loaded again (BUG-408)
- Navigation is URL-driven (`<Link>` elements) — fully supports browser back/forward

### Context F: History Individual Review

Same route and component tree as Context E, but **without `sessionId`**:

```
Entry:     /app/history?tab=questions → "Review" button
Route:     /app/questions/[slug]?from=history&mode=review&historyHref={encoded}
```

**Key differences from Context D:**
- `sessionNavigation` is `null` (no sessionId → no sibling questions)
- `ReviewQuestionNavigator` NOT rendered: `app/(app)/app/questions/[slug]/question-page-client.tsx` shows it only when `props.sessionNavigation` is set
- No sequential navigation (no `sessionId` → no sibling questions)
- Action flow: hydrated attempts show [Try Again], which unlocks [Submit] for a new standalone attempt; hydration errors require explicit [Answer as new]. A version since replaced offers neither, and links to the current version
- Review-mode bookmark action appears once bookmark hydration resolves

### Context G: Quick Practice (Ad-hoc, No Session)

```
Route:     /app/practice/quick
Server:    app/(app)/app/practice/quick/page.tsx
Client:    app/(app)/app/practice/quick/quick-practice-client.tsx → PracticeView
Page model: app/(app)/app/practice/hooks/use-practice-question-flow.ts
State core: app/(app)/app/practice/shared/use-question-flow-core.ts
```

**Component hierarchy:**
```
QuickPracticePage (server)
  └─ QuickPracticeClient
       └─ PracticeView
            ├─ Header: "Quick Practice"
            ├─ Top-right link: "Back to Practice"
            ├─ QuestionCard (shared)
            ├─ Feedback (shared) — shown immediately after submit
            └─ Action bar: [Submit] [Next] [Bookmark]
```

---

## 5. Comparison Matrix

### 5.1 Feature Presence

On a version since replaced, E and F offer no retry or [Submit]. They link to the current version.

| Feature | A: Tutor | B: Exam | C: Exam Review | D: Post-Exam Review | E: Session Review | F: Individual Review | G: Quick Practice |
|---------|:--------:|:-------:|:--------------:|:-------------------:|:-----------------:|:--------------------:|:----------------:|
| QuestionCard | Yes | Yes | No (list view) | Yes | Yes | Yes | Yes |
| Feedback (explanation) | Immediate | Hidden | No | Immediate after finalization | Hydrated attempt/reveal | Hydrated attempt | Immediate |
| Can submit answer | Yes | No | No | No | Sometimes (non-exam retry paths only) | Yes (after Try Again or explicit fallback) | Yes |
| Can reattempt | No | No | No | No | Sometimes (non-exam session review only) | Yes (`attempt`) | No |
| Next Question button | Yes | Yes | No | Yes | No | No | Yes |
| Previous Question button | Yes (session-only) | Yes (session-only) | No | Yes | Yes (← Previous link) | No | No |
| Question Navigator grid | Yes | Yes | No (inline list) | Yes (color-coded) | Yes (color-coded) | No | No |
| Sequential nav (X of Y) | In description | In description | No | Yes | Yes (inline row) | No | No |
| Mark for review | No | Yes | View only | No | No | No | No |
| Bookmark button | Yes | No | No | Yes | Yes (after review bookmark hydration) | Yes (after review bookmark hydration) | Yes |
| Top-right control | End session | None | None | View Summary | Origin-specific back link | None; the Back link when an error hides the bottom bar ([§3.5](#35-back-links)) | Back to Practice |

Dashboard and bookmarks standalone review variants reuse the same question-page state machine as Context E, but always keep their origin-specific top-right back link ([§3.5](#35-back-links)).

### 5.2 State Persistence

| Aspect | Active Practice | Session Review | Individual Review |
|--------|:--------------:|:--------------:|:-----------------:|
| Answer selection restored on revisit | Full | Full (answered questions) | Full |
| Correct/incorrect highlighting | Preserved in tutor mode (hidden by design in exam mode) | Preserved | Preserved |
| Explanation visible on revisit | Preserved in tutor mode (hidden by design in exam mode) | Preserved | Preserved |
| Data source for restoration | `session.previousSubmission` + `session.latestSelectedChoiceId` | `getPreviousAttempt()` | `getPreviousAttempt()` |

---

## 6. Resolved: Tutor Mode State Persistence on Revisit

This behavior is resolved by SPEC-030 implementation.

- `NextQuestion` now includes optional `session.previousSubmission`, hydrated for answered tutor-session questions (`src/application/use-cases/get-next-question.ts`)
- `useQuestionFlowCore` restores `submitResult` from `previousSubmission` during question sync (`app/(app)/app/practice/shared/use-question-flow-core.ts`)
- Result: tutor-mode revisit preserves selected answer, correctness highlighting, and explanation

---

## 7. Navigation Architecture

### 7.1 Design Decisions

| Decision | Rationale | Source |
|----------|-----------|--------|
| Previous in active practice is session-scoped | Active session pages can render Previous via `onPreviousQuestion`; quick practice (no session ordering) has no Previous | Implementation (`PracticeView`) |
| Session context required for sequential nav | URL-driven: no sessionId = no sibling questions | SPEC-027 |
| Navigator grid above sequential nav | Hierarchy: random-access (grid) → linear (prev/next) → content | SPEC-028 |
| `historyHref` preservation | Carry pagination + filters through review navigation | DEBT-217 |
| Questions tab has no sequential nav | Question-level view, not session-level | SPEC-027 |

### 7.2 URL Parameters

| Param | Contexts | Purpose |
|-------|----------|---------|
| `from` | All question page contexts | Determines back link target (`history`, `practice`, `bookmarks`, `dashboard`) |
| `mode=review` | Review contexts | Enables review hydration semantics (`attempt` / `session_unanswered` / `no_prior_attempt` / `hydration_error`) |
| `sessionId` | Session-based contexts | Enables navigator grid + sequential nav |
| `historyHref` | History-based contexts | Preserves history page pagination/filter state |
| `attemptId` | Dashboard review | Specific attempt to load (attempt identity) |

`from=practice` remains part of the route contract, but current production callers use `from=summary` for summary-launched review and `from=history` for History session entry points.

### 7.3 Two Navigator Implementations

The codebase has two navigators that look similar but serve different contexts:

| Aspect | `QuestionNavigator` (exam-review-view.tsx) | `ReviewQuestionNavigator` (review-question-navigator.tsx) |
|--------|-------------------------------------------|---------------------------------------------------------|
| Renders in | Active session page | Standalone question page |
| Navigation | `onNavigateQuestion(questionId)` callback | `<Link href={toQuestionRoute(...)}>` routing |
| Color coding | default/secondary/outline in active exam; success/destructive/outline in post-exam review | success/destructive/outline (correctness) |
| Mark-for-review indicator | Red dot overlay in active exam; none in post-exam review | Not applicable |
| `aria-label` format | "Question N: Current, Marked for review, (Correct/Incorrect/Answered/Unanswered)" | "Question N: Correct/Incorrect/Unanswered, Current" |

---

## 8. State Management Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                    ACTIVE PRACTICE SESSION                          │
│                                                                     │
│  use-practice-session-page-model.ts                           │
│    └─ use-question-flow-core.ts (shared state)                     │
│         ├─ question: NextQuestion | null                            │
│         ├─ selectedChoiceId: string | null                          │
│         ├─ isAnswered: boolean                                      │
│         ├─ submitResult: SubmitAnswerOutput | null                  │
│         ├─ loadState: LoadState                                     │
│         └─ canSubmit: boolean                                       │
│                                                                     │
│  On "Next":                                                         │
│    question-flow-actions.ts:                                        │
│      setSelectedChoiceId(null)  ──► cleared before fetch            │
│      setSubmitResult(null)      ──► cleared before fetch            │
│    Server: getSessionQuestion() → question, all-answered or over    │
│      (includes session.previousSubmission in tutor when answered)    │
│    use-question-flow-core.ts syncQuestionStateFromDraftOrSession():  │
│      setSelectedChoiceId(latestSelectedChoiceId)  ──► restored      │
│      setIsAnswered(true)                          ──► restored      │
│      setSubmitResult(previousSubmission payload)    ──► restored    │
│      (exam mode intentionally hides feedback until review)           │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│                    QUESTION REVIEW PAGE                              │
│                                                                     │
│  hooks/use-question-page-model.ts                              │
│    On mount (mode=review):                                          │
│      1. getQuestionBySlug() → question data, reviewed attempt ID    │
│      2. loadPreviousAttempt(that attempt) → one of 4 outcomes:      │
│         ├─ attempt              ──► selectedChoiceId + submitResult │
│         ├─ session_unanswered   ──► reveal + Try Again path         │
│         ├─ no_prior_attempt     ──► fresh submit path               │
│         └─ hydration_error      ──► explicit fallback UI            │
│                                                                     │
│  On sequential nav (← Previous / Next →):                           │
│    Bottom action bar links (<Link>) → new page load → fresh fetch  │
│    All state restored from server on each page load.                │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 9. File Index

### Pages & Route Handlers

| File | Role |
|------|------|
| `app/(app)/app/practice/[sessionId]/page.tsx` | Server component: passes sessionId to client |
| `app/(app)/app/practice/[sessionId]/practice-session-page-client.tsx` | Client entry for practice session |
| `app/(app)/app/practice/quick/page.tsx` | Server component: quick practice |
| `app/(app)/app/practice/quick/quick-practice-client.tsx` | Client entry for quick practice |
| `app/(app)/app/questions/[slug]/page.tsx` | Server component: passes slug + search params to client |
| `app/(app)/app/questions/[slug]/question-page-client.tsx` | Client entry for question review + QuestionView (includes inline bottom-bar sequential nav links) |
| `app/(app)/app/history/page.tsx` | Server component: history page |
| `app/(app)/app/history/history-page-client.tsx` | Client entry for history tabs |

### View Components

| File | Component | Used By |
|------|-----------|---------|
| `app/(app)/app/practice/[sessionId]/components/practice-session-page-view.tsx` | `PracticeSessionPageView` | Practice session client |
| `app/(app)/app/practice/components/practice-view.tsx` | `PracticeView` | Active answering (sessions + quick practice) |
| `app/(app)/app/practice/[sessionId]/components/exam-review-view.tsx` | `ExamReviewView`, `QuestionNavigator` | Exam review stage + active-session navigator grid |
| `app/(app)/app/practice/[sessionId]/components/post-exam-review-view.tsx` | `PostExamReviewView` | In-session post-exam review stage |
| `app/(app)/app/practice/[sessionId]/components/session-summary-view.tsx` | `SessionSummaryView` | Post-session summary |
| `app/(app)/app/questions/[slug]/components/review-question-navigator.tsx` | `ReviewQuestionNavigator` | Session-based question review |
| `app/(app)/app/history/components/history-sessions-tab.tsx` | `HistorySessionsTab` | History sessions list |
| `app/(app)/app/history/components/history-questions-tab.tsx` | `HistoryQuestionsTab` | History questions list |
| `app/(app)/app/shared/components/session-breakdown-list.tsx` | `SessionBreakdownList` | Session summary + history breakdown |

### Shared UI Components

| File | Component | Purpose |
|------|-----------|---------|
| `components/question/question-card.tsx` | `QuestionCard` | Question stem + choice list (all contexts) |
| `components/question/choice-button.tsx` | `ChoiceButton` | Individual answer choice (all contexts) |
| `components/question/feedback.tsx` | `Feedback` | Correct/incorrect + explanation (all contexts) |
| `components/error-card.tsx` | `ErrorCard` | Error display (all contexts) |

### Hooks & State Management

| File | Hook/Function | Role |
|------|---------------|------|
| `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model.ts` | `usePracticeSessionPageModel` | Master page model for practice session |
| `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-review-stage.ts` | `usePracticeSessionReviewStage` | Review stage + post-exam review state machine |
| `app/(app)/app/practice/shared/use-question-flow-core.ts` | `useQuestionFlowCore` | Shared question state (selection, submission, loading) |
| `app/(app)/app/practice/shared/question-flow-actions.ts` | `runLoadQuestionFlow`, `runSubmitAnswerFlow` | Async action flows with timeout |
| `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow.ts` | `usePracticeSessionQuestionFlow` | Session-specific question flow (next, navigate, submit) |
| `app/(app)/app/practice/[sessionId]/practice-session-page-logic.ts` | `loadNextQuestion`, `createLoadNextQuestionAction`, `submitAnswerForQuestion`, `endSession`, `createNavigatorEffect`, `createSummaryReviewEffect` | Session runner async flows + review/navigator wiring |
| `app/(app)/app/practice/hooks/use-practice-question-flow.ts` | `usePracticeQuestionFlow` | Quick practice/ad-hoc question flow (filters-based) |
| `app/(app)/app/practice/practice-page-logic.ts` | `loadNextQuestion`, `submitAnswerForQuestion` | Quick practice async flows (filters-based) |
| `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-mark-for-review.ts` | `usePracticeSessionMarkForReview` | Mark-for-review toggle (exam only) |
| `app/(app)/app/practice/hooks/use-practice-question-bookmarks.ts` | `usePracticeQuestionBookmarks` | Bookmark toggle + status |
| `app/(app)/app/questions/[slug]/hooks/use-question-page-model.ts` | `useQuestionPageModel` | Master page model for question page |
| `app/(app)/app/questions/[slug]/question-page-logic.ts` | `loadPreviousAttempt` | Pure logic for question page (previous attempt hydration) |

### Route Utilities

| File | Export | Purpose |
|------|--------|---------|
| `lib/routes.ts` | `toQuestionRoute()`, `toPracticeSessionRoute()` | Build URLs with search params |
| `lib/routes.ts` | `ROUTES` constant | All app route paths |

---

## 10. Follow-Up Debt

### 10.1 Resolved in This Slice

**Status:** Resolved in SPEC-030.
**Implementation:** Tutor revisit state restores from `session.previousSubmission` in `NextQuestion`, hydrated into `submitResult` by `useQuestionFlowCore`.

### 10.2 Document-Flow Footer Shell (Current)

DEBT-360 temporarily introduced a shared sticky footer shell for `PracticeView` and `PostExamReviewView`, but DEBT-363 removed that primitive after the bounded scroll model proved too constraining.

- `PracticeView` now renders its action bar directly in normal document flow at the end of the question content stack
- `PostExamReviewView` now renders its sequential review controls directly in normal document flow at the end of the review content stack
- `app/(app)/app/practice/components/sticky-action-bar.tsx` was deleted because it no longer had any consumers
- `AppLayoutShell` remains unchanged; whole-page scroll already works under the existing shell for these stages
- The button sets remain intentionally context-specific inside each caller

The remaining inline action bars on the question-review route are still separate because their button matrix and navigation model differ from the active practice/post-exam surfaces.

### 10.3 Navigator Convergence

`QuestionNavigator` (active session) and `ReviewQuestionNavigator` (question page review) have similar visual layouts but different data sources and navigation methods. A shared base component with pluggable navigation (callback vs link) could reduce duplication, but the current approach is clear and well-tested.

### 10.4 Retry Observability and Persistence Policy

- Structured telemetry is implemented for:
  - retry submissions (`retry_submitted`)
  - review hydration outcomes (`review_hydration_outcome`)
  - mixed-id normalization (`review_identifier_normalized`)
- The session-review retry marker is not stored on the server, by product decision (DEBT-266). It lasts until the app is loaded again in that tab.

### 10.5 Previous-Attempt Identifier Contract

- `GetPreviousAttempt` now rejects mixed `attemptId + sessionId` at controller and use-case layers.
- Route/client normalization remains in place as defense-in-depth.

---

## 11. Related Documentation

| Document | Relevance |
|----------|-----------|
| [Frontend Layer](./practice-engine.md#the-frontend-layer) | Routes, hook architecture, data flow |
| [Practice Modes](../product/practice/modes.md) | Tutor vs Exam behavior differences |
| [Exam Answer Secrecy Policy](../product/practice/exam-answer-secrecy.md) | Canonical correctness/explanation exposure timing contract |
| [Retry Logic](../product/practice/retries.md) | Retry/reattempt SSOT including provenance, hydration states, and inline session-review retry contract |
| [Frontend Standards](../design-system/standards.md) | Component inventory (Appendix) |
| SPEC-027 | Session review navigation (implemented) |
| SPEC-028 Status Filter | Status filter segmented control (implemented) |
| SPEC-028 Review Navigator | Review question navigator (implemented) |
| DEBT-217 | History back link state preservation |
| DEBT-265 | Retry lineage and inline session-review retry implementation contract |
| DEBT-266 | Retry observability + marker-persistence policy (resolved) |
| DEBT-267 | Mixed `attemptId + sessionId` contract hardening (resolved) |
