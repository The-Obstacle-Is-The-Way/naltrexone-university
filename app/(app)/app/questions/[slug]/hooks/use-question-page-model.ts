'use client';

// WHY large-file: this presentation model coordinates the question page's retry, feedback, bookmark, hydration, and navigation state as one UI state machine.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  canSubmitQuestionAnswer,
  type LoadState,
  loadQuestion,
  normalizeReviewIdentifiers,
  type QuestionPageAnswer,
  type QuestionPageSubmitResult,
  type RetryProvenance,
  type ReviewHydrationState,
  reattemptQuestion,
  type SessionNavigation,
  type SessionUnansweredReveal,
  submitSelectedAnswer,
} from '@/app/(app)/app/questions/[slug]/question-page-logic';
import {
  getQuestionBySlug,
  submitAnswer,
} from '@/app/(app)/app/shared/client-actions';
import { useForegroundRequests } from '@/app/(app)/app/shared/hooks/use-foreground-requests';
import { selectChoiceIfAllowed } from '@/app/(app)/app/shared/question-guards';
import { runReportedAsyncAction } from '@/app/(app)/app/shared/reported-async-action';
import type { SubmitAnswerRequestToken } from '@/app/(app)/app/shared/submit-answer-request-key';
import { reportClientError } from '@/lib/report-client-error';
import type { QuestionMode, QuestionOrigin } from '@/lib/routes';
import { useIsMounted } from '@/lib/use-is-mounted';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import type { AttemptRetryOrigin } from '@/src/domain/entities';
import {
  type QuestionPageBookmarkStatus,
  useQuestionPageBookmarks,
} from './use-question-page-bookmarks';
import {
  type UseQuestionPageFeedbackOutput,
  useQuestionPageFeedback,
} from './use-question-page-feedback';
import { useQuestionPagePreviousAttempt } from './use-question-page-previous-attempt';
import { useQuestionPageSessionNavigation } from './use-question-page-session-navigation';

export type { QuestionPageBookmarkStatus } from './use-question-page-bookmarks';
export type { QuestionPageFeedbackStatus } from './use-question-page-feedback';

function resolveRetryOrigin(input: {
  mode?: QuestionMode | null | undefined;
  sessionId?: string | undefined;
  from?: QuestionOrigin | null | undefined;
}): AttemptRetryOrigin {
  if (input.mode === 'review' && input.sessionId) return 'session_review';
  if (input.from === 'history') return 'history';
  if (input.from === 'dashboard') return 'dashboard';
  if (input.from === 'bookmarks') return 'bookmarks';
  return 'other';
}

const READY: LoadState = { status: 'ready' };

export type UseQuestionPageModelInput = {
  slug: string;
  mode?: QuestionMode | null | undefined;
  from?: QuestionOrigin | null | undefined;
  sessionId?: string | undefined;
  attemptId?: string | undefined;
  historySequence?: readonly string[] | null | undefined;
  historyIndex?: number | null | undefined;
};

export type UseQuestionPageModelOutput = {
  loadState: LoadState;
  question: GetQuestionBySlugOutput | null;
  selectedChoiceId: string | null;
  submitResult: QuestionPageSubmitResult | null;
  isLoadingPreviousAttempt: boolean;
  reviewHydrationState: ReviewHydrationState | null;
  reviewSessionMode: 'tutor' | 'exam' | null;
  sessionUnansweredReveal: SessionUnansweredReveal | null;
  sessionNavigation: SessionNavigation | null;
  canSubmit: boolean;
  isPending: boolean;
  bookmarkStatus: QuestionPageBookmarkStatus;
  isBookmarkHydrated: boolean;
  isBookmarked: boolean;
  questionFeedback: UseQuestionPageFeedbackOutput;
  onTryAgain: () => void;
  onToggleBookmark: () => void;
  onSelectChoice: (choiceId: string) => void;
  onSubmit: () => void;
  onReattempt: () => void;
  onAnswerAsNew: () => void;
};

