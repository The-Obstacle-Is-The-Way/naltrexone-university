import '@/app/globals.css';
import { useEffect } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { advanceClockTo } from '@/tests/test-helpers/advance-clock-to';
import { NotificationProvider, useNotification } from './notification-provider';

type Notice = Parameters<ReturnType<typeof useNotification>['notify']>[0];

function Notify(notice: Notice) {
  const { notify } = useNotification();
  const { message, tone } = notice;

  useEffect(() => {
    notify({ message, ...(tone ? { tone } : {}) });
  }, [notify, message, tone]);

  return null;
}

function show(notice: Notice) {
  return render(
    <NotificationProvider>
      <Notify {...notice} />
    </NotificationProvider>,
  );
}

/** How much of what is behind an element its background hides, from 0 to 1. */
function backgroundOpacity(element: Element): number {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) throw new Error('This browser draws no canvas');
  context.fillStyle = getComputedStyle(element).backgroundColor;
  context.fillRect(0, 0, 1, 1);
  const [, , , alpha = 0] = context.getImageData(0, 0, 1, 1).data;
  return alpha / 255;
}

function NotificationProbe() {
  const { notify } = useNotification();

  useEffect(() => {
    for (let i = 0; i < 55; i += 1) {
      notify({ message: `note-${i}`, durationMs: 0 });
    }
  }, [notify]);

  return null;
}

test('keeps only the latest 50 notifications', async () => {
  await render(
    <NotificationProvider>
      <NotificationProbe />
    </NotificationProvider>,
  );

  await expect
    .poll(() => {
      const toasts = Array.from(
        document.querySelectorAll('[data-testid="app-toast"]'),
      );
      return `${toasts.length}:${toasts[0]?.textContent ?? ''}:${toasts[toasts.length - 1]?.textContent ?? ''}`;
    })
    .toBe('50:note-5:note-54');
});

// A message lies over the page. Its color was a tint, and the page's own text
// showed through.
test.each(['info', 'success', 'error'] as const)(
  'hides the page under a message (%s)',
  async (tone) => {
    const screen = await show({ message: 'Bookmark removed.', tone });

    const message = screen.getByTestId('app-toast');
    await expect.element(message).toBeVisible();
    expect(backgroundOpacity(message.element())).toBe(1);
  },
);

/** Moves the faked clock on, then lets React draw what changed. */
async function goTo(time: number) {
  await advanceClockTo(time);
  for (const _frame of [1, 2]) await new Promise(requestAnimationFrame);
}

describe('how long a message stays', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    ['a short one', 'Bookmark removed.', 2_500, 4_000],
    [
      'two sentences',
      "Your earlier feedback wasn't sent. Check your connection and try again.",
      6_000,
      9_000,
    ],
  ])('%s', async (_which, message, stillThereMs, goneMs) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const shownAt = Date.now();
    const screen = await show({ message, tone: 'error' });
    await expect.element(screen.getByText(message)).toBeVisible();

    await goTo(shownAt + stillThereMs);
    expect(screen.getByText(message).query()).not.toBeNull();

    await goTo(shownAt + goneMs);
    expect(screen.getByText(message).query()).toBeNull();
  });
});
