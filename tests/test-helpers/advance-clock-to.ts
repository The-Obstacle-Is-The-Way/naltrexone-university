import { vi } from 'vitest';

/**
 * Moves a faked clock on to this time, unless it is past that already. In
 * Browser Mode a click or a waiting assertion moves it too. So going on by a
 * number of seconds after one goes too far, and on a busy computer that can be
 * more than a second.
 */
export async function advanceClockTo(time: string | number): Promise<void> {
  const msAhead = new Date(time).getTime() - Date.now();
  await vi.advanceTimersByTimeAsync(Math.max(0, msAhead));
}
