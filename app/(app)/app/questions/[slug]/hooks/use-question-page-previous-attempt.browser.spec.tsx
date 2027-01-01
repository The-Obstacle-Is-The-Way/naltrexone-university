import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import type {
  LoadState,
  SessionUnansweredReveal,
} from '@/app/(app)/app/questions/[slug]/question-page-logic';
import * as reportClientError from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import type { GetPreviousAttemptOutput } from '@/src/application/use-cases/get-previous-attempt';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import {
  QUESTION_PAGE_ATTEMPT_1_ID,
  QUESTION_PAGE_CHOICE_1_ID,
  QUESTION_PAGE_CHOICE_2_ID,
  QUESTION_PAGE_QUESTION_1_ID,
} from './question-page-model.browser.fixtures';
import { useQuestionPagePreviousAttempt } from './use-question-page-previous-attempt';

vi.mock('@/src/adapters/controllers/question-view-actions', { spy: true });
vi.mock('@/lib/report-client-error', { spy: true });

const getPreviousAttempt = vi.mocked(questionViewActions.getPreviousAttempt);
const reportClientErrorSpy = vi.mocked(reportClientError.reportClientError);

const defaultQuestion: GetQuestionBySlugOutput = {
  questionId: QUESTION_PAGE_QUESTION_1_ID,
  slug: 'q-1',
  stemMd: 'Stem',
  difficulty: 'easy',
  availability: 'available',
  superseded: false,
  answerKeyChanged: false,
  review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
  choices: [
    { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
    { id: QUESTION_PAGE_CHOICE_2_ID, label: 'B', textMd: 'Choice B' },
  ],
};

const savedAnswer: GetPreviousAttemptOutput = {
  kind: 'attempt',
  sessionMode: null,
  attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
  selectedChoiceId: QUESTION_PAGE_CHOICE_2_ID,
  isOmitted: false,
  isCorrect: true,
  correctChoiceId: QUESTION_PAGE_CHOICE_2_ID,
  explanationMd: 'Because.',
  referenceMd: null,
  choiceExplanations: [],
  answeredAt: '2026-02-01T00:00:00.000Z',
};

function Probe({
  mode,
  attemptId,
  sessionId,
  loadStatus = 'ready',
  question = defaultQuestion,
  onRender,
}: {
  mode?: 'review' | null;
  attemptId?: string;
  sessionId?: string;
  loadStatus?: 'loading' | 'ready' | 'error';
  question?: GetQuestionBySlugOutput | null;
  onRender?: (snapshot: {
    mode?: 'review' | null | undefined;
    isLoadingPreviousAttempt: boolean;
    reviewHydrationState: string | null;
  }) => void;
}) {
  const [selectedChoiceId, setSelectedChoiceId] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<SubmitAnswerOutput | null>(
    null,
  );
  const [sessionUnansweredReveal, setSessionUnansweredReveal] =
    useState<SessionUnansweredReveal | null>(null);
  const loadState: LoadState =
    loadStatus === 'error'
      ? { status: 'error', message: 'Load failed' }
      : { status: loadStatus };

  const output = useQuestionPagePreviousAttempt({
    mode,
    attemptId,
    sessionId,
    loadState,
    question,
    setSelectedChoiceId,
    setSubmitResult,
    setSessionUnansweredReveal,
    isMounted: () => true,
    startTransition: (fn) => fn(),
  });

  onRender?.({
    mode,
    isLoadingPreviousAttempt: output.isLoadingPreviousAttempt,
    reviewHydrationState: output.reviewHydrationState,
  });

  return (
    <>
      <div data-testid="selected-choice">{selectedChoiceId ?? ''}</div>
      <div data-testid="attempt-id">{submitResult?.attemptId ?? ''}</div>
      <div data-testid="unanswered-reveal-correct-choice">
        {sessionUnansweredReveal?.correctChoiceId ?? ''}
      </div>
      <div data-testid="is-loading-previous-attempt">
        {output.isLoadingPreviousAttempt ? 'true' : 'false'}
      </div>
      <div data-testid="review-hydration-state">
        {output.reviewHydrationState ?? ''}
      </div>
      <div data-testid="review-session-mode">
        {output.reviewSessionMode ?? ''}
      </div>
      <button
        type="button"
        data-testid="reset-review-hydration-state"
        onClick={output.resetReviewHydrationState}
      >
        Reset review hydration state
      </button>
    </>
  );
}

describe('useQuestionPagePreviousAttempt (browser)', () => {
  beforeEach(() => {
    reportClientErrorSpy.mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  it('loads previous attempt and pre-populates state in review mode', async () => {
    getPreviousAttempt.mockResolvedValue(ok(savedAnswer));

    const screen = await render(<Probe mode="review" />);

    await expect
      .element(screen.getByTestId('selected-choice'))
      .toMatchTextContent(QUESTION_PAGE_CHOICE_2_ID);
    await expect
      .element(screen.getByTestId('attempt-id'))
      .toMatchTextContent(QUESTION_PAGE_ATTEMPT_1_ID);
    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('attempt');

    // BUG-401: the attempt the question was read for. The latest may be newer.
    expect(getPreviousAttempt).toHaveBeenCalledExactlyOnceWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
      attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
    });
  });

  it('reads the named session, whose unanswered item has no attempt', async () => {
    const sessionId = crypto.randomUUID();
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'session_unanswered',
        sessionMode: 'tutor',
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
      }),
    );

    const screen = await render(
      <Probe
        mode="review"
        sessionId={sessionId}
        question={{ ...defaultQuestion, review: { attemptId: null } }}
      />,
    );

    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('session_unanswered');
    expect(getPreviousAttempt).toHaveBeenCalledExactlyOnceWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
      sessionId,
    });
  });

  // A page can outlive a rollback to a release that does not name the attempt.
  it('asks for the latest answer when the server names no attempt', async () => {
    getPreviousAttempt.mockResolvedValue(ok(savedAnswer));
    const { review: _review, ...olderReply } = defaultQuestion;

    const screen = await render(
      <Probe mode="review" question={olderReply as GetQuestionBySlugOutput} />,
    );

    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('attempt');
    expect(getPreviousAttempt).toHaveBeenCalledExactlyOnceWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
    });
  });

  it('reads nothing when the learner had no attempt to review', async () => {
    const screen = await render(
      <Probe
        mode="review"
        question={{ ...defaultQuestion, review: { attemptId: null } }}
      />,
    );

    await expect
      .element(screen.getByTestId('is-loading-previous-attempt'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('no_prior_attempt');
    expect(getPreviousAttempt).not.toHaveBeenCalled();
  });

  it('forgets an exam’s review when the next review has no attempt', async () => {
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'session_unanswered',
        sessionMode: 'exam',
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
      }),
    );
    const unanswered = { ...defaultQuestion, review: { attemptId: null } };
    const screen = await render(
      <Probe
        mode="review"
        sessionId={crypto.randomUUID()}
        question={unanswered}
      />,
    );
    await expect
      .element(screen.getByTestId('review-session-mode'))
      .toMatchTextContent('exam');

    await screen.rerender(<Probe mode="review" question={unanswered} />);

    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('no_prior_attempt');
    await expect
      .element(screen.getByTestId('review-session-mode'))
      .toMatchTextContent(/^$/);
  });

  // Back from the current version to its review: until the review's question
  // arrives, the page still holds the one it loaded outside review.
  it('waits for the review’s own question after the page enters review', async () => {
    getPreviousAttempt.mockReturnValue(new Promise(() => undefined));
    const outsideReview = { ...defaultQuestion, review: null };
    const screen = await render(<Probe question={outsideReview} />);

    await screen.rerender(<Probe mode="review" question={outsideReview} />);
    // The first render after the change shows loading whatever the state is.
    await screen.rerender(<Probe mode="review" question={outsideReview} />);

    await expect
      .element(screen.getByTestId('is-loading-previous-attempt'))
      .toMatchTextContent('true');
    expect(getPreviousAttempt).not.toHaveBeenCalled();

    await screen.rerender(<Probe mode="review" question={defaultQuestion} />);

    await expect.poll(() => getPreviousAttempt.mock.calls.length).toBe(1);
    await expect
      .element(screen.getByTestId('is-loading-previous-attempt'))
      .toMatchTextContent('true');
  });

  it('shows review loading state on the first render after mode changes to review', async () => {
    const deferred =
      createDeferred<
        ActionResult<{
          kind: 'attempt';
          sessionMode: 'tutor' | 'exam' | null;
          attemptId: string;
          selectedChoiceId: string;
          isOmitted: boolean;
          isCorrect: boolean;
          correctChoiceId: string;
          explanationMd: string | null;
          referenceMd: string | null;
          choiceExplanations: [];
          answeredAt: string;
        }>
      >();
    getPreviousAttempt.mockReturnValue(deferred.promise);

    const reviewSnapshots: Array<{
      mode?: 'review' | null | undefined;
      isLoadingPreviousAttempt: boolean;
      reviewHydrationState: string | null;
    }> = [];

    function Wrapper() {
      const [mode, setMode] = useState<'review' | null>(null);

      return (
        <>
          <Probe
            mode={mode}
            onRender={(snapshot) => {
              if (snapshot.mode === 'review') {
                reviewSnapshots.push(snapshot);
              }
            }}
          />
          <button
            type="button"
            data-testid="set-review-mode"
            onClick={() => setMode('review')}
          >
            Set review mode
          </button>
        </>
      );
    }

    const screen = await render(<Wrapper />);

    await expect
      .element(screen.getByTestId('is-loading-previous-attempt'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent(/^$/);

    await screen.getByTestId('set-review-mode').click();

    expect(reviewSnapshots[0]).toEqual({
      mode: 'review',
      isLoadingPreviousAttempt: true,
      reviewHydrationState: 'no_prior_attempt',
    });

    deferred.resolve(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_2_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_2_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    await deferred.promise;
  });

  it('ignores an in-flight previous-attempt response after reset', async () => {
    const deferred =
      createDeferred<
        ActionResult<{
          kind: 'attempt';
          sessionMode: 'tutor' | 'exam' | null;
          attemptId: string;
          selectedChoiceId: string;
          isOmitted: boolean;
          isCorrect: boolean;
          correctChoiceId: string;
          explanationMd: string | null;
          referenceMd: string | null;
          choiceExplanations: [];
          answeredAt: string;
        }>
      >();
    getPreviousAttempt.mockReturnValue(deferred.promise);

    const screen = await render(<Probe mode="review" />);

    await expect
      .element(screen.getByTestId('is-loading-previous-attempt'))
      .toMatchTextContent('true');

    await screen.getByTestId('reset-review-hydration-state').click();

    await expect
      .element(screen.getByTestId('is-loading-previous-attempt'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('no_prior_attempt');

    deferred.resolve(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_2_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_2_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    await deferred.promise;
    await new Promise((resolve) => setTimeout(resolve, 10));

    await expect
      .element(screen.getByTestId('selected-choice'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('attempt-id'))
      .toMatchTextContent(/^$/);
    await expect
      .element(screen.getByTestId('review-hydration-state'))
      .toMatchTextContent('no_prior_attempt');
  });
});
