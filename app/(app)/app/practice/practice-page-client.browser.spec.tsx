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

type StartResult = Awaited<
  ReturnType<typeof practiceActions.startPracticeSession>
>;

function refused(code: 'NOT_FOUND' | 'RATE_LIMITED'): StartResult {
  return { ok: false, error: { code, message: 'Start refused.' } };
}

const starts: {
  ending: string;
  reply: () => Promise<StartResult>;
  next: 'a new' | 'the same';
}[] = [
  {
    ending: 'opened a session',
    reply: async () =>
      ok({
        sessionId: crypto.randomUUID(),
        requestedCount: 20,
        actualCount: 20,
      }),
    next: 'a new',
  },
  {
    ending: 'found no questions',
    reply: async () => refused('NOT_FOUND'),
    next: 'a new',
  },
  {
    ending: 'was refused for now',
    reply: async () => refused('RATE_LIMITED'),
    next: 'the same',
  },
  {
    ending: 'got no reply',
    reply: async () => {
      throw new Error('Offline');
    },
    next: 'the same',
  },
];

test.each(starts)(
  'sends $next request after leaving a start that $ending',
  async ({ reply, next }) => {
    const start = createDeferred<StartResult>();
    startPracticeSession.mockReturnValueOnce(start.promise);
    const screen = await render(practicePage('visible'));
    const button = screen.getByRole('button', { name: 'Start session' });
    await button.click();
    await expect
      .element(screen.getByRole('button', { name: 'Starting…' }))
      .toBeDisabled();

    await screen.rerender(practicePage('hidden'));
    await reply().then(start.resolve, start.reject);
    // Let the page finish with the reply before it is shown again.
    await new Promise((resolve) => setTimeout(resolve));
    await screen.rerender(practicePage('visible'));

    await expect.element(button).toBeEnabled();
    await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
    startPracticeSession.mockResolvedValueOnce(refused('RATE_LIMITED'));
    await button.click();
    await expect.poll(() => startPracticeSession.mock.calls.length).toBe(2);
    const [first, second] = startKeys();
    expect(first).toBeTypeOf('string');
    if (next === 'the same') expect(second).toBe(first);
    else expect(second).not.toBe(first);
  },
);
