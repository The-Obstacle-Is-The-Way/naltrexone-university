import '@/app/globals.css';
import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Locator } from 'vitest/browser';
import { render } from 'vitest-browser-react';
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

function view(
  status: 'loading' | 'ready',
  question: ComponentProps<typeof PracticeView>['question'],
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

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

// The second press of a double press on Next arrives when the next question is
// there. In a tutor session, a press on a choice is an answer.
test('takes no press in the first moment of a new question', async () => {
  const screen = await render(view('loading', first));

  await screen.rerender(view('ready', second));
  const controls = {
    choice: screen.getByText('Choice Alpha'),
    previous: screen.getByRole('button', { name: 'Previous' }),
    next: screen.getByRole('button', { name: 'Next' }),
  };
  expect(Object.values(controls).map(takesPress)).toEqual([
    false,
    false,
    false,
  ]);

  await act(async () => vi.advanceTimersByTime(300));
  expect(Object.values(controls).map(takesPress)).toEqual([true, true, true]);
});

test('takes a press at once on a question that stays', async () => {
  const screen = await render(view('ready', first));

  await screen.rerender(view('ready', { ...first }));

  expect(takesPress(screen.getByText('Choice Alpha'))).toBe(true);
});
