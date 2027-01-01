// WHY large-file: this module keeps question-page async actions, timeout handling, and user-facing error mapping in one route-local orchestration seam.

import { isResultNotScored } from '@/app/(app)/app/shared/components/review-navigator-utils';
import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import {
  mintRequestKey,
  resolveRequestKey,
} from '@/app/(app)/app/shared/idempotency-request-key';
import type { AsyncLoadState } from '@/app/(app)/app/shared/load-state';
import {
  type SubmitAnswerRequestToken,
  submitAnswerRequestFingerprint,
} from '@/app/(app)/app/shared/submit-answer-request-key';
import {
  STANDARD_MUTATION_TIMEOUT_MS,
  STANDARD_READ_TIMEOUT_MS,
} from '@/app/(app)/app/shared/timeout-tiers';
import { runTransitionedAsyncAction } from '@/app/(app)/app/shared/transitioned-async-action';
import { reportClientError } from '@/lib/report-client-error';
import type { QuestionMode, QuestionOrigin } from '@/lib/routes';
import { withTimeout } from '@/lib/with-timeout';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import {
  IdempotentActionNames,
  rotateIdempotencyKeyAfterDeterminateError,
} from '@/src/adapters/controllers/shared/idempotency-error-policy';
import type {
  AvailablePracticeSessionReviewRow,
  PracticeSessionReviewRow,
} from '@/src/application/use-cases/get-practice-session-review';
import type { GetPreviousAttemptOutput } from '@/src/application/use-cases/get-previous-attempt';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import type { AttemptRetryOrigin } from '@/src/domain/entities';
import { MS_PER_SECOND } from '@/src/domain/services';

const QUESTION_LOAD_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;
const ANSWER_SUBMIT_TIMEOUT_MS = STANDARD_MUTATION_TIMEOUT_MS;
const PREVIOUS_ATTEMPT_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;

export type LoadState = AsyncLoadState;

export type QuestionPageSubmitResult = SubmitAnswerOutput & {
  isOmitted?: boolean;
};

/**
 * The answer on the page, with the reviewed session it belongs to: as its own
 * answer, or as a retry from its review. An independent answer has none, and
 * the server refuses feedback that names a session with it (BUG-415).
 */
export type QuestionPageAnswer = QuestionPageSubmitResult & {
  sessionId: string | null;
};

export type SessionNavigation = {
  questions: ReadonlyArray<{
    slug: string;
    order: number;
    isCorrect: boolean | null;
    /** No score counts the result (DEBT-498): it is named, not graded. */
    notScored: boolean;
    wasRetried?: boolean;
  }>;
  currentIndex: number;
  sessionId?: string | undefined;
  from: QuestionOrigin;
  historySequence?: readonly string[] | null | undefined;
};

export type SessionUnansweredReveal = {
  sessionMode: 'tutor' | 'exam' | null;
  correctChoiceId: string;
  explanationMd: string | null;
  referenceMd: string | null;
  choiceExplanations: SubmitAnswerOutput['choiceExplanations'];
};

export type ReviewHydrationState =
  'attempt' | 'session_unanswered' | 'no_prior_attempt' | 'hydration_error';

export type RetryProvenance = {
  retryOfAttemptId: string | null;
  retryOrigin: AttemptRetryOrigin;
  retrySessionId: string | null;
};

// A review names the learner's answer by its session or its attempt, and a
// session wins. An edited address can carry an empty ID, which names nothing.
export function normalizeReviewIdentifiers(input: {
  mode?: QuestionMode | null | undefined;
  sessionId?: string | undefined;
  attemptId?: string | undefined;
}): {
  sessionId?: string | undefined;
  attemptId?: string | undefined;
  normalized: boolean;
} {
  const sessionId = input.sessionId || undefined;
  const attemptId = input.attemptId || undefined;

  if (input.mode === 'review' && sessionId && attemptId) {
    return { sessionId, attemptId: undefined, normalized: true };
  }

  return { sessionId, attemptId, normalized: false };
}

export function canSubmitQuestionAnswer(input: {
  loadState: LoadState;
  question: GetQuestionBySlugOutput | null;
  selectedChoiceId: string | null;
  submitResult: SubmitAnswerOutput | null;
  mode?: QuestionMode | null | undefined;
  sessionId?: string | undefined;
}): boolean {
  if (input.loadState.status === 'loading') return false;
  if (!input.question) return false;
  if (!input.selectedChoiceId) return false;
  if (input.submitResult) return false;
  return true;
}

