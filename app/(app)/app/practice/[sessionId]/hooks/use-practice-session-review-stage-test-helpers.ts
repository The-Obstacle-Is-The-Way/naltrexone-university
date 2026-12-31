// Fixtures, controller mocks and review builders shared by the
// usePracticeSessionReviewStage browser suites.
import { vi } from 'vitest';
import type { ExamDraftSaveResult } from '@/app/(app)/app/practice/shared/question-flow-actions';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type {
  EndPracticeSessionOutput,
  FinalizeExamAnswersOutput,
  GetCompletedSessionQuestionsWithFeedbackOutput,
  GetPracticeSessionReviewOutput,
  GetPracticeSessionSummaryOutput,
} from '@/src/adapters/controllers/practice-controller';

import {
  createPostExamReview as buildPostExamReview,
  createPostExamReviewRow,
} from './use-practice-session-exam-results-continuity.fixtures';
import type { UsePracticeSessionReviewStageInput } from './use-practice-session-review-stage';

export const fixtureSession1Id = crypto.randomUUID();
export const fixtureQ1Id = crypto.randomUUID();
export const fixtureQ2Id = crypto.randomUUID();

export const endPracticeSessionMock =
  vi.fn<(input: unknown) => Promise<ActionResult<EndPracticeSessionOutput>>>();
export const finalizeExamAnswersMock =
  vi.fn<(input: unknown) => Promise<ActionResult<FinalizeExamAnswersOutput>>>();
export const getPracticeSessionReviewMock =
  vi.fn<
    (input: unknown) => Promise<ActionResult<GetPracticeSessionReviewOutput>>
  >();
export const getPracticeSessionSummaryMock =
  vi.fn<
    (input: unknown) => Promise<ActionResult<GetPracticeSessionSummaryOutput>>
  >();
export const getCompletedSessionQuestionsWithFeedbackMock =
  vi.fn<
    (
      input: unknown,
    ) => Promise<ActionResult<GetCompletedSessionQuestionsWithFeedbackOutput>>
  >();
export const saveCurrentExamDraftMock =
  vi.fn<() => Promise<ExamDraftSaveResult>>();

export function createInput(sessionMode: 'tutor' | 'exam') {
  return {
    sessionId: fixtureSession1Id,
    isMounted: () => true,
    sessionInfo: null as UsePracticeSessionReviewStageInput['sessionInfo'],
    questionId: null,
    submitResult: null,
    sessionMode,
    setSessionMode: vi.fn(),
    setLoadState: vi.fn(),
    onReviewEnded: vi.fn<UsePracticeSessionReviewStageInput['onReviewEnded']>(),
    resetQuestionState: vi.fn(),
    loadSpecificQuestion: vi.fn(),
    endPracticeSessionFn: endPracticeSessionMock,
    finalizeExamAnswersFn: finalizeExamAnswersMock,
    getPracticeSessionReviewFn: getPracticeSessionReviewMock,
    getPracticeSessionSummaryFn: getPracticeSessionSummaryMock,
    getCompletedSessionQuestionsWithFeedbackFn:
      getCompletedSessionQuestionsWithFeedbackMock,
    saveCurrentExamDraft: saveCurrentExamDraftMock,
  };
}

export { createPostExamReviewRow };

type PostExamReviewRowSpec =
  string | GetCompletedSessionQuestionsWithFeedbackOutput['rows'][number];

export function createPostExamReview(
  ...rows: [PostExamReviewRowSpec, ...PostExamReviewRowSpec[]]
): GetCompletedSessionQuestionsWithFeedbackOutput {
  const reviewRows = rows.map((row, index) =>
    typeof row === 'string'
      ? createPostExamReviewRow({
          questionId: row,
          order: index + 1,
        })
      : row,
  );

  return {
    ...buildPostExamReview(...reviewRows),
    sessionId: fixtureSession1Id,
  };
}

export async function flushDeferredSettlement(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
