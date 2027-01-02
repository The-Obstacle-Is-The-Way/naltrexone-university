'use client';

import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from 'react';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import {
  getActionResultPracticeSessionConflictReason,
  STATE_CHANGED_CONCURRENTLY_NOTICE,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import {
  createRequestFingerprint,
  type FingerprintBoundIdempotencyKey,
  resolveRequestKey,
} from '@/app/(app)/app/shared/idempotency-request-key';
import { STANDARD_MUTATION_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { useNotification } from '@/components/ui/notification-provider';
import {
  reportClientError,
  shouldReportClientError,
} from '@/lib/report-client-error';
import { withTimeout } from '@/lib/with-timeout';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import {
  IdempotentActionNames,
  rotateIdempotencyKeyAfterDeterminateError,
} from '@/src/adapters/controllers/shared/idempotency-error-policy';
import { PracticeSessionConflictReasons } from '@/src/application/errors';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';
import type { GetPracticeSessionReviewOutput } from '@/src/application/use-cases/get-practice-session-review';

const MARK_FOR_REVIEW_TIMEOUT_MS = STANDARD_MUTATION_TIMEOUT_MS;

export function markForReviewRequestFingerprint(input: {
  sessionId: string;
  questionId: string;
  markedForReview: boolean;
}): string {
  return createRequestFingerprint([
    input.sessionId,
    input.questionId,
    input.markedForReview,
  ]);
}

export type SetPracticeSessionQuestionMarkFn = (input: {
  sessionId: string;
  questionId: string;
  markedForReview: boolean;
  idempotencyKey?: string;
}) => Promise<
  ActionResult<{
    questionId: string;
    markedForReview: boolean;
  }>
>;

type UsePracticeSessionMarkForReviewInput = {
  question: NextQuestion | null;
  sessionMode: 'tutor' | 'exam' | null;
  sessionInfo: NextQuestion['session'];
  sessionId: string;
  applySessionInfo: (
    next:
      | NextQuestion['session']
      | ((prev: NextQuestion['session']) => NextQuestion['session']),
  ) => void;
  setLoadState: (state: LoadState) => void;
  setReview: Dispatch<SetStateAction<GetPracticeSessionReviewOutput | null>>;
  isMounted: () => boolean;
  setPracticeSessionQuestionMarkFn: SetPracticeSessionQuestionMarkFn;
  onExamEnded?: () => void;
  recoverServerExpiredExam: () => Promise<void>;
};

export function usePracticeSessionMarkForReview(
  input: UsePracticeSessionMarkForReviewInput,
): {
  isMarkingForReview: boolean;
  onToggleMarkForReview: () => Promise<void>;
} {
  const [isMarkingForReview, setIsMarkingForReview] = useState(false);
  const { notify } = useNotification();
  const isMarkingRef = useRef(false);
  const markRequestTokenRef = useRef<FingerprintBoundIdempotencyKey | null>(
    null,
  );
  // Two sessions can hold the same question.
  const questionKey = input.question
    ? `${input.sessionId}/${input.question.questionId}`
    : null;
  const currentQuestionKeyRef = useRef(questionKey);
  currentQuestionKeyRef.current = questionKey;

  const onToggleMarkForReview = useCallback(async () => {
    if (!input.question) return;
    if (input.sessionMode !== 'exam') return;
    if (isMarkingRef.current) return;
    if (!input.sessionInfo) return;

    const requestQuestionId = input.question.questionId;
    const isOnPage = () => currentQuestionKeyRef.current === questionKey;
    const markedForReview = !input.sessionInfo.isMarkedForReview;
    const fingerprint = markForReviewRequestFingerprint({
      sessionId: input.sessionId,
      questionId: requestQuestionId,
      markedForReview,
    });
    isMarkingRef.current = true;
    setIsMarkingForReview(true);

    let res: Awaited<ReturnType<SetPracticeSessionQuestionMarkFn>>;
    const requestIdempotencyKey = resolveRequestKey(
      markRequestTokenRef.current,
      fingerprint,
      () => crypto.randomUUID(),
      (token) => {
        markRequestTokenRef.current = token;
      },
    );

    try {
      res = await withTimeout(
        input.setPracticeSessionQuestionMarkFn({
          sessionId: input.sessionId,
          questionId: input.question.questionId,
          markedForReview,
          ...(requestIdempotencyKey
            ? { idempotencyKey: requestIdempotencyKey }
            : {}),
        }),
        MARK_FOR_REVIEW_TIMEOUT_MS,
      );
    } catch (error) {
      if (!input.isMounted()) return;
      reportClientError(error, {
        component: 'UsePracticeSessionMarkForReview',
        action: 'toggleMarkForReview',
      });
      if (isOnPage()) {
        input.setLoadState({
          status: 'error',
          message: getThrownErrorMessage(error),
        });
      }
      return;
    } finally {
      // Next keeps this state while the page is hidden, so the button would
      // stay disabled on return if leaving skipped this.
      isMarkingRef.current = false;
      setIsMarkingForReview(false);
    }
    // Next also keeps a question with an unsaved choice, whose button must
    // show this mark on return.
    if (!input.isMounted() && !(res.ok && isOnPage())) return;

    if (!res.ok) {
      rotateIdempotencyKeyAfterDeterminateError(
        IdempotentActionNames.QuestionMark,
        res.error,
        () => {
          markRequestTokenRef.current = null;
        },
      );
      const reason = getActionResultPracticeSessionConflictReason(res);
      if (
        reason === PracticeSessionConflictReasons.AlreadyEnded &&
        input.onExamEnded
      ) {
        input.onExamEnded();
        return;
      }
      // BUG-347: the server's deadline passed before the countdown reached
      // zero. Flush the on-screen answer, as a refused draft save does. If
      // another question is on the page by now, the page's own zero sends it.
      if (reason === PracticeSessionConflictReasons.ExamTimeExpired) {
        if (isOnPage()) await input.recoverServerExpiredExam();
        return;
      }
      if (reason === PracticeSessionConflictReasons.StateChangedConcurrently) {
        notify({
          message: STATE_CHANGED_CONCURRENTLY_NOTICE,
          tone: 'info',
        });
        return;
      }

      if (shouldReportClientError(res.error)) {
        reportClientError(res.error, {
          component: 'UsePracticeSessionMarkForReview',
          action: 'toggleMarkForReview',
        });
      }
      if (isOnPage()) {
        input.setLoadState({
          status: 'error',
          message: getActionResultErrorMessage(res),
        });
      }
      return;
    }

    if (isOnPage()) {
      input.applySessionInfo((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          isMarkedForReview: res.data.markedForReview,
        };
      });
    }

    input.setReview((prev) => {
      if (!prev) return prev;
      const rows = prev.rows.map((row) => {
        if (row.questionId !== res.data.questionId) return row;
        return { ...row, markedForReview: res.data.markedForReview };
      });
      return {
        ...prev,
        rows,
        markedCount: rows.filter((row) => row.markedForReview).length,
      };
    });

    markRequestTokenRef.current = null;
  }, [
    questionKey,
    input.isMounted,
    input.question,
    input.sessionId,
    input.sessionInfo,
    input.sessionMode,
    input.setLoadState,
    input.setReview,
    input.applySessionInfo,
    input.setPracticeSessionQuestionMarkFn,
    input.onExamEnded,
    input.recoverServerExpiredExam,
    notify,
  ]);

  return { isMarkingForReview, onToggleMarkForReview };
}