export function useQuestionPageModel(
  input: UseQuestionPageModelInput,
): UseQuestionPageModelOutput {
  const [question, setQuestion] = useState<GetQuestionBySlugOutput | null>(
    null,
  );
  const [selectedChoiceId, setSelectedChoiceId] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<QuestionPageAnswer | null>(
    null,
  );
  const [sessionUnansweredReveal, setSessionUnansweredReveal] =
    useState<SessionUnansweredReveal | null>(null);
  const [questionLoadedAt, setQuestionLoadedAt] = useState<number | null>(null);
  const [submitRequestToken, setSubmitRequestToken] =
    useState<SubmitAnswerRequestToken | null>(null);
  // The question's load and the submit each keep their own status, because a
  // review loads its saved answer when the question's load ends. With one
  // status, the end of a submit looked like the end of a load, and the saved
  // answer replaced the new result (BUG-395). The page shows them as one.
  const [questionLoadState, setQuestionLoadState] = useState<LoadState>({
    status: 'loading',
  });
  const [submitState, setSubmitState] = useState<LoadState>(READY);
  const loadState =
    questionLoadState.status === 'ready' ? submitState : questionLoadState;
  const { isPending, runInForeground } = useForegroundRequests();
  const isMounted = useIsMounted();
  const latestSlugRef = useRef(input.slug);
  latestSlugRef.current = input.slug;
  const latestLoadQuestionRequestId = useRef(0);
  const latestSubmitRequestId = useRef(0);
  const submitInFlightRef = useRef<{
    slug: string;
    submission: Promise<void>;
  } | null>(null);
  const pendingRetryProvenanceRef = useRef<RetryProvenance | null>(null);
  const normalizedReviewIds = useMemo(
    () =>
      normalizeReviewIdentifiers({
        mode: input.mode,
        sessionId: input.sessionId,
        attemptId: input.attemptId,
      }),
    [input.mode, input.sessionId, input.attemptId],
  );
  const normalizedSessionId = normalizedReviewIds.sessionId;
  const normalizedAttemptId = normalizedReviewIds.attemptId;
  // ADR-021: a review loads the revision of the learner's own answer.
  const review = useMemo(
    () =>
      input.mode === 'review'
        ? {
            ...(normalizedAttemptId ? { attemptId: normalizedAttemptId } : {}),
            ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
          }
        : undefined,
    [input.mode, normalizedAttemptId, normalizedSessionId],
  );

  const onLoadQuestion = useMemo(
    () => () => {
      latestLoadQuestionRequestId.current += 1;
      const requestId = latestLoadQuestionRequestId.current;
      const requestSlug = input.slug;
      const isStale = () =>
        latestLoadQuestionRequestId.current !== requestId ||
        latestSlugRef.current !== requestSlug;
      pendingRetryProvenanceRef.current = null;

      void runInForeground(async () => {
        // The learner can be back before their answer is stored. Next does not
        // hold this read back until then (BUG-417).
        const inFlight = submitInFlightRef.current;
        const isAnswerInFlight = inFlight?.slug === requestSlug;
        if (isAnswerInFlight) await inFlight.submission;
        // A newer load may have begun meanwhile. This one would clear its question.
        if (isStale()) return;

        await loadQuestion({
          slug: input.slug,
          review,
          getQuestionBySlugFn: getQuestionBySlug,
          nowMs: Date.now,
          // Whatever the load reports, the last submit's error is over, unless
          // it came just now: the learner has not seen it yet.
          setLoadState: (state) => {
            setQuestionLoadState(state);
            if (!isAnswerInFlight) setSubmitState(READY);
          },
          setSelectedChoiceId,
          setSubmitResult,
          setSubmitRequestToken,
          setQuestionLoadedAt,
          setQuestion,
          setSessionUnansweredReveal,
          isMounted,
          isStale,
        });
      });
    },
    [input.slug, review, isMounted, runInForeground],
  );

  useEffect(onLoadQuestion, [onLoadQuestion]);

  useEffect(() => {
    if (!normalizedReviewIds.normalized) return;
    if (process.env.NODE_ENV !== 'development') return;

    console.warn(
      '[QuestionPage] Normalized mixed review params by preferring sessionId over attemptId',
      {
        slug: input.slug,
        sessionId: input.sessionId,
        attemptId: input.attemptId,
      },
    );
  }, [
    normalizedReviewIds.normalized,
    input.slug,
    input.sessionId,
    input.attemptId,
  ]);

  // First of these hooks: Next.js sends a page's reads one at a time, in this
  // order, and this is the one the learner is waiting for.
  const {
    isLoadingPreviousAttempt,
    reviewHydrationState,
    reviewSessionMode,
    resetReviewHydrationState,
  } = useQuestionPagePreviousAttempt({
    mode: input.mode,
    attemptId: normalizedAttemptId,
    sessionId: normalizedSessionId,
    loadState: questionLoadState,
    question,
    setSelectedChoiceId,
    setSubmitResult,
    setSessionUnansweredReveal,
    isMounted,
    runInForeground,
  });
  const { bookmarkStatus, isBookmarkHydrated, isBookmarked, onToggleBookmark } =
    useQuestionPageBookmarks({
      mode: input.mode,
      question,
      isMounted,
    });
  const questionFeedback = useQuestionPageFeedback({
    mode: input.mode,
    question,
    ...(submitResult
      ? {
          attemptId: submitResult.attemptId,
          practiceSessionId: submitResult.sessionId,
        }
      : {
          attemptId: normalizedAttemptId ?? null,
          practiceSessionId: normalizedSessionId ?? null,
        }),
    isMounted,
  });
  const { sessionNavigation, markCurrentQuestionRetried } =
    useQuestionPageSessionNavigation({
      slug: input.slug,
      sessionId: normalizedSessionId,
      from: input.from,
      historySequence: input.historySequence,
      historyIndex: input.historyIndex,
      isMounted,
    });

  const canSubmit = useMemo(() => {
    return canSubmitQuestionAnswer({
      loadState,
      question,
      selectedChoiceId,
      submitResult,
      mode: input.mode,
      sessionId: normalizedSessionId,
    });
  }, [
    loadState,
    question,
    selectedChoiceId,
    submitResult,
    input.mode,
    normalizedSessionId,
  ]);

  const onSelectChoice = useMemo(() => {
    return (choiceId: string) => {
      selectChoiceIfAllowed(
        { isAnswered: sessionUnansweredReveal !== null, submitResult },
        setSelectedChoiceId,
        choiceId,
      );
    };
  }, [sessionUnansweredReveal, submitResult]);

  const onSubmit = useMemo(
    () => () => {
      if (submitInFlightRef.current?.slug === input.slug) return;

      latestSubmitRequestId.current += 1;
      const requestId = latestSubmitRequestId.current;
      const requestSlug = input.slug;
      const retryProvenance = pendingRetryProvenanceRef.current;

      const submission = runInForeground(() =>
        runReportedAsyncAction({
          run: () =>
            submitSelectedAnswer({
              question,
              selectedChoiceId,
              mode: input.mode,
              sessionId: normalizedSessionId,
              questionLoadedAtMs: questionLoadedAt,
              submitRequestToken,
              createIdempotencyKey: () => crypto.randomUUID(),
              setSubmitRequestToken,
              retryProvenance,
              submitAnswerFn: submitAnswer,
              nowMs: Date.now,
              setLoadState: setSubmitState,
              setSubmitResult,
              onSuccess: () => {
                if (
                  retryProvenance?.retryOrigin === 'session_review' &&
                  normalizedSessionId
                ) {
                  markCurrentQuestionRetried();
                }

                pendingRetryProvenanceRef.current = null;
              },
              isMounted,
              isStale: () =>
                latestSubmitRequestId.current !== requestId ||
                latestSlugRef.current !== requestSlug,
            }),
          onUnhandledError: (error) => {
            reportClientError(error, {
              component: 'UseQuestionPageModel',
              action: 'submitAnswer',
            });
          },
        }),
      ).finally(() => {
        if (submitInFlightRef.current?.submission === submission) {
          submitInFlightRef.current = null;
        }
      });
      submitInFlightRef.current = { slug: requestSlug, submission };
    },
    [
      input.slug,
      question,
      questionLoadedAt,
      selectedChoiceId,
      submitRequestToken,
      input.mode,
      normalizedSessionId,
      isMounted,
      markCurrentQuestionRetried,
      runInForeground,
    ],
  );

  const onReattempt = useMemo(() => {
    return () => {
      const retryOrigin = resolveRetryOrigin({
        mode: input.mode,
        sessionId: normalizedSessionId,
        from: input.from,
      });
      const retryProvenance: RetryProvenance = {
        retryOfAttemptId: submitResult?.attemptId ?? null,
        retryOrigin,
        retrySessionId:
          retryOrigin === 'session_review'
            ? (normalizedSessionId ?? null)
            : null,
      };

      reattemptQuestion({
        nowMs: Date.now,
        setSelectedChoiceId,
        setSubmitResult,
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setSessionUnansweredReveal,
      });
      pendingRetryProvenanceRef.current = retryProvenance;
      resetReviewHydrationState();
    };
  }, [
    input.mode,
    input.from,
    normalizedSessionId,
    submitResult,
    resetReviewHydrationState,
  ]);

  const onAnswerAsNew = useMemo(() => {
    return () => {
      pendingRetryProvenanceRef.current = null;
      setSelectedChoiceId(null);
      setSubmitResult(null);
      setSessionUnansweredReveal(null);
      setSubmitRequestToken(null);
      setQuestionLoadedAt(Date.now());
      resetReviewHydrationState();
    };
  }, [resetReviewHydrationState]);

  return {
    loadState,
    question,
    selectedChoiceId,
    submitResult,
    isLoadingPreviousAttempt,
    reviewHydrationState,
    reviewSessionMode,
    sessionUnansweredReveal,
    canSubmit,
    isPending,
    bookmarkStatus,
    isBookmarkHydrated,
    isBookmarked,
    questionFeedback,
    onTryAgain: onLoadQuestion,
    onToggleBookmark,
    onSelectChoice,
    onSubmit,
    onReattempt,
    onAnswerAsNew,
    sessionNavigation,
  };
}
