import '@/app/globals.css';
import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Locator } from 'vitest/browser';
import { type RenderResult, render } from 'vitest-browser-react';
import { NotificationProvider } from '@/components/ui/notification-provider';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import { PracticeView } from './practice-view';

const choiceId = crypto.randomUUID();
const sessionId = crypto.randomUUID();

function questionAt(index: number) {
  return createNextQuestion({
    questionId: crypto.randomUUID(),
    choices: [
      { id: choiceId, label: 'A', textMd: 'Choice Alpha', sortOrder: 1 },
    ],
    session: {
      sessionId,
      mode: 'exam',
      deadlineAt: '2099-05-22T12:02:24.000Z',
      remainingMs: 72_000,
      index,
      total: 3,
      isMarkedForReview: false,
    },
  });
}

const first = questionAt(0);
const second = questionAt(1);

type Props = ComponentProps<typeof PracticeView>;

function view(
  status: 'loading' | 'ready',
  question: Props['question'],
  overrides: Partial<Props> = {},
) {
  return (
    <NotificationProvider>
      <PracticeView
        sessionInfo={question?.session ?? null}
        loadState={{ status }}
        question={question}
        selectedChoiceId={null}
        isAnswered={false}
        submitResult={null}
        isPending={false}
        bookmarkStatus="idle"
        isBookmarked={false}
        hasPreviousQuestion={(question?.session?.index ?? 0) > 0}
        onEndSession={() => undefined}
        onTryAgain={() => undefined}
        onToggleBookmark={() => undefined}
        onSelectChoice={() => undefined}
        onNextQuestion={() => undefined}
        onPreviousQuestion={() => undefined}
        onToggleMarkForReview={() => undefined}
        {...overrides}
      />
    </NotificationProvider>
  );
}

/** Whether a press on the middle of this element reaches it. */
function takesPress(target: Locator): boolean {
  const element = target.element();
  const { x, y, width, height } = element.getBoundingClientRect();
  const hit = document.elementFromPoint(x + width / 2, y + height / 2);
  return element.contains(hit);
}

/** Which of the page's controls take a press. */
function takingPresses(screen: RenderResult): string[] {
  const controls = {
    mark: screen.getByRole('button', { name: 'Mark for review' }),
    choice: screen.getByText('Choice Alpha'),
    next: screen.getByRole('button', { name: 'Next' }),
  };
  return Object.entries(controls).flatMap(([name, control]) =>
    takesPress(control) ? [name] : [],
  );
}

const ALL = ['mark', 'choice', 'next'];
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// The second press of a double press on Next arrives when the next question is
// there. In a tutor session, a press on a choice is an answer.
test('takes no press in the first moment of each new question', async () => {
  const screen = await render(view('ready', first));

  for (const question of [second, first]) {
    await screen.rerender(view('loading', question));
    await pass(1_000);
    await screen.rerender(view('ready', question));
    await pass(299);
    expect(takingPresses(screen)).toEqual([]);

    await pass(1);
    expect(takingPresses(screen)).toEqual(ALL);
  }
});

test('takes no press in the first moment of a question that is gone', async () => {
  const screen = await render(view('loading', null));
  await pass(300);

  await screen.rerender(
    view('ready', null, {
      sessionInfo: second.session,
      unavailable: { availability: 'withdrawn', countsIfEndedNow: false },
    }),
  );
  const next = screen.getByRole('button', { name: 'Next' });
  expect(takesPress(next)).toBe(false);

  await pass(300);
  expect(takesPress(next)).toBe(true);
});

// What appears above the choices moves another one under the learner's finger.
test.each([
  ['the question list appears', { topContent: <div>The list</div> }],
  ['the bookmarks fail', { bookmarkStatus: 'error' }],
  ['the status buttons wrap', { belowHeadingContent: <div>Two rows</div> }],
] as const)(
  'takes no press in the first moment after %s',
  async (_, change) => {
    const screen = await render(view('ready', first));
    await pass(300);

    await screen.rerender(view('ready', first, change));
    expect(takingPresses(screen)).toEqual([]);

    await pass(300);
    expect(takingPresses(screen)).toEqual(ALL);
  },
);

test('takes a press at once on a question that stays where it is', async () => {
  const screen = await render(view('ready', first));
  await pass(300);

  await screen.rerender(view('ready', { ...first }));

  expect(takingPresses(screen)).toEqual(ALL);
});
