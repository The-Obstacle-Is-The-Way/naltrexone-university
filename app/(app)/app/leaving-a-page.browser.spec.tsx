import { Activity, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, type RenderResult, render } from 'vitest-browser-react';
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
const startPracticeSession = vi.mocked(practiceActions.startPracticeSession);
const discardPracticeSession = vi.mocked(
  practiceActions.discardPracticeSession,
);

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
  vi.mocked(questionViewActions.getQuestionBySlug).mockResolvedValue(
    ok({
      questionId,
      slug: 'q-1',
      stemMd: 'Stem',
      difficulty: 'easy',
      choices,
      availability: 'available',
      superseded: false,
      answerKeyChanged: false,
    }),
  );
  vi.mocked(questionViewActions.getPreviousAttempt).mockResolvedValue(
    ok({
      kind: 'attempt',
      ...answer,
      selectedChoiceId: choiceId,
      answeredAt: '2026-12-01T00:00:00.000Z',
      sessionMode: null,
      isOmitted: false,
    }),
  );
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

type Refusal = Promise<ActionResult<never>>;

async function choose(screen: RenderResult) {
  await screen.getByText('Choice Alpha').click();
}

const quick = <QuickPracticeClient />;
const standalone = <QuestionPageClient slug="q-1" />;
const reviewed = (
  <QuestionPageClient slug="q-1" mode="review" attemptId={answer.attemptId} />
);
const practice = <PracticePageClient />;

// One row for each control on these pages that saves or sends something: the
// steps that lead to it, and the request it sends. Add a row with a new control.
const controls: {
  where: string;
  page: ReactNode;
  setup?: () => void;
  steps?: (screen: RenderResult) => Promise<void>;
  button: string;
  hold: (reply: Refusal) => unknown;
}[] = [
  {
    where: 'quick practice',
    page: quick,
    steps: choose,
    button: 'Next',
    hold: (reply) => getNextQuestion.mockReturnValueOnce(reply),
  },
  {
    where: 'quick practice',
    page: quick,
    steps: choose,
    button: 'Bookmark',
    hold: (reply) => setBookmark.mockReturnValueOnce(reply),
  },
  {
    where: 'quick practice',
    page: quick,
    steps: choose,
    button: 'Mark as helpful',
    hold: (reply) => rateQuestion.mockReturnValueOnce(reply),
  },
  {
    where: 'a question',
    page: standalone,
    steps: choose,
    button: 'Submit',
    hold: (reply) => submitAnswer.mockReturnValueOnce(reply),
  },
  {
    where: 'a reviewed question',
    page: reviewed,
    button: 'Bookmark',
    hold: (reply) => setBookmark.mockReturnValueOnce(reply),
  },
  {
    where: 'a reviewed question',
    page: reviewed,
    button: 'Mark as helpful',
    hold: (reply) => rateQuestion.mockReturnValueOnce(reply),
  },
  {
    where: 'the practice page',
    page: practice,
    button: 'Start session',
    hold: (reply) => startPracticeSession.mockReturnValueOnce(reply),
  },
  {
    where: 'the practice page',
    page: practice,
    setup: () => {
      vi.mocked(practiceActions.getIncompletePracticeSession).mockResolvedValue(
        ok({
          sessionId: crypto.randomUUID(),
          mode: 'exam',
          answeredCount: 0,
          totalCount: 20,
          startedAt: '2026-12-31T00:00:00.000Z',
        }),
      );
    },
    steps: async (screen) => {
      await screen.getByRole('button', { name: 'Abandon session' }).click();
    },
    button: 'Abandon anyway',
    hold: (reply) => discardPracticeSession.mockReturnValueOnce(reply),
  },
];

// Next keeps the last few pages a learner leaves inside a hidden Activity.
function shown(page: ReactNode, mode: 'visible' | 'hidden') {
  return <Activity mode={mode}>{page}</Activity>;
}

test.each(controls)(
  '$button on $where works again when its reply arrives after the learner leaves',
  async ({ page, setup, steps, button, hold }) => {
    setup?.();
    const reply = createDeferred<ActionResult<never>>();
    const screen = await render(shown(page, 'visible'));
    await steps?.(screen);
    const control = screen.getByRole('button', { name: button, exact: true });
    await expect.element(control).toBeEnabled();
    hold(reply.promise);
    await control.click();

    await screen.rerender(shown(page, 'hidden'));
    reply.resolve({
      ok: false,
      error: { code: 'RATE_LIMITED', message: 'Too many requests.' },
    });
    // Let the page finish with the reply before it is shown again.
    await new Promise((resolve) => setTimeout(resolve));
    await screen.rerender(shown(page, 'visible'));

    await steps?.(screen);
    await expect.element(control).toBeEnabled();
  },
);
