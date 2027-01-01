import { useEffect, useMemo, useRef, useState } from 'react';
import { getPracticeSessionReview } from '@/app/(app)/app/shared/client-actions';
import {
  reportClientError,
  shouldReportClientError,
} from '@/lib/report-client-error';
import type { QuestionOrigin } from '@/lib/routes';
import { withTimeout } from '@/lib/with-timeout';
import { STANDARD_READ_TIMEOUT_MS } from '../../../shared/timeout-tiers';
import {
  type SessionNavigation,
  sessionNavigationQuestions,
} from '../question-page-logic';

const SESSION_REVIEW_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;

export type UseQuestionPageSessionNavigationInput = {
  slug: string;
  sessionId?: string | undefined;
  from?: QuestionOrigin | null | undefined;
  historySequence?: readonly string[] | null | undefined;
  historyIndex?: number | null | undefined;
  isMounted: () => boolean;
  startTransition: (fn: () => void) => void;
};

export type UseQuestionPageSessionNavigationOutput = {
  sessionNavigation: SessionNavigation | null;
  markCurrentQuestionRetried: () => void;
};

/**
 * The questions retried from each session's review. Next.js gives every
 * question its own page, so a mark kept in one is missing on the next
 * (BUG-408). These last until the app is loaded again.
 */
const retriedSlugsBySessionId = new Map<string, Set<string>>();

function withRetriedMarks(
  sessionId: string,
  questions: SessionNavigation['questions'],
): SessionNavigation['questions'] {
  const retriedSlugs = retriedSlugsBySessionId.get(sessionId);
  if (!retriedSlugs) return questions;
  return questions.map((question) => ({
    ...question,
    wasRetried: retriedSlugs.has(question.slug),
  }));
}

export function useQuestionPageSessionNavigation(
  input: UseQuestionPageSessionNavigationInput,
): UseQuestionPageSessionNavigationOutput {
  const [sessionNavigation, setSessionNavigation] =
    useState<SessionNavigation | null>(null);
  const latestSlugRef = useRef(input.slug);
  latestSlugRef.current = input.slug;
  const sessionQuestionsBySessionIdRef = useRef<
    Map<string, SessionNavigation['questions']>
  >(new Map());
  const isMountedRef = useRef(input.isMounted);
  isMountedRef.current = input.isMounted;
  const startTransitionRef = useRef(input.startTransition);
  startTransitionRef.current = input.startTransition;

  useEffect(() => {
    const isMounted = () => isMountedRef.current();
    const sessionId = input.sessionId;

    if (!sessionId) {
      const historySequence = input.historySequence ?? null;
      if (historySequence && historySequence.length > 0) {
        const from = input.from ?? 'history';
        const historyIndex = input.historyIndex ?? null;
        const fallbackIndex = historySequence.indexOf(input.slug);
        const currentIndex =
          historyIndex !== null &&
          historyIndex < historySequence.length &&
          historySequence[historyIndex] === input.slug
            ? historyIndex
            : fallbackIndex;

        if (currentIndex !== -1) {
          setSessionNavigation({
            questions: historySequence.map((slug, index) => ({
              slug,
              order: index + 1,
              isCorrect: null,
              notScored: false,
              wasRetried: false,
            })),
            currentIndex,
            from,
            historySequence,
          });
          return;
        }
      }

      setSessionNavigation(null);
      return;
    }

    let isStale = false;

    const cachedQuestions =
      sessionQuestionsBySessionIdRef.current.get(sessionId) ?? null;
    if (cachedQuestions) {
      const currentIndex = cachedQuestions.findIndex(
        (question) => question.slug === input.slug,
      );
      if (currentIndex === -1) {
        setSessionNavigation(null);
        return;
      }

      setSessionNavigation({
        questions: withRetriedMarks(sessionId, cachedQuestions),
        currentIndex,
        sessionId,
        from: input.from ?? 'practice',
      });
      return;
    }

    setSessionNavigation(null);

    startTransitionRef.current(() => {
      void withTimeout(
        getPracticeSessionReview({ sessionId }),
        SESSION_REVIEW_TIMEOUT_MS,
      )
        .then((result) => {
          if (isStale || !isMounted()) return;
          if (!result.ok) {
            if (shouldReportClientError(result.error)) {
              reportClientError(result.error, {
                component: 'UseQuestionPageModel',
                action: 'loadSessionNavigation',
              });
            }
            setSessionNavigation(null);
            return;
          }

          const questions = sessionNavigationQuestions(result.data.rows);

          const currentIndex = questions.findIndex(
            (question) => question.slug === input.slug,
          );
          if (currentIndex === -1) {
            setSessionNavigation(null);
            return;
          }

          sessionQuestionsBySessionIdRef.current.set(sessionId, questions);
          setSessionNavigation({
            questions: withRetriedMarks(sessionId, questions),
            currentIndex,
            sessionId,
            from: input.from ?? 'practice',
            historySequence: null,
          });
        })
        .catch((error: unknown) => {
          if (isStale || !isMounted()) return;
          reportClientError(error, {
            component: 'UseQuestionPageModel',
            action: 'loadSessionNavigation',
          });
          setSessionNavigation(null);
        });
    });

    return () => {
      isStale = true;
    };
  }, [
    input.sessionId,
    input.slug,
    input.from,
    input.historySequence,
    input.historyIndex,
  ]);

  const { sessionId, slug } = input;
  const markCurrentQuestionRetried = useMemo(() => {
    return () => {
      if (!sessionId) return;

      const retriedSlugs = retriedSlugsBySessionId.get(sessionId) ?? new Set();
      retriedSlugsBySessionId.set(sessionId, retriedSlugs.add(slug));
      setSessionNavigation(
        (current) =>
          current && {
            ...current,
            questions: withRetriedMarks(sessionId, current.questions),
          },
      );
    };
  }, [sessionId, slug]);

  return {
    sessionNavigation,
    markCurrentQuestionRetried,
  };
}
