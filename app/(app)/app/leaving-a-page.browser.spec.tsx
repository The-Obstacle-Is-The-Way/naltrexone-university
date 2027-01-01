import { Activity, type ReactNode } from 'react';
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import { cleanup, type RenderResult, render } from 'vitest-browser-react';
import { NotificationProvider } from '@/components/ui/notification-provider';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import * as feedbackActions from '@/src/adapters/controllers/question-feedback-actions';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import * as tagActions from '@/src/adapters/controllers/tag-actions';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import PracticePageClient from './practice/practice-page-client';
import QuickPracticeClient from './practice/quick/quick-practice-client';
import QuestionPageClient from './questions/[slug]/question-page-client';

const { noSearchParams } = vi.hoisted(() => ({
  noSearchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => noSearchParams,
}));
vi.mock('@/src/adapters/controllers/bookmark-actions', { spy: true });
vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-feedback-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-view-actions', { spy: true });
vi.mock('@/src/adapters/controllers/tag-actions', { spy: true });

const getNextQuestion = vi.mocked(questionActions.getNextQuestion);
const submitAnswer = vi.mocked(questionActions.submitAnswer);
const setBookmark = vi.mocked(bookmarkActions.setBookmark);
const rateQuestion = vi.mocked(feedbackActions.rateQuestion);
const submitQuestionReport = vi.mocked(feedbackActions.submitQuestionReport);
const getPreviousAttempt = vi.mocked(questionViewActions.getPreviousAttempt);
const startPracticeSession = vi.mocked(practiceActions.startPracticeSession);
const discardPracticeSession = vi.mocked(
  practiceActions.discardPracticeSession,
);
const endPracticeSession = vi.mocked(practiceActions.endPracticeSession);

const questionId = crypto.randomUUID();
const choiceId = crypto.randomUUID();
const choices = [
  { id: choiceId, label: 'A', textMd: 'Choice Alpha', sortOrder: 1 },
];
const answer = {
  attemptId: crypto.randomUUID(),
  isCorrect: true,
  correctChoiceId: choiceId,
  explanationMd: null,
  referenceMd: null,
  choiceExplanations: [],
};

const savedAnswer = ok({
  kind: 'attempt' as const,
  ...answer,
  selectedChoiceId: choiceId,
  answeredAt: '2026-12-01T00:00:00.000Z',
  sessionMode: null,
  isOmitted: false,
});

beforeEach(() => {
  getNextQuestion.mockResolvedValue(
    ok(createNextQuestion({ questionId, choices })),
  );
  submitAnswer.mockResolvedValue(ok(answer));
  vi.mocked(bookmarkActions.getBookmarkQuestionIds).mockResolvedValue(
    ok({ questionIds: [] }),
  );
  vi.mocked(bookmarkActions.getBookmarkStatus).mockResolvedValue(
    ok({ bookmarked: false }),
  );
  vi.mocked(feedbackActions.getQuestionRating).mockResolvedValue(
    ok({ rating: null }),
  );
  vi.mocked(questionViewActions.getQuestionBySlug).mockImplementation(
    async (input) =>
      ok({
        questionId,
        slug: 'q-1',
        stemMd: 'Stem',
        difficulty: 'easy',
        choices,
        availability: 'available',
        superseded: false,
        answerKeyChanged: false,
        review: (input as { review?: object }).review
          ? { attemptId: answer.attemptId }
          : null,
      }),
  );
  getPreviousAttempt.mockResolvedValue(savedAnswer);
  vi.mocked(practiceActions.countAvailableQuestionsByStatus).mockResolvedValue(
    ok({ counts: { unanswered: 1, incorrect: 0, bookmarked: 0 } }),
  );
  vi.mocked(practiceActions.countAvailableQuestions).mockResolvedValue(
    ok({ count: 50 }),
  );
  vi.mocked(practiceActions.getIncompletePracticeSession).mockResolvedValue(
    ok(null),
  );
  vi.mocked(tagActions.getTags).mockResolvedValue(ok({ rows: [] }));
});

afterEach(async () => {
  await cleanup();
  vi.resetAllMocks();
});

function refusal(): ActionResult<never> {
  return {
    ok: false,
    error: { code: 'RATE_LIMITED', message: 'Too many requests.' },
  };
}

