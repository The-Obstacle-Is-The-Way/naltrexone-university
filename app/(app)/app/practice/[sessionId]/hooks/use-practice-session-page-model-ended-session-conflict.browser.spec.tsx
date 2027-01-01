import { useState } from 'react';
import { beforeAll, describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  PracticeSessionConflictMessages,
  PracticeSessionConflictReasons,
} from '@/src/application/errors';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';

import {
  createQuestionResponse,
  createReviewResponse,
  createReviewRow,
} from './practice-session-page-model.browser.fixtures';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  errorResult,
  getCompletedSessionQuestionsWithFeedbackMock,
  getPracticeSessionReviewMock,
  getPracticeSessionSummaryMock,
  getSessionQuestionMock,
  PracticeSessionPageModelNavigationProbe,
  PracticeSessionPageModelSummaryProbe,
  PracticeSessionPageModelViewProbe,
  setupPracticeSessionPageModelBrowserSpec,
  submitAnswerMock,
} from './use-practice-session-page-model-test-helpers';

setupPracticeSessionPageModelBrowserSpec();

let usePracticeSessionPageModel: typeof import('./use-practice-session-page-model').usePracticeSessionPageModel;

const BROWSER_SESSION_2_ID = crypto.randomUUID();

beforeAll(async () => {
  ({ usePracticeSessionPageModel } = await import(
    './use-practice-session-page-model'
  ));
});

function mockTutorSummary(sessionId = BROWSER_SESSION_ID) {
  return ok({
    sessionId,
    endedAt: '2026-02-07T00:20:00.000Z',
    mode: 'tutor' as const,
    questionCount: 2,
    totals: {
      answered: 1,
      scored: 2,
      correct: 1,
      accuracy: 0.5,
      durationSeconds: 1200,
    },
  });
}

function mockTutorReview(sessionId = BROWSER_SESSION_ID) {
  getPracticeSessionReviewMock.mockResolvedValue(
    ok(
      createReviewResponse({
        sessionId,
        mode: 'tutor',
        totalCount: 2,
        answeredCount: 1,
        markedCount: 0,
        rows: [
          createReviewRow({ questionId: BROWSER_QUESTION_1_ID, order: 1 }),
        ],
      }),
    ),
  );
}

function mockCompletedSessionQuestionsWithFeedback(
  sessionId = BROWSER_SESSION_ID,
) {
  getCompletedSessionQuestionsWithFeedbackMock.mockResolvedValue(
    ok({
      sessionId,
      mode: 'tutor',
      totalCount: 2,
      answeredCount: 1,
      markedCount: 0,
      rows: [
        {
          isAvailable: true,
          availability: 'available',
          superseded: false,
          answerKeyChanged: false,
          questionId: BROWSER_QUESTION_1_ID,
          slug: 'question-1',
          stemMd: 'Question 1',
          difficulty: 'easy',
          order: 1,
          isAnswered: true,
          isCorrect: true,
          isOmitted: false,
          markedForReview: false,
          choices: [
            { id: BROWSER_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
          ],
          selectedChoiceId: BROWSER_CHOICE_1_ID,
          correctChoiceId: BROWSER_CHOICE_1_ID,
          explanationMd: 'Because A is correct.',
          referenceMd: null,
          choiceExplanations: [],
        },
      ],
    }),
  );
}

function alreadyEndedConflict() {
  return errorResult('CONFLICT', PracticeSessionConflictMessages.AlreadyEnded, {
    reason: PracticeSessionConflictReasons.AlreadyEnded,
  });
}

function mockActiveTutorQuestionThenEndedConflict() {
  getSessionQuestionMock
    .mockResolvedValueOnce(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'tutor',
            deadlineAt: null,
            remainingMs: null,
            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      ),
    )
    .mockResolvedValue(alreadyEndedConflict());
}

function getActiveView(output: ReturnType<typeof usePracticeSessionPageModel>) {
  if (output.summary) return 'summary';
  if (output.question) return 'question';
  return '';
}

