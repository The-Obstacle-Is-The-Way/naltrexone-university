import { Activity } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-react';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as tagActions from '@/src/adapters/controllers/tag-actions';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';
import PracticePageClient from './practice-page-client';

vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });
vi.mock('@/src/adapters/controllers/tag-actions', { spy: true });

const startPracticeSession = vi.mocked(practiceActions.startPracticeSession);

beforeEach(() => {
  vi.mocked(practiceActions.getIncompletePracticeSession).mockResolvedValue(
    ok(null),
  );
  vi.mocked(practiceActions.countAvailableQuestions).mockResolvedValue(
    ok({ count: 50 }),
  );
  vi.mocked(tagActions.getTags).mockResolvedValue(ok({ rows: [] }));
});

afterEach(async () => {
  await cleanup();
  vi.resetAllMocks();
});

test('enables the real session starter while session start is idle', async () => {
  const screen = await render(<PracticePageClient />);

  await expect
    .element(screen.getByText('50 questions available.'))
    .toBeVisible();
  await expect
    .element(screen.getByRole('button', { name: 'Start session', exact: true }))
    .toBeEnabled();
});

test('disables the real session starter while session start is loading', async () => {
  const result =
    createDeferred<
      Awaited<ReturnType<typeof practiceActions.startPracticeSession>>
    >();
  startPracticeSession.mockReturnValue(result.promise);
  const screen = await render(<PracticePageClient />);

  try {
    await expect
      .element(screen.getByText('50 questions available.'))
      .toBeVisible();
    await screen
      .getByRole('button', { name: 'Start session', exact: true })
      .click();

    await expect
      .element(screen.getByRole('button', { name: 'Starting…', exact: true }))
      .toBeDisabled();
    expect(startPracticeSession).toHaveBeenCalledTimes(1);
  } finally {
    // Settle the real mutation timeout even when a loading assertion fails.
    // A deliberate controller rejection avoids navigating the test frame.
    result.resolve({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Fixture rejected the start.',
      },
    });
    await result.promise;
  }

  await expect
    .element(screen.getByRole('alert'))
    .toMatchTextContent('Fixture rejected the start.');
  await expect
    .element(screen.getByRole('button', { name: 'Start session', exact: true }))
    .toBeEnabled();
});

// Next keeps recently visited routes mounted inside a hidden Activity.
function practicePage(mode: 'visible' | 'hidden') {
  return (
    <Activity mode={mode}>
      <PracticePageClient />
    </Activity>
  );
}

function startKeys(): unknown[] {
  return startPracticeSession.mock.calls.map(
    ([input]) => (input as { idempotencyKey?: unknown }).idempotencyKey,
  );
}

test.each(['is refused', 'gets no reply'])(
  'can start again after leaving a start that %s',
  async (outcome) => {
    const start =
      createDeferred<
        Awaited<ReturnType<typeof practiceActions.startPracticeSession>>
      >();
    startPracticeSession.mockReturnValueOnce(start.promise);
    const screen = await render(practicePage('visible'));
    const button = screen.getByRole('button', { name: 'Start session' });
    await button.click();
    await expect
      .element(screen.getByRole('button', { name: 'Starting…' }))
      .toBeDisabled();

    await screen.rerender(practicePage('hidden'));
    if (outcome === 'is refused')
      start.resolve({
        ok: false,
        error: { code: 'RATE_LIMITED', message: 'Too many starts.' },
      });
    else start.reject(new Error('Offline'));
    await start.promise.catch(() => undefined);
    // Let the page finish with the reply before it is shown again.
    await new Promise((resolve) => setTimeout(resolve));

    await screen.rerender(practicePage('visible'));
    await expect.element(button).toBeEnabled();
  },
);

test('starts a new session after abandoning one whose start finished while the page was hidden', async () => {
  const sessionId = crypto.randomUUID();
  const start =
    createDeferred<
      Awaited<ReturnType<typeof practiceActions.startPracticeSession>>
    >();
  startPracticeSession.mockReturnValueOnce(start.promise);
  const screen = await render(practicePage('visible'));
  const button = screen.getByRole('button', { name: 'Start session' });
  await button.click();
  await screen.rerender(practicePage('hidden'));
  vi.mocked(practiceActions.getIncompletePracticeSession).mockResolvedValue(
    ok({
      sessionId,
      mode: 'exam',
      answeredCount: 0,
      totalCount: 20,
      startedAt: '2026-12-31T00:00:00.000Z',
    }),
  );
  start.resolve(ok({ sessionId, requestedCount: 20, actualCount: 20 }));
  await start.promise;
  await new Promise((resolve) => setTimeout(resolve));

  await screen.rerender(practicePage('visible'));
  vi.mocked(practiceActions.discardPracticeSession).mockResolvedValue(
    ok({ sessionId, discarded: true }),
  );
  await screen.getByRole('button', { name: 'Abandon session' }).click();
  await screen.getByRole('button', { name: 'Abandon anyway' }).click();

  await expect.element(button).toBeEnabled();
  startPracticeSession.mockResolvedValue({
    ok: false,
    error: { code: 'RATE_LIMITED', message: 'Too many starts.' },
  });
  await button.click();
  await expect.poll(() => startPracticeSession.mock.calls.length).toBe(2);
  const [first, second] = startKeys();
  expect(second).not.toBe(first);
});