function unfinishedSession(mode: 'exam' | 'tutor') {
  vi.mocked(practiceActions.getIncompletePracticeSession).mockResolvedValue(
    ok({
      sessionId: crypto.randomUUID(),
      mode,
      answeredCount: 0,
      totalCount: 20,
      startedAt: '2026-12-31T00:00:00.000Z',
    }),
  );
}

async function choose(screen: RenderResult) {
  await screen.getByText('Choice Alpha').click();
}

async function openAbandon(screen: RenderResult) {
  await screen.getByRole('button', { name: 'Abandon session' }).click();
}

async function openFeedback(screen: RenderResult) {
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Other' }).click();
}

const quick = <QuickPracticeClient />;
const standalone = <QuestionPageClient slug="q-1" />;
const reviewed = (
  <QuestionPageClient slug="q-1" mode="review" attemptId={answer.attemptId} />
);
const practice = <PracticePageClient />;

type When = 'before' | 'after';
type Steps = (screen: RenderResult, when?: When) => Promise<void>;

// One row for each control on these pages that saves or sends something: the
// steps that lead to it, and the request it sends. Add a row with a new control.
const controls: {
  name: string;
  where: string;
  page: ReactNode;
  setup?: () => void;
  steps?: Steps;
  /** The steps after coming back, when they differ. */
  stepsAgain?: Steps;
  find?: (screen: RenderResult) => ReturnType<RenderResult['getByRole']>;
  request: {
    mock: { calls: readonly unknown[] };
    mockReturnValueOnce: (reply: Promise<ActionResult<never>>) => unknown;
  };
}[] = [
  {
    name: 'an answer',
    where: 'quick practice',
    page: quick,
    find: (screen) => screen.getByRole('radio', { name: /Choice Alpha/ }),
    request: submitAnswer,
  },
  {
    name: 'Next',
    where: 'quick practice',
    page: quick,
    steps: choose,
    request: getNextQuestion,
  },
  {
    name: 'Bookmark',
    where: 'quick practice',
    page: quick,
    steps: choose,
    stepsAgain: async (screen, when) => {
      await choose(screen);
      // A refusal the learner sees turns the button off until they retry.
      if (when === 'after')
        await screen.getByRole('button', { name: 'Retry bookmarks' }).click();
    },
    request: setBookmark,
  },
  {
    name: 'Mark as helpful',
    where: 'quick practice',
    page: quick,
    steps: choose,
    request: rateQuestion,
  },
  {
    name: 'Submit feedback',
    where: 'quick practice',
    page: quick,
    steps: async (screen) => {
      // Coming back asks for a question again, which closes the form.
      await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
      await choose(screen);
      await openFeedback(screen);
    },
    request: submitQuestionReport,
  },
  {
    name: 'Submit',
    where: 'a question',
    page: standalone,
    steps: choose,
    request: submitAnswer,
  },
  {
    name: 'Bookmark',
    where: 'a reviewed question',
    page: reviewed,
    request: setBookmark,
  },
  {
    name: 'Mark as helpful',
    where: 'a reviewed question',
    page: reviewed,
    request: rateQuestion,
  },
  {
    name: 'Submit feedback',
    where: 'a reviewed question',
    page: reviewed,
    steps: openFeedback,
    // The form comes back as it was.
    stepsAgain: async () => {},
    request: submitQuestionReport,
  },
  {
    name: 'Start session',
    where: 'the practice page',
    page: practice,
    request: startPracticeSession,
  },
  {
    name: 'Abandon anyway',
    where: 'an unfinished exam',
    page: practice,
    setup: () => unfinishedSession('exam'),
    steps: openAbandon,
    request: discardPracticeSession,
  },
  {
    name: 'Abandon anyway',
    where: 'an unfinished tutor session',
    page: practice,
    setup: () => unfinishedSession('tutor'),
    steps: openAbandon,
    request: endPracticeSession,
  },
];

const cases = controls.flatMap((control) => {
  // An answer is sent in a transition, and React keeps a hidden page hidden
  // until that ends. Its reply always arrives before the learner is back.
  const whens: When[] =
    control.request === submitAnswer ? ['before'] : ['before', 'after'];
  return whens.map((when) => ({ ...control, when }));
});

// Next keeps the last few pages a learner leaves inside a hidden Activity.
function shown(page: ReactNode, mode: 'visible' | 'hidden') {
  return (
    <NotificationProvider>
      <Activity mode={mode}>
        <div data-testid="page">{page}</div>
      </Activity>
    </NotificationProvider>
  );
}

