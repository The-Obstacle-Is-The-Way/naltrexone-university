import { Activity } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import * as reportClientError from '@/lib/report-client-error';
import type { QuestionOrigin } from '@/lib/routes';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import type { GetPracticeSessionReviewOutput } from '@/src/application/use-cases/get-practice-session-review';
import { createPracticeSession, createUser } from '@/src/domain/test-helpers';
import { ok } from '@/tests/test-helpers/ok';
import { installReportClientErrorMocks } from '@/tests/test-helpers/report-client-error-mocks';
import {
  connectPageTo,
  createInMemoryServer,
} from '../../../shared/in-memory-server-test-helpers';
import { questionWithStem } from '../../../shared/learner-page-test-helpers';
import { nextTurn, PageShell } from '../../../shared/page-shell-test-helpers';
import {
  QUESTION_PAGE_QUESTION_1_ID,
  QUESTION_PAGE_QUESTION_2_ID,
} from './question-page-model.browser.fixtures';
import { useQuestionPageSessionNavigation } from './use-question-page-session-navigation';

vi.mock('@/lib/report-client-error', { spy: true });

const getPracticeSessionReview = vi.mocked(
  practiceActions.getPracticeSessionReview,
);

installReportClientErrorMocks(reportClientError);

function Probe({
  slug = 'q-1',
  sessionId,
  from,
  historySequence,
  historyIndex,
}: {
  slug?: string;
  sessionId?: string;
  from?: QuestionOrigin | null;
  historySequence?: readonly string[] | null;
  historyIndex?: number | null;
}) {
  const output = useQuestionPageSessionNavigation({
    slug,
    sessionId,
    from,
    historySequence,
    historyIndex,
    isMounted: () => true,
  });

  const total = output.sessionNavigation?.questions.length ?? null;
  const index = output.sessionNavigation?.currentIndex ?? null;
  const currentWasRetried =
    index === null
      ? null
      : (output.sessionNavigation?.questions[index]?.wasRetried ?? null);

  return (
    <>
      <div data-testid="session-nav-total">{total ?? ''}</div>
      <div data-testid="session-nav-index">{index ?? ''}</div>
      <ul aria-label="Retried">
        {output.sessionNavigation?.questions
          .filter((question) => question.wasRetried)
          .map((question) => (
            <li key={question.slug}>{question.slug}</li>
          ))}
      </ul>
      <div data-testid="session-nav-current-was-retried">
        {currentWasRetried === null ? '' : currentWasRetried ? 'true' : 'false'}
      </div>
      <button
        type="button"
        data-testid="mark-current-retried"
        onClick={output.markCurrentQuestionRetried}
      >
        Mark current retried
      </button>
    </>
  );
}

/** The server's review of a finished session with the questions q-1 and q-2. */
function reviewOf(sessionId: string): GetPracticeSessionReviewOutput {
  const row = (order: number, questionId: string) => ({
    isAvailable: true as const,
    availability: 'available' as const,
    questionId,
    slug: `q-${order}`,
    stemMd: 'Stem',
    difficulty: 'easy' as const,
    order,
    isAnswered: true,
    isCorrect: false,
    isOmitted: false,
    markedForReview: false,
    answerKeyChanged: false,
  });
  return {
    sessionId,
    mode: 'exam',
    totalCount: 2,
    answeredCount: 2,
    scoredUnansweredCount: 0,
    markedCount: 0,
    rows: [
      row(1, QUESTION_PAGE_QUESTION_1_ID),
      row(2, QUESTION_PAGE_QUESTION_2_ID),
    ],
  };
}

