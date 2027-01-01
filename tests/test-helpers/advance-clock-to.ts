import { vi } from 'vitest';

/**
 * Moves a faked clock on to this time. In Browser Mode a click or a waiting
 * assertion moves it too. So going on by a number of seconds after one goes too
 * far, and on a busy computer that can be more than a second.
 */
export async function advanceClockTo(time: string | number): Promise<void> {
  await vi.advanceTimersByTimeAsync(new Date(time).getTime() - Date.now());
}
