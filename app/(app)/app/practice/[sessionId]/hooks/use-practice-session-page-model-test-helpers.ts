import { afterEach, beforeAll, beforeEach, expect } from 'vitest';
import { type render, renderHook } from 'vitest-browser-react';
import {
  type ActionErrorCode,
  type ActionResult,
  handleError,
} from '@/src/adapters/controllers/action-result';
import {
  type ApplicationErrorDetails,
  practiceSessionNotFoundError,
} from '@/src/application/errors';
import { ok } from '@/tests/test-helpers/ok';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_CHOICE_2_ID,
  BROWSER_CHOICE_3_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_QUESTION_3_ID,
  BROWSER_SESSION_ID,
  createChoice,
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import {
  getPracticeSessionPageModelBrowserMocks,
  resetPracticeSessionPageModelBrowserMocks,
} from './practice-session-page-model.browser.setup';
import { createSummary } from './use-practice-session-exam-results-continuity.fixtures';

export let PracticeSessionPageModelBookmarkPendingProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelBookmarkPendingProbe;
export let PracticeSessionPageModelBookmarkProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelBookmarkProbe;
export let PracticeSessionPageModelHookProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelHookProbe;
export let PracticeSessionPageModelMarkForReviewProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelMarkForReviewProbe;
export let PracticeSessionPageModelNavigationProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelNavigationProbe;
export let PracticeSessionPageModelReviewProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelReviewProbe;
export let PracticeSessionPageModelSummaryProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelSummaryProbe;
export let PracticeSessionPageModelSubmitDuringReviewProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelSubmitDuringReviewProbe;
export let PracticeSessionPageModelViewProbe: typeof import('./practice-session-page-model.browser.probes').PracticeSessionPageModelViewProbe;

export const {
  getPracticeSessionTimingMock,
  getSessionQuestionMock,
  getNextQuestionMock,
  submitAnswerMock,
  getBookmarkQuestionIdsMock,
  setBookmarkMock,
  getPracticeSessionReviewMock,
  getCompletedSessionQuestionsWithFeedbackMock,
  getPracticeSessionSummaryMock,
  endPracticeSessionMock,
  finalizeExamAnswersMock,
  examSubmissionRouteMock,
  saveExamDraftAnswerMock,
  setPracticeSessionQuestionMarkMock,
} = getPracticeSessionPageModelBrowserMocks();

export const EMPTY_BOOKMARKS_RESULT = ok({ questionIds: [] });
export const CHOICE_1 = createChoice({ id: BROWSER_CHOICE_1_ID });
export const CHOICE_2 = createChoice({
  id: BROWSER_CHOICE_2_ID,
  label: 'B',
  textMd: 'Option B',
  sortOrder: 2,
});
export const CHOICE_3 = createChoice({
  id: BROWSER_CHOICE_3_ID,
  label: 'C',
  textMd: 'Option C',
  sortOrder: 3,
});

export {
  BROWSER_ATTEMPT_1_ID,
  BROWSER_CHOICE_1_ID,
  BROWSER_CHOICE_2_ID,
  BROWSER_CHOICE_3_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_QUESTION_3_ID,
  BROWSER_SESSION_ID,
} from './practice-session-page-model.browser.fixtures';

export function errorResult(
  code: ActionErrorCode,
  message: string,
  details?: ApplicationErrorDetails,
): ActionResult<never> {
  return {
    ok: false,
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  };
}

/** What the server says about a session that the learner abandoned. */
export const missingSession = handleError(practiceSessionNotFoundError());

export function mockBookmarksAndReview(
  review: ReturnType<typeof createReviewResponse>,
) {
  getBookmarkQuestionIdsMock.mockResolvedValue(EMPTY_BOOKMARKS_RESULT);
  getPracticeSessionReviewMock.mockResolvedValue(ok(review));
}