// ADR-021: a review names the learner's own answer (its attempt or session,
// or neither for their latest attempt), so the page shows that revision and a
// withdrawn question stays reviewable by its learner.
export type QuestionReviewContext = { attemptId?: string; sessionId?: string };

export async function loadQuestion(input: {
  slug: string;
  review?: QuestionReviewContext | undefined;
  getQuestionBySlugFn: (
    input: unknown,
  ) => Promise<ActionResult<GetQuestionBySlugOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: QuestionPageAnswer | null) => void;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  setQuestionLoadedAt: (loadedAtMs: number | null) => void;
  setQuestion: (question: GetQuestionBySlugOutput | null) => void;
  setSessionUnansweredReveal?:
    | ((reveal: SessionUnansweredReveal | null) => void)
    | undefined;
  isMounted?: (() => boolean) | undefined;
  isStale?: (() => boolean) | undefined;
}): Promise<void> {
  const isMounted = input.isMounted ?? (() => true);
  const isStale = input.isStale ?? (() => false);

  input.setLoadState({ status: 'loading' });
  input.setSelectedChoiceId(null);
  input.setSubmitResult(null);
  input.setSubmitRequestToken(null);
  input.setQuestionLoadedAt(null);
  input.setSessionUnansweredReveal?.(null);

  let res: ActionResult<GetQuestionBySlugOutput>;
  try {
    res = await withTimeout(
      input.getQuestionBySlugFn({
        slug: input.slug,
        ...(input.review ? { review: input.review } : {}),
      }),
      QUESTION_LOAD_TIMEOUT_MS,
    );
  } catch (error) {
    if (!isMounted() || isStale()) return;

    reportClientError(error, {
      component: 'QuestionPageLogic',
      action: 'loadQuestion',
    });
    input.setLoadState({
      status: 'error',
      message: getThrownErrorMessage(error),
    });
    input.setQuestion(null);
    return;
  }
  if (!isMounted() || isStale()) return;

  if (!res.ok) {
    input.setLoadState({
      status: 'error',
      message: getActionResultErrorMessage(res),
    });
    input.setQuestion(null);
    return;
  }

  input.setQuestion(res.data);
  input.setQuestionLoadedAt(input.nowMs());
  input.setSubmitRequestToken(null);
  input.setLoadState({ status: 'ready' });
}

export function createLoadQuestionAction(input: {
  slug: string;
  review?: QuestionReviewContext | undefined;
  startTransition: (fn: () => void) => void;
  getQuestionBySlugFn: (
    input: unknown,
  ) => Promise<ActionResult<GetQuestionBySlugOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: QuestionPageAnswer | null) => void;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  setQuestionLoadedAt: (loadedAtMs: number | null) => void;
  setQuestion: (question: GetQuestionBySlugOutput | null) => void;
  setSessionUnansweredReveal?:
    | ((reveal: SessionUnansweredReveal | null) => void)
    | undefined;
  isMounted?: (() => boolean) | undefined;
  isStale?: (() => boolean) | undefined;
}): () => void {
  return () => {
    input.startTransition(() => {
      void loadQuestion(input);
    });
  };
}