test.each(cases)(
  '$name on $where works again when its reply arrives $when the learner returns',
  async ({ name, page, setup, steps, stepsAgain, find, request, when }) => {
    setup?.();
    const reply = createDeferred<ActionResult<never>>();
    const settle = async () => {
      reply.resolve(refusal());
      // Let the page finish with the reply.
      await new Promise((resolve) => setTimeout(resolve));
    };
    // That transition also holds back later updates, so a failure here must not
    // leave an answer waiting for the next test.
    onTestFinished(settle);
    const screen = await render(shown(page, 'visible'));
    await steps?.(screen);
    const control =
      find?.(screen) ?? screen.getByRole('button', { name, exact: true });
    await expect.element(control).toBeEnabled();
    request.mockReturnValueOnce(reply.promise);
    await control.click();

    await screen.rerender(shown(page, 'hidden'));
    if (when === 'before') await settle();
    await screen.rerender(shown(page, 'visible'));
    if (when === 'after') {
      await expect.element(screen.getByTestId('page')).toBeVisible();
      await settle();
    }

    await (stepsAgain ?? steps)?.(screen, when);
    await expect.element(control).toBeEnabled();
    request.mockReturnValueOnce(Promise.resolve(refusal()));
    const sent = request.mock.calls.length;
    await control.click();
    await expect.poll(() => request.mock.calls.length).toBe(sent + 1);
  },
);

/** Comes back to the review, which first takes its buttons away to read again. */
async function leaveAndReturnToReview(screen: RenderResult) {
  const answerRead = createDeferred<typeof savedAnswer>();
  getPreviousAttempt.mockReturnValue(answerRead.promise);
  await screen.rerender(shown(reviewed, 'hidden'));
  await screen.rerender(shown(reviewed, 'visible'));
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  answerRead.resolve(savedAnswer);
}

test('keeps a half-written report for a learner who returns to a review', async () => {
  const screen = await render(shown(reviewed, 'visible'));
  await openFeedback(screen);
  const details = screen.getByRole('textbox', { name: /Add details/ });
  await details.fill('The stem does not say');

  await leaveAndReturnToReview(screen);

  await expect.element(details).toHaveValue('The stem does not say');
  await expect
    .element(screen.getByRole('radio', { name: 'Other' }))
    .toBeChecked();
});

test('closes a report that was stored while the learner was away', async () => {
  const reply = createDeferred<ActionResult<{ feedbackId: string }>>();
  submitQuestionReport.mockReturnValueOnce(reply.promise);
  const screen = await render(shown(reviewed, 'visible'));
  await openFeedback(screen);
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await screen.rerender(shown(reviewed, 'hidden'));
  reply.resolve(ok({ feedbackId: crypto.randomUUID() }));
  await new Promise((resolve) => setTimeout(resolve));
  await screen.rerender(shown(reviewed, 'visible'));

  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await expect
    .element(screen.getByRole('radio', { name: 'Other' }))
    .not.toBeChecked();
  // The thanks would have appeared over the page they had gone to.
  expect(screen.getByTestId('app-toast').elements()).toHaveLength(0);
});

test('says on the next page that a report was not stored', async () => {
  const reply = createDeferred<ActionResult<never>>();
  submitQuestionReport.mockReturnValueOnce(reply.promise);
  const screen = await render(shown(reviewed, 'visible'));
  await openFeedback(screen);
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await screen.rerender(shown(reviewed, 'hidden'));
  reply.resolve(refusal());

  await expect
    .element(screen.getByTestId('app-toast'))
    .toHaveTextContent(
      "Your earlier feedback wasn't sent. Check your connection and try again.",
    );
});

test('confirms a report whose reply arrives after the learner returns', async () => {
  const reply = createDeferred<ActionResult<{ feedbackId: string }>>();
  submitQuestionReport.mockReturnValueOnce(reply.promise);
  const screen = await render(shown(reviewed, 'visible'));
  await openFeedback(screen);
  const send = screen.getByRole('button', { name: 'Submit feedback' });
  await send.click();

  await leaveAndReturnToReview(screen);

  await expect.element(send).toBeDisabled();
  reply.resolve(ok({ feedbackId: crypto.randomUUID() }));
  await expect
    .element(screen.getByText('Thanks — our editors will take a look.'))
    .toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  expect(submitQuestionReport).toHaveBeenCalledTimes(1);
});
