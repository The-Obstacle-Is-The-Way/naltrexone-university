import { useEffect, useRef, useState } from 'react';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import type { ShownAnswer } from '@/app/(app)/app/shared/shown-answer';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type {
  EndPracticeSessionOutput,
  GetPracticeSessionReviewOutput,
} from '@/src/adapters/controllers/practice-controller';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';
import { createNavigatorEffect } from '../practice-session-page-logic';

type SessionIdInput = { sessionId: string };

export type UsePracticeSessionNavigatorInput = {
  summary: EndPracticeSessionOutput | null;
  isInReviewStage: boolean;
  sessionInfo: NextQuestion['session'];
  sessionId: string;
  questionId: string | null;
  submitResult: ShownAnswer | null;
  navigatorReloadCount: number;
  onLoaded?: ((list: GetPracticeSessionReviewOutput) => void) | undefined;
  onReviewEnded: (canCommit: () => boolean) => void;
  getPracticeSessionReviewFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetPracticeSessionReviewOutput>>;
  isMounted: () => boolean;
};

export type UsePracticeSessionNavigatorOutput = {
  navigator: GetPracticeSessionReviewOutput | null;
  navigatorLoadState: LoadState;
};

export function usePracticeSessionNavigator(
  input: UsePracticeSessionNavigatorInput,
): UsePracticeSessionNavigatorOutput {
  const isMountedRef = useRef(input.isMounted);
  isMountedRef.current = input.isMounted;

  const [navigator, setNavigator] =
    useState<GetPracticeSessionReviewOutput | null>(null);
  const [navigatorLoadState, setNavigatorLoadState] = useState<LoadState>({
    status: 'idle',
  });

  // "Next" clears the result before the next question loads. The buttons have
  // nothing new to show then, so only another answer counts (BUG-398).
  const [lastAttemptId, setLastAttemptId] = useState<string | null>(null);
  if (input.submitResult && input.submitResult.attemptId !== lastAttemptId) {
    setLastAttemptId(input.submitResult.attemptId);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: navigator must refresh when the current question and answer state change.
  useEffect(() => {
    return createNavigatorEffect({
      summary: input.summary,
      isInReviewStage: input.isInReviewStage,
      sessionInfo: input.sessionInfo,
      sessionId: input.sessionId,
      getPracticeSessionReviewFn: input.getPracticeSessionReviewFn,
      onReviewEnded: input.onReviewEnded,
      setNavigator: (list) => {
        setNavigator(list);
        if (list) input.onLoaded?.(list);
      },
      setNavigatorLoadState,
      isMounted: () => isMountedRef.current(),
    });
  }, [
    input.summary,
    input.isInReviewStage,
    input.sessionInfo,
    input.sessionId,
    input.questionId,
    lastAttemptId,
    input.navigatorReloadCount,
    input.onLoaded,
    input.onReviewEnded,
    input.getPracticeSessionReviewFn,
  ]);

  return {
    navigator,
    navigatorLoadState,
  };
}