export async function submitSelectedAnswer(input: {
  question: GetQuestionBySlugOutput | null;
  selectedChoiceId: string | null;
  mode?: QuestionMode | null | undefined;
  sessionId?: string | undefined;
  questionLoadedAtMs: number | null;
  submitRequestToken: SubmitAnswerRequestToken | null;
  createIdempotencyKey: () => string;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  retryProvenance?: RetryProvenance | null | undefined;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSubmitResult: (result: QuestionPageAnswer | null) => void;
  onSuccess?: ((result: SubmitAnswerOutput) => void) | undefined;
  isMounted?: (() => boolean) | undefined;
  isStale?: (() => boolean) | undefined;
}): Promise<void> {
  if (!input.question) return;
  if (!input.selectedChoiceId) return;

  const isMounted = input.isMounted ?? (() => true);
  const isStale = input.isStale ?? (() => false);

  input.setLoadState({ status: 'loading' });

  const timeSpentSeconds =
    input.questionLoadedAtMs === null
      ? 0
      : Math.max(
          0,
          Math.floor(
            (input.nowMs() - input.questionLoadedAtMs) / MS_PER_SECOND,
          ),
        );

  const fingerprint = submitAnswerRequestFingerprint({
    questionId: input.question.questionId,
    selectedChoiceId: input.selectedChoiceId,
    sessionId: input.sessionId ?? null,
    retryProvenance: input.retryProvenance ?? null,
  });
  const requestIdempotencyKey = resolveRequestKey(
    input.submitRequestToken,
    fingerprint,
    input.createIdempotencyKey,
    input.setSubmitRequestToken,
  );

  let res: ActionResult<SubmitAnswerOutput>;
  const submitInput: {
    questionId: string;
    choiceId: string;
    idempotencyKey?: string;
    timeSpentSeconds: number;
    retryOfAttemptId?: string;
    retryOrigin?: AttemptRetryOrigin;
    retrySessionId?: string;
  } = {
    questionId: input.question.questionId,
    choiceId: input.selectedChoiceId,
    timeSpentSeconds,
    ...(requestIdempotencyKey !== undefined
      ? { idempotencyKey: requestIdempotencyKey }
      : {}),
  };

  if (input.retryProvenance) {
    submitInput.retryOrigin = input.retryProvenance.retryOrigin;
    if (input.retryProvenance.retryOfAttemptId !== null) {
      submitInput.retryOfAttemptId = input.retryProvenance.retryOfAttemptId;
    }
    if (input.retryProvenance.retrySessionId !== null) {
      submitInput.retrySessionId = input.retryProvenance.retrySessionId;
    }
  }

  try {
    res = await withTimeout(
      input.submitAnswerFn(submitInput),
      ANSWER_SUBMIT_TIMEOUT_MS,
    );
  } catch (error) {
    if (!isMounted() || isStale()) return;

    reportClientError(error, {
      component: 'QuestionPageLogic',
      action: 'submitSelectedAnswer',
    });
    input.setLoadState({
      status: 'error',
      message: getThrownErrorMessage(error),
    });
    return;
  }
  if (!isMounted() || isStale()) return;

  if (!res.ok) {
    rotateIdempotencyKeyAfterDeterminateError(
      IdempotentActionNames.SubmitAnswer,
      res.error,
      () => {
        mintRequestKey(
          input.createIdempotencyKey,
          fingerprint,
          input.setSubmitRequestToken,
        );
      },
    );
    input.setLoadState({
      status: 'error',
      message: getActionResultErrorMessage(res),
    });
    return;
  }

  input.setSubmitRequestToken(null);
  input.setSubmitResult({
    ...res.data,
    sessionId: input.retryProvenance?.retrySessionId ?? null,
  });
  input.onSuccess?.(res.data);
  input.setLoadState({ status: 'ready' });
}

export function createSubmitSelectedAnswerAction(input: {
  startTransition: (fn: () => void) => void;
  question: GetQuestionBySlugOutput | null;
  selectedChoiceId: string | null;
  mode?: QuestionMode | null | undefined;
  sessionId?: string | undefined;
  questionLoadedAtMs: number | null;
  submitRequestToken: SubmitAnswerRequestToken | null;
  createIdempotencyKey: () => string;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  retryProvenance?: RetryProvenance | null | undefined;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSubmitResult: (result: QuestionPageAnswer | null) => void;
  onSuccess?: ((result: SubmitAnswerOutput) => void) | undefined;
  onUnhandledError?: ((error: unknown) => void) | undefined;
  isMounted?: (() => boolean) | undefined;
  isStale?: (() => boolean) | undefined;
}): () => Promise<void> {
  return () =>
    runTransitionedAsyncAction({
      startTransition: input.startTransition,
      run: () => submitSelectedAnswer(input),
      onUnhandledError: input.onUnhandledError,
    });
}

export function reattemptQuestion(input: {
  nowMs: () => number;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: QuestionPageAnswer | null) => void;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  setQuestionLoadedAt: (loadedAtMs: number) => void;
  setSessionUnansweredReveal?:
    | ((reveal: SessionUnansweredReveal | null) => void)
    | undefined;
}): void {
  input.setSelectedChoiceId(null);
  input.setSubmitResult(null);
  input.setSubmitRequestToken(null);
  input.setQuestionLoadedAt(input.nowMs());
  input.setSessionUnansweredReveal?.(null);
}

