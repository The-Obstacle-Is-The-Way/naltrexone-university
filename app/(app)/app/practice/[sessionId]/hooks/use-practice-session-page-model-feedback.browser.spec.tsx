import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import * as feedbackActions from '@/src/adapters/controllers/question-feedback-actions';
import * as feedbackController from '@/src/adapters/controllers/question-feedback-controller';
import {
  FakeAttemptRepository,
  FakeAuthGateway,
  FakeIdempotencyKeyRepository,
  FakeLogger,
  FakePracticeSessionRepository,
  FakeQuestionFeedbackRepository,
  FakeQuestionRepository,
  FakeRateLimiter,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import {
  CheckEntitlementUseCase,
  GetQuestionRatingUseCase,
  RateQuestionUseCase,
  SubmitQuestionReportUseCase,
} from '@/src/application/use-cases';
import {
  createAttempt,
  createPracticeSession,
  createQuestion,
  createSubscription,
  createUser,
} from '@/src/domain/test-helpers';
import { answeredOutcome } from '@/src/domain/value-objects';
import { ok } from '@/tests/test-helpers/ok';
import {
  createQuestionResponse,
  createReviewResponse,
} from './practice-session-page-model.browser.fixtures';
import {
  BROWSER_ATTEMPT_1_ID,
  BROWSER_CHOICE_1_ID,
  BROWSER_CHOICE_2_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_SESSION_ID,
  CHOICE_1,
  CHOICE_2,
  getSessionQuestionMock,
  mockBookmarksAndReview,
  PracticeSessionPageModelViewProbe,
  setupPracticeSessionPageModelBrowserSpec,
  submitAnswerMock,
} from './use-practice-session-page-model-test-helpers';

vi.mock('@/src/adapters/controllers/question-feedback-actions', { spy: true });

setupPracticeSessionPageModelBrowserSpec();

const GRADED = {
  correctChoiceId: BROWSER_CHOICE_1_ID,
  explanationMd: 'Because',
  referenceMd: null,
  choiceExplanations: [],
};

/**
 * Sends the page's ratings and reports through the real controller and use
 * cases. Stubs hid two requests that the server refused: a made-up attempt ID
 * (BUG-403) and a report with no details (BUG-406).
 */
function connectFeedbackToServer(): FakeQuestionFeedbackRepository {
  const now = () => new Date('2027-01-01T00:00:00.000Z');
  const user = createUser();
  const feedback = new FakeQuestionFeedbackRepository([], now);
  const questions = new FakeQuestionRepository([
    createQuestion({ id: BROWSER_QUESTION_1_ID }),
  ]);
  const attempts = new FakeAttemptRepository([
    createAttempt({
      id: BROWSER_ATTEMPT_1_ID,
      userId: user.id,
      questionId: BROWSER_QUESTION_1_ID,
      practiceSessionId: BROWSER_SESSION_ID,
      outcome: answeredOutcome(BROWSER_CHOICE_1_ID),
    }),
  ]);
  const sessions = new FakePracticeSessionRepository([
    createPracticeSession({
      id: BROWSER_SESSION_ID,
      userId: user.id,
      mode: 'tutor',
      questionIds: [BROWSER_QUESTION_1_ID],
    }),
  ]);
  const deps: feedbackController.QuestionFeedbackControllerDeps = {
    authGateway: new FakeAuthGateway(user),
    logger: new FakeLogger(),
    rateLimiter: new FakeRateLimiter(),
    idempotencyKeyRepository: new FakeIdempotencyKeyRepository(now),
    checkEntitlementUseCase: new CheckEntitlementUseCase(
      new FakeSubscriptionRepository([
        createSubscription({
          userId: user.id,
          status: 'active',
          currentPeriodEnd: new Date('2027-02-01T00:00:00.000Z'),
        }),
      ]),
      now,
    ),
    getQuestionRatingUseCase: new GetQuestionRatingUseCase(feedback, questions),
    rateQuestionUseCase: new RateQuestionUseCase(
      feedback,
      questions,
      attempts,
      sessions,
    ),
    submitQuestionReportUseCase: new SubmitQuestionReportUseCase(
      feedback,
      questions,
      attempts,
      sessions,
    ),
    now,
  };
  vi.mocked(feedbackActions.getQuestionRating).mockImplementation((input) =>
    feedbackController.getQuestionRating(input, deps),
  );
  vi.mocked(feedbackActions.rateQuestion).mockImplementation((input) =>
    feedbackController.rateQuestion(input, deps),
  );
  vi.mocked(feedbackActions.submitQuestionReport).mockImplementation((input) =>
    feedbackController.submitQuestionReport(input, deps),
  );
  return feedback;
}

function mockTutorQuestion(answer: 'unanswered' | 'reopened') {
  getSessionQuestionMock.mockResolvedValue(
    ok(
      createQuestionResponse({
        questionId: BROWSER_QUESTION_1_ID,
        choices: [CHOICE_1, CHOICE_2],
        session: {
          mode: 'tutor',
          index: 0,
          total: 1,
          isMarkedForReview: false,
          ...(answer === 'reopened'
            ? {
                latestSelectedChoiceId: BROWSER_CHOICE_2_ID,
                latestIsCorrect: false,
                previousSubmission: GRADED,
              }
            : {}),
        },
      }),
    ),
  );
  submitAnswerMock.mockResolvedValue(
    ok({ attemptId: BROWSER_ATTEMPT_1_ID, isCorrect: true, ...GRADED }),
  );
  mockBookmarksAndReview(
    createReviewResponse({
      mode: 'tutor',
      totalCount: 1,
      answeredCount: answer === 'reopened' ? 1 : 0,
      markedCount: 0,
    }),
  );
}

describe('usePracticeSessionPageModel feedback', () => {
  let feedback: FakeQuestionFeedbackRepository;

  beforeEach(() => {
    feedback = connectFeedbackToServer();
  });

  it('saves a rating of an answer reopened from its session', async () => {
    mockTutorQuestion('reopened');
    const screen = await render(<PracticeSessionPageModelViewProbe />);

    await screen.getByRole('button', { name: 'Mark as helpful' }).click();

    await expect.element(screen.getByText('Rating saved')).toBeVisible();
    expect(feedback.recordCalls).toMatchObject([
      {
        kind: 'rating',
        rating: 'helpful',
        questionId: BROWSER_QUESTION_1_ID,
        practiceSessionId: BROWSER_SESSION_ID,
        attemptId: null,
      },
    ]);
  });

  it('sends a report about an answer reopened from its session', async () => {
    mockTutorQuestion('reopened');
    const screen = await render(<PracticeSessionPageModelViewProbe />);

    await screen.getByRole('button', { name: 'Give feedback' }).click();
    const form = screen.getByRole('dialog');
    await form.getByRole('radio', { name: 'Ambiguous wording' }).click();
    await form.getByRole('textbox').fill('The stem is unclear.');
    await form.getByRole('button', { name: 'Submit feedback' }).click();

    await expect
      .poll(() => feedback.recordCalls)
      .toMatchObject([
        {
          kind: 'report',
          comment: 'The stem is unclear.',
          questionId: BROWSER_QUESTION_1_ID,
          practiceSessionId: BROWSER_SESSION_ID,
          attemptId: null,
        },
      ]);
  });

  it('sends a report with no details', async () => {
    mockTutorQuestion('unanswered');
    const screen = await render(<PracticeSessionPageModelViewProbe />);

    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.getByRole('button', { name: 'Give feedback' }).click();
    const form = screen.getByRole('dialog');
    await form.getByRole('radio', { name: 'Typo or formatting' }).click();
    await form.getByRole('button', { name: 'Submit feedback' }).click();

    await expect
      .poll(() => feedback.recordCalls)
      .toMatchObject([
        { kind: 'report', category: 'typo_formatting', comment: null },
      ]);
  });

  it('names the attempt when rating a question just answered', async () => {
    mockTutorQuestion('unanswered');
    const screen = await render(<PracticeSessionPageModelViewProbe />);

    await screen.getByRole('radio', { name: 'Option A' }).click();
    await screen.getByRole('button', { name: 'Mark as helpful' }).click();

    await expect.element(screen.getByText('Rating saved')).toBeVisible();
    expect(feedback.recordCalls).toMatchObject([
      { kind: 'rating', attemptId: BROWSER_ATTEMPT_1_ID },
    ]);
  });
});
