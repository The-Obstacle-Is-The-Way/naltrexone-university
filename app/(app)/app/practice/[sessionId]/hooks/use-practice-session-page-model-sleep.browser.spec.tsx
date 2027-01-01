import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import {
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

  // Next sends a page's server actions one at a time. Clock reads queued behind
  // one that hangs would hold back the learner's next save.
  it('asks for the time again only once the last read has ended', async () => {
    mockActiveTimedExam('2026-05-22T12:30:00.000Z');
    const screen = await render(<PracticeSessionPageModelViewProbe />);
    const timer = screen.getByRole('timer');
    await expect.element(timer).toBeVisible();
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(1);
    const hanging = createDeferred<never>();
    getPracticeSessionTimingMock.mockReturnValueOnce(hanging.promise);

    // The wall clock runs on while a device sleeps. Its timers do not.
    vi.setSystemTime(Date.now() + 20 * MINUTE_MS);
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(2);

    hanging.reject(new Error('The connection is gone.'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getPracticeSessionTimingMock).toHaveBeenCalledTimes(3);
    await expect.element(timer).toMatchTextContent('7:5');
  });
});