export async function loadPreviousAttempt(input: {
  questionId: string;
  attemptId?: string | undefined;
  sessionId?: string | undefined;
  getPreviousAttemptFn: (
    input: unknown,
  ) => Promise<ActionResult<GetPreviousAttemptOutput | null>>;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: QuestionPageAnswer | null) => void;
  setReviewSessionMode?: ((mode: 'tutor' | 'exam' | null) => void) | undefined;
  setSessionUnansweredReveal?:
    | ((reveal: SessionUnansweredReveal | null) => void)
    | undefined;
  setReviewHydrationState?: ((state: ReviewHydrationState) => void) | undefined;
  isMounted?: (() => boolean) | undefined;
  isStale?: (() => boolean) | undefined;
}): Promise<void> {
  const isMounted = input.isMounted ?? (() => true);
  const isStale = input.isStale ?? (() => false);
  const setSessionUnansweredReveal =
    input.setSessionUnansweredReveal ?? (() => undefined);
  const setReviewSessionMode = input.setReviewSessionMode ?? (() => undefined);
  const setReviewHydrationState =
    input.setReviewHydrationState ?? (() => undefined);
  setSessionUnansweredReveal(null);
  setReviewSessionMode(null);

  let res: ActionResult<GetPreviousAttemptOutput | null>;
  const normalizedReviewIds = normalizeReviewIdentifiers({
    mode: 'review',
    sessionId: input.sessionId,
    attemptId: input.attemptId,
  });

  try {
    res = await withTimeout(
      input.getPreviousAttemptFn({
        questionId: input.questionId,
        ...(normalizedReviewIds.attemptId
          ? { attemptId: normalizedReviewIds.attemptId }
          : {}),
        ...(normalizedReviewIds.sessionId
          ? { sessionId: normalizedReviewIds.sessionId }
          : {}),
      }),
      PREVIOUS_ATTEMPT_TIMEOUT_MS,
    );
  } catch (error) {
    if (!isMounted() || isStale()) return;
    reportClientError(error, {
      component: 'QuestionPageLogic',
      action: 'loadPreviousAttempt',
    });
    setReviewHydrationState('hydration_error');
    return;
  }
  if (!isMounted() || isStale()) return;

  // Defensive guard: errors (!res.ok) and null results (!res.data, meaning
  // no previous attempt found) are differentiated for explicit fallback UX.
  if (!res?.ok) {
    setReviewHydrationState('hydration_error');
    return;
  }

  if (!res.data) {
    setReviewSessionMode(null);
    setReviewHydrationState('no_prior_attempt');
    return;
  }

  const data = res.data;
  if (data.kind === 'session_unanswered') {
    input.setSelectedChoiceId(null);
    input.setSubmitResult(null);
    setReviewSessionMode(data.sessionMode);
    setSessionUnansweredReveal({
      sessionMode: data.sessionMode,
      correctChoiceId: data.correctChoiceId,
      explanationMd: data.explanationMd,
      referenceMd: data.referenceMd ?? null,
      choiceExplanations: data.choiceExplanations,
    });
    setReviewHydrationState('session_unanswered');
    return;
  }

  setSessionUnansweredReveal(null);
  setReviewSessionMode(data.sessionMode);
  input.setSelectedChoiceId(data.selectedChoiceId);
  input.setSubmitResult({
    sessionId: normalizedReviewIds.sessionId ?? null,
    attemptId: data.attemptId,
    isOmitted: data.isOmitted,
    isCorrect: data.isCorrect,
    correctChoiceId: data.correctChoiceId,
    explanationMd: data.explanationMd,
    referenceMd: data.referenceMd ?? null,
    choiceExplanations: data.choiceExplanations,
  });
  setReviewHydrationState('attempt');
}

/**
 * A session's reviewable items for the question page's navigator: each
 * available row in order, its result marked when no score counts it
 * (ADR-022 Amendment 2026-10-05, DEBT-498).
 */
export function sessionNavigationQuestions(
  rows: readonly PracticeSessionReviewRow[],
): SessionNavigation['questions'] {
  return rows
    .filter((row): row is AvailablePracticeSessionReviewRow => row.isAvailable)
    .map((row) => ({
      slug: row.slug,
      order: row.order,
      isCorrect: row.isCorrect,
      notScored: isResultNotScored(row),
      wasRetried: false,
    }));
}