/** An exam on its first question, whose clock reads the time left right now. */
export function mockActiveTimedExam(
  deadlineAt: string,
  questionIds = [BROWSER_QUESTION_1_ID],
) {
  getPracticeSessionTimingMock.mockImplementation(async () =>
    ok({
      deadlineAt,
      remainingMs: Math.max(0, Date.parse(deadlineAt) - Date.now()),
    }),
  );
  getSessionQuestionMock.mockResolvedValue(
    ok(
      createQuestionResponse({
        questionId: BROWSER_QUESTION_1_ID,
        choices: [CHOICE_1, CHOICE_2, CHOICE_3],
        session: {
          mode: 'exam',
          deadlineAt,
          remainingMs: Math.max(0, Date.parse(deadlineAt) - Date.now()),
          index: 0,
          total: questionIds.length,
          isMarkedForReview: false,
        },
      }),
    ),
  );
  mockBookmarksAndReview(
    createReviewResponse({
      mode: 'exam',
      totalCount: questionIds.length,
      answeredCount: 0,
      markedCount: 0,
      rows: questionIds.map((questionId, index) =>
        createReviewRow({ questionId, order: index + 1 }),
      ),
    }),
  );
}

export async function renderSessionPageModel() {
  const { usePracticeSessionPageModel } = await import(
    './use-practice-session-page-model'
  );
  return renderHook(
    (props?: { sessionId: string }) =>
      usePracticeSessionPageModel(props?.sessionId ?? BROWSER_SESSION_ID),
    { initialProps: { sessionId: BROWSER_SESSION_ID } },
  );
}

export async function renderExamPageModel() {
  const page = await renderSessionPageModel();
  await expect
    .poll(() => page.result.current.question?.questionId)
    .toBe(BROWSER_QUESTION_1_ID);
  return page;
}

export function mockCompletedTutorSession(
  sessionId: string = crypto.randomUUID(),
) {
  const next = createSummary({
    sessionId,
    mode: 'tutor',
  });
  getSessionQuestionMock.mockResolvedValue(
    ok({ stage: 'over', mode: 'tutor' }),
  );
  getPracticeSessionSummaryMock.mockResolvedValue(ok(next));
  mockBookmarksAndReview(
    createReviewResponse({
      sessionId: next.sessionId,
      mode: 'tutor',
      totalCount: next.questionCount,
      answeredCount: next.totals.answered,
      markedCount: 0,
      rows: [
        BROWSER_QUESTION_1_ID,
        BROWSER_QUESTION_2_ID,
        BROWSER_QUESTION_3_ID,
      ].map((questionId, index) =>
        createReviewRow({
          questionId,
          order: index + 1,
          isAnswered: true,
          isCorrect: index < next.totals.correct,
        }),
      ),
    }),
  );
  return next;
}

export function mockExamReviewNavigationSession() {
  mockBookmarksAndReview(
    createReviewResponse({
      mode: 'exam',
      totalCount: 3,
      answeredCount: 3,
      markedCount: 0,
      rows: [
        createReviewRow({
          questionId: BROWSER_QUESTION_1_ID,
          order: 1,
          isAnswered: true,
        }),
        createReviewRow({
          questionId: BROWSER_QUESTION_2_ID,
          order: 2,
          isAnswered: true,
        }),
        createReviewRow({
          questionId: BROWSER_QUESTION_3_ID,
          order: 3,
          isAnswered: true,
        }),
      ],
    }),
  );
  getSessionQuestionMock.mockImplementation(async (input) => {
    if (
      typeof input === 'object' &&
      input &&
      'questionId' in input &&
      typeof input.questionId === 'string'
    ) {
      const questionId = input.questionId;
      const questionIndex =
        questionId === BROWSER_QUESTION_1_ID
          ? 0
          : questionId === BROWSER_QUESTION_2_ID
            ? 1
            : questionId === BROWSER_QUESTION_3_ID
              ? 2
              : null;

      if (questionIndex === null) {
        throw new Error(`Unexpected questionId: ${questionId}`);
      }

      return ok(
        createQuestionResponse({
          questionId,
          stemMd: `Stem ${questionId}`,
          choices: [CHOICE_1, CHOICE_2, CHOICE_3],
          session: {
            mode: 'exam',
            deadlineAt: '2099-05-22T12:02:24.000Z',
            remainingMs: 72_000,
            index: questionIndex,
            total: 3,
            isMarkedForReview: false,
          },
        }),
      );
    }

    if (
      typeof input === 'object' &&
      input &&
      'fromIndex' in input &&
      typeof input.fromIndex === 'number'
    ) {
      return ok({ stage: 'all-answered' as const, mode: 'exam' as const });
    }

    return ok(
      createQuestionResponse({
        questionId: BROWSER_QUESTION_3_ID,
        stemMd: 'Stem question-3',
        choices: [CHOICE_1, CHOICE_2, CHOICE_3],
        session: {
          mode: 'exam',

          deadlineAt: '2099-05-22T12:02:24.000Z',

          remainingMs: 72_000,

          index: 2,
          total: 3,
          isMarkedForReview: false,
        },
      }),
    );
  });
}

