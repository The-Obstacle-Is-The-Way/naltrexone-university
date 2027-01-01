import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  errorResult,
  getPracticeSessionTimingMock,
  mockActiveTimedExam,
  PracticeSessionPageModelViewProbe,
  setupPracticeSessionPageModelBrowserSpec,
} from './use-practice-session-page-model-test-helpers';

const MINUTE_MS = 60_000;

setupPracticeSessionPageModelBrowserSpec();

describe('an exam page after a sleep (BUG-407)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-22T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function openExamAndSleep() {
    mockActiveTimedExam('2026-05-22T12:30:00.000Z');
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    await expect.element(screen.getByRole('timer')).toBeVisible();
    getPracticeSessionTimingMock.mockClear();
    // The wall clock runs on while a device sleeps. Its timers do not.
    vi.setSystemTime(Date.now() + 20 * MINUTE_MS);
    return screen.getByRole('timer');
  }

  it('asks again when the server fails to say the time', async () => {
    const timer = await openExamAndSleep();
    getPracticeSessionTimingMock.mockResolvedValueOnce(
      errorResult('INTERNAL_ERROR', 'The database is away'),
    );

    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(2);
    await expect.element(timer).toMatchTextContent(/left[89]:/);
  });

  it('asks nothing more while a read hangs past its time limit', async () => {
    await openExamAndSleep();
    getPracticeSessionTimingMock.mockReturnValueOnce(
      new Promise(() => undefined),
    );

    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
  });
});