describe('useQuestionPageSessionNavigation (browser)', () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it('fetches session review and marks the current question as retried', async () => {
    const sessionId = crypto.randomUUID();
    getPracticeSessionReview.mockResolvedValue(ok(reviewOf(sessionId)));

    const screen = await render(<Probe slug="q-1" sessionId={sessionId} />);

    await expect
      .element(screen.getByTestId('session-nav-total'))
      .toHaveTextContent('2');
    await expect
      .element(screen.getByTestId('session-nav-current-was-retried'))
      .toMatchTextContent('false');

    await screen.getByTestId('mark-current-retried').click();

    await expect
      .element(screen.getByTestId('session-nav-current-was-retried'))
      .toMatchTextContent('true');
  });

  it('shows no session navigation for a question that the session does not hold', async () => {
    const user = createUser({ id: crypto.randomUUID() });
    const questions = [questionWithStem('First'), questionWithStem('Second')];
    const session = createPracticeSession({
      id: crypto.randomUUID(),
      userId: user.id,
      mode: 'tutor',
      questionIds: questions.map(({ id }) => id),
    });
    const server = createInMemoryServer({
      user,
      questions,
      sessions: [session],
    });
    connectPageTo(server);

    const screen = await render(<Probe slug="q-3" sessionId={session.id} />, {
      wrapper: PageShell,
    });
    await expect
      .poll(() => server.answered)
      .toContain('getPracticeSessionReview');
    await nextTurn();

    expect(
      screen.getByTestId('session-nav-total').element(),
    ).toBeEmptyDOMElement();
  });

  it('reports a session that cannot be read, and shows no session navigation', async () => {
    const offline = new Error('Failed to fetch');
    getPracticeSessionReview.mockRejectedValue(offline);

    const screen = await render(<Probe sessionId={crypto.randomUUID()} />);

    await expect
      .poll(() => vi.mocked(reportClientError.reportClientError).mock.calls)
      .toEqual([
        [
          offline,
          {
            component: 'UseQuestionPageModel',
            action: 'loadSessionNavigation',
          },
        ],
      ]);
    await expect
      .element(screen.getByTestId('session-nav-total'))
      .toBeEmptyDOMElement();
  });

  // BUG-408: Next.js gives each question its own page, as the keys do here.
  it('still marks a retried question on the next one, and only in its session', async () => {
    const sessionId = crypto.randomUUID();
    const otherSessionId = crypto.randomUUID();
    getPracticeSessionReview
      .mockResolvedValueOnce(ok(reviewOf(sessionId)))
      .mockResolvedValueOnce(ok(reviewOf(sessionId)))
      .mockResolvedValueOnce(ok(reviewOf(otherSessionId)));
    const screen = await render(
      <Probe key="q-1" slug="q-1" sessionId={sessionId} />,
    );
    await expect
      .element(screen.getByTestId('session-nav-index'))
      .toHaveTextContent('0');
    await screen.getByTestId('mark-current-retried').click();
    await expect.element(screen.getByRole('listitem')).toHaveTextContent('q-1');

    await screen.rerender(<Probe key="q-2" slug="q-2" sessionId={sessionId} />);

    await expect
      .element(screen.getByTestId('session-nav-index'))
      .toHaveTextContent('1');
    await expect.element(screen.getByRole('listitem')).toHaveTextContent('q-1');

    await screen.rerender(
      <Probe key="other" slug="q-2" sessionId={otherSessionId} />,
    );

    await expect
      .element(screen.getByTestId('session-nav-index'))
      .toHaveTextContent('1');
    await expect.element(screen.getByRole('listitem')).not.toBeInTheDocument();
  });

  // Next.js hides a page the learner leaves, and shows the same one again.
  it('adds a new mark to a page shown again, without another read', async () => {
    const sessionId = crypto.randomUUID();
    getPracticeSessionReview.mockResolvedValue(ok(reviewOf(sessionId)));
    const pages = (shown: 'q-1' | 'q-2') =>
      (['q-1', 'q-2'] as const).map((slug) => (
        <Activity key={slug} mode={slug === shown ? 'visible' : 'hidden'}>
          <section aria-label={slug}>
            <Probe slug={slug} sessionId={sessionId} />
          </section>
        </Activity>
      ));
    const screen = await render(pages('q-2'));
    await expect.poll(() => getPracticeSessionReview.mock.calls.length).toBe(1);
    await screen.rerender(pages('q-1'));
    await expect.poll(() => getPracticeSessionReview.mock.calls.length).toBe(2);
    await screen
      .getByRole('region', { name: 'q-1' })
      .getByTestId('mark-current-retried')
      .click();

    await screen.rerender(pages('q-2'));

    await expect
      .element(
        screen.getByRole('region', { name: 'q-2' }).getByRole('listitem'),
      )
      .toHaveTextContent('q-1');
    expect(getPracticeSessionReview).toHaveBeenCalledTimes(2);
  });
});
