// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { toQuestionRoute } from '@/lib/routes';
import { parseHtml } from '@/tests/shared/dom-helpers';
import {
  createBaseProps,
  fixtureSession123Id,
  getBottomActionBar,
  sharedSessionNavigation,
} from './question-page-client-test-helpers';

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));

type QuestionPageClientModule = typeof import('./question-page-client');
type QuestionViewProps = import('./question-page-client').QuestionViewProps;

let QuestionView: QuestionPageClientModule['QuestionView'];

beforeAll(async () => {
  ({ QuestionView } = await import('./question-page-client'));
});

const choiceId = crypto.randomUUID();

const question = {
  questionId: crypto.randomUUID(),
  slug: 'q2',
  stemMd: 'Question stem',
  difficulty: 'easy',
  availability: 'available',
  superseded: false,
  answerKeyChanged: false,
  review: { attemptId: crypto.randomUUID() },
  choices: [{ id: choiceId, label: 'A', textMd: 'Choice A' }],
} satisfies QuestionViewProps['question'];

const replacedQuestion = { ...question, superseded: true };

const answer = {
  attemptId: question.review.attemptId,
  isCorrect: true,
  correctChoiceId: choiceId,
  explanationMd: 'Explanation',
  referenceMd: null,
  choiceExplanations: [],
};

function renderReview(props: Partial<QuestionViewProps>) {
  return parseHtml(
    renderToStaticMarkup(
      <QuestionView
        {...createBaseProps()}
        mode="review"
        origin="history"
        sessionId={fixtureSession123Id}
        reviewSessionMode="tutor"
        sessionNavigation={sharedSessionNavigation}
        {...props}
      />,
    ),
  );
}

// BUG-400: the server grades a new answer on the current version, whose
// choices have their own IDs. A replaced version links there instead.
describe('a review of a version since replaced', () => {
  it.each<[string, Partial<QuestionViewProps>]>([
    ['a correct answer', { submitResult: answer }],
    ['an incorrect answer', { submitResult: { ...answer, isCorrect: false } }],
    [
      'an item left unanswered',
      { sessionUnansweredReveal: { ...answer, sessionMode: 'tutor' } },
    ],
    ['no answer to show', { reviewHydrationState: 'no_prior_attempt' }],
    [
      'a click on its link, until the current version loads',
      { mode: null, submitResult: answer },
    ],
  ])('offers no new answer after %s', (_case, props) => {
    const bar = getBottomActionBar(
      renderReview({ question: replacedQuestion, ...props }),
    );
    const actions = Array.from(
      bar?.querySelectorAll('[data-slot="button"]') ?? [],
    ).map((action) => action.textContent);

    expect(actions).toEqual(['Previous', 'Next', 'Back to History']);
  });
});

describe('a review whose saved answer failed to load', () => {
  function offeredActions(
    marks: Partial<NonNullable<QuestionViewProps['question']>>,
  ) {
    const doc = renderReview({
      question: { ...question, ...marks },
      reviewHydrationState: 'hydration_error',
    });
    const card = Array.from(doc.querySelectorAll('[data-slot="card"]')).find(
      (element) =>
        element.textContent?.includes('Could not load your previous answer.'),
    );
    return Array.from(card?.querySelectorAll('[data-slot="button"]') ?? []).map(
      (action) => [action.textContent, action.getAttribute('href')],
    );
  }

  it('can be answered as new on the current version', () => {
    expect(offeredActions({})).toEqual([
      ['Retry load', null],
      ['Answer as new', null],
    ]);
  });

  it.each([
    [false, 'Practice the current version'],
    [true, 'Practice the corrected question'],
  ])(
    'links to the current version from one since replaced (key corrected: %s)',
    (answerKeyChanged, label) => {
      expect(offeredActions({ superseded: true, answerKeyChanged })).toEqual([
        ['Retry load', null],
        [label, toQuestionRoute('q2')],
      ]);
    },
  );

  it('can only be retried for a withdrawn question', () => {
    expect(offeredActions({ availability: 'withdrawn' })).toEqual([
      ['Retry load', null],
    ]);
  });
});