function MutableSessionRecoveryProbe() {
  const [sessionId, setSessionId] = useState(BROWSER_SESSION_ID);
  const output = usePracticeSessionPageModel(sessionId);

  return (
    <>
      <div data-testid="current-session-id">{sessionId}</div>
      <div data-testid="active-view">{getActiveView(output)}</div>
      <div data-testid="question-id">{output.question?.questionId ?? ''}</div>
      <div data-testid="summary-session-id">
        {output.summary?.sessionId ?? ''}
      </div>
      <button
        type="button"
        onClick={() => output.onSelectChoice(BROWSER_CHOICE_1_ID, 'pointer')}
      >
        select-choice-1
      </button>
      <button
        type="button"
        onClick={() => {
          void output.onSubmit();
        }}
      >
        submit-answer
      </button>
      <button type="button" onClick={() => setSessionId(BROWSER_SESSION_2_ID)}>
        switch-session
      </button>
    </>
  );
}

describe('usePracticeSessionPageModel ended-session conflict recovery', () => {
  it('shows the summary when loading a tutor question reports an AlreadyEnded conflict', async () => {
    getPracticeSessionSummaryMock.mockResolvedValueOnce(mockTutorSummary());
    getSessionQuestionMock.mockResolvedValue(alreadyEndedConflict());
    mockTutorReview();

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(1);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-mode'))
      .toMatchTextContent('tutor');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent(/^$/);
  });

  it('keeps the generic load error when ended-session recovery still reports an active session', async () => {
    getPracticeSessionSummaryMock.mockResolvedValue(
      errorResult('CONFLICT', 'Practice session has not ended'),
    );
    getSessionQuestionMock.mockResolvedValue(alreadyEndedConflict());

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(1);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent(PracticeSessionConflictMessages.AlreadyEnded);
  });

  it('keeps the generic load error when ended-session recovery summary re-read throws', async () => {
    getPracticeSessionSummaryMock.mockRejectedValueOnce(
      new Error('Summary recovery failed'),
    );
    getSessionQuestionMock.mockResolvedValue(alreadyEndedConflict());

    const screen = await render(<PracticeSessionPageModelSummaryProbe />);

    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(1);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('load-status'))
      .toMatchTextContent('error');
    await expect
      .element(screen.getByTestId('error-message'))
      .toMatchTextContent(PracticeSessionConflictMessages.AlreadyEnded);
  });

  it('shows the summary when tutor answer submit reports an AlreadyEnded conflict', async () => {
    getPracticeSessionSummaryMock.mockResolvedValueOnce(mockTutorSummary());
    mockActiveTutorQuestionThenEndedConflict();
    submitAnswerMock.mockResolvedValue(alreadyEndedConflict());
    mockTutorReview();

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'submit-answer' }).click();

    await expect.poll(() => submitAnswerMock.mock.calls.length > 0).toBe(true);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);
    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-answered-count'))
      .toMatchTextContent('1');
  });

  it('deduplicates concurrent ended-session summary recovery requests', async () => {
    const recoverySummary =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockImplementation(
      () => recoverySummary.promise,
    );
    mockActiveTutorQuestionThenEndedConflict();
    submitAnswerMock.mockResolvedValue(alreadyEndedConflict());
    mockTutorReview();

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'submit-answer' }).click();
    await screen.getByRole('button', { name: 'next-question' }).click();

    await expect.poll(() => submitAnswerMock.mock.calls.length).toBe(1);
    await expect.poll(() => getSessionQuestionMock.mock.calls.length).toBe(2);
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);

    recoverySummary.resolve(mockTutorSummary());

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(1);
  });

  it('does not let stale ended-session recovery overwrite a newer question load', async () => {
    const recoverySummary =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock.mockImplementation(
      () => recoverySummary.promise,
    );
    getSessionQuestionMock
      .mockResolvedValueOnce(
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_1_ID,
            session: {
              mode: 'tutor',
              deadlineAt: null,
              remainingMs: null,
              index: 0,
              total: 2,
              isMarkedForReview: false,
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        ok(
          createQuestionResponse({
            questionId: BROWSER_QUESTION_2_ID,
            session: {
              mode: 'tutor',
              deadlineAt: null,
              remainingMs: null,
              index: 1,
              total: 2,
              isMarkedForReview: false,
            },
          }),
        ),
      );
    submitAnswerMock.mockResolvedValue(alreadyEndedConflict());
    mockTutorReview();

    const screen = await render(<PracticeSessionPageModelNavigationProbe />);

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'submit-answer' }).click();
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);

    await screen.getByRole('button', { name: 'next-question' }).click();
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);

    recoverySummary.resolve(mockTutorSummary());

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('question');
    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_2_ID);
  });

  it('does not let stale ended-session recovery overwrite a newer session summary', async () => {
    const recoverySummary =
      createDeferred<
        Awaited<ReturnType<typeof getPracticeSessionSummaryMock>>
      >();
    getPracticeSessionSummaryMock
      .mockImplementationOnce(() => recoverySummary.promise)
      .mockResolvedValueOnce(mockTutorSummary(BROWSER_SESSION_2_ID));
    getSessionQuestionMock.mockResolvedValueOnce(
      ok(
        createQuestionResponse({
          questionId: BROWSER_QUESTION_1_ID,
          session: {
            mode: 'tutor',
            deadlineAt: null,
            remainingMs: null,
            index: 0,
            total: 2,
            isMarkedForReview: false,
          },
        }),
      ),
    );
    submitAnswerMock.mockResolvedValue(alreadyEndedConflict());
    mockTutorReview(BROWSER_SESSION_2_ID);
    mockCompletedSessionQuestionsWithFeedback(BROWSER_SESSION_2_ID);

    const screen = await render(<MutableSessionRecoveryProbe />);

    await expect
      .element(screen.getByTestId('question-id'))
      .toMatchTextContent(BROWSER_QUESTION_1_ID);
    await screen.getByRole('button', { name: 'select-choice-1' }).click();
    await screen.getByRole('button', { name: 'submit-answer' }).click();
    await expect
      .poll(() => getPracticeSessionSummaryMock.mock.calls.length)
      .toBe(1);

    getSessionQuestionMock.mockResolvedValueOnce(
      ok({ stage: 'over', mode: 'tutor' }),
    );
    await screen.getByRole('button', { name: 'switch-session' }).click();
    await expect
      .element(screen.getByTestId('summary-session-id'))
      .toMatchTextContent(BROWSER_SESSION_2_ID);

    recoverySummary.resolve(mockTutorSummary(BROWSER_SESSION_ID));

    await expect
      .element(screen.getByTestId('active-view'))
      .toMatchTextContent('summary');
    await expect
      .element(screen.getByTestId('summary-session-id'))
      .toMatchTextContent(BROWSER_SESSION_2_ID);
  });

  it('retires the tutor question when answer submission confirms an end but results fail to load', async () => {
    mockActiveTutorQuestionThenEndedConflict();
    mockTutorReview();
    submitAnswerMock.mockResolvedValueOnce(alreadyEndedConflict());
    getPracticeSessionSummaryMock
      .mockRejectedValueOnce(new Error('Results unavailable'))
      .mockResolvedValueOnce(mockTutorSummary());

    const screen = await render(<PracticeSessionPageModelViewProbe />);
    const choice = screen.getByRole('radio', { name: 'Option A' });
    await choice.click();
    await expect
      .element(screen.getByRole('alert'))
      .toMatchTextContent(PracticeSessionConflictMessages.AlreadyEnded);
    await expect.element(choice).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'End session' }))
      .not.toBeInTheDocument();

    await screen.getByRole('button', { name: 'Try again' }).click();
    await expect
      .element(screen.getByRole('heading', { name: 'Session Summary' }))
      .toBeVisible();
    expect(submitAnswerMock).toHaveBeenCalledTimes(1);
    expect(getSessionQuestionMock).toHaveBeenCalledTimes(1);
    expect(getPracticeSessionSummaryMock).toHaveBeenCalledTimes(2);
  });
});