export async function openExamReviewQuestion(
  screen: Awaited<ReturnType<typeof render>>,
) {
  await expect
    .element(screen.getByTestId('question-id'))
    .toMatchTextContent(BROWSER_QUESTION_3_ID);
  await screen.getByRole('button', { name: 'Review & Submit' }).click();
  await expect
    .element(screen.getByRole('heading', { name: 'Review & Submit' }))
    .toBeVisible();
  await screen
    .getByRole('button', {
      name: /Open question 2\..*Question 2.*Answered/i,
    })
    .click();
  await expect
    .element(screen.getByTestId('question-id'))
    .toMatchTextContent(BROWSER_QUESTION_2_ID);
}

export function setupPracticeSessionPageModelBrowserSpec() {
  beforeAll(async () => {
    const probes = await import('./practice-session-page-model.browser.probes');
    PracticeSessionPageModelBookmarkPendingProbe =
      probes.PracticeSessionPageModelBookmarkPendingProbe;
    PracticeSessionPageModelBookmarkProbe =
      probes.PracticeSessionPageModelBookmarkProbe;
    PracticeSessionPageModelHookProbe =
      probes.PracticeSessionPageModelHookProbe;
    PracticeSessionPageModelMarkForReviewProbe =
      probes.PracticeSessionPageModelMarkForReviewProbe;
    PracticeSessionPageModelNavigationProbe =
      probes.PracticeSessionPageModelNavigationProbe;
    PracticeSessionPageModelReviewProbe =
      probes.PracticeSessionPageModelReviewProbe;
    PracticeSessionPageModelSummaryProbe =
      probes.PracticeSessionPageModelSummaryProbe;
    PracticeSessionPageModelSubmitDuringReviewProbe =
      probes.PracticeSessionPageModelSubmitDuringReviewProbe;
    PracticeSessionPageModelViewProbe =
      probes.PracticeSessionPageModelViewProbe;
  });

  beforeEach(() => {
    getPracticeSessionTimingMock.mockResolvedValue(
      errorResult('INTERNAL_ERROR', 'Timing unavailable'),
    );
    getPracticeSessionSummaryMock.mockRejectedValue(
      new Error('Unexpected summary read'),
    );
    getBookmarkQuestionIdsMock.mockResolvedValue(EMPTY_BOOKMARKS_RESULT);
    // The route for an expired exam calls the same controller.
    examSubmissionRouteMock.mockImplementation((input) =>
      finalizeExamAnswersMock(input),
    );
    saveExamDraftAnswerMock.mockImplementation(async (input) =>
      ok({
        questionId:
          typeof input === 'object' &&
          input &&
          'questionId' in input &&
          typeof input.questionId === 'string'
            ? input.questionId
            : BROWSER_QUESTION_1_ID,
        markedForReview: false,
        latestSelectedChoiceId: null,
        latestIsCorrect: null,
        latestAnsweredAt: null,
        draftSelectedChoiceId:
          typeof input === 'object' &&
          input &&
          'selectedChoiceId' in input &&
          typeof input.selectedChoiceId === 'string'
            ? input.selectedChoiceId
            : BROWSER_CHOICE_1_ID,
        draftSavedAt: '2026-02-07T00:00:00.000Z',
        draftCumulativeMs:
          typeof input === 'object' &&
          input &&
          'cumulativeMs' in input &&
          typeof input.cumulativeMs === 'number'
            ? input.cumulativeMs
            : 1_000,
      }),
    );
  });

  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    resetPracticeSessionPageModelBrowserMocks();
  });
}
