import { useCallback, useState } from 'react';

export type RunInForeground = <TResult>(
  request: () => Promise<TResult>,
) => Promise<TResult>;

/**
 * Runs the requests that the learner waits for, and says whether one is still
 * running. The page keeps its buttons off meanwhile.
 *
 * React's `useTransition` cannot say that here. Next.js sends each server
 * action in a transition, and React reports a page's overlapping transitions as
 * pending until the last one ends, so any background read would keep the
 * buttons off too. React also hides what a transition sets until then.
 */
export function useForegroundRequests(): {
  isPending: boolean;
  runInForeground: RunInForeground;
} {
  const [runningCount, setRunningCount] = useState(0);

  const runInForeground = useCallback<RunInForeground>(async (request) => {
    setRunningCount((count) => count + 1);
    try {
      return await request();
    } finally {
      setRunningCount((count) => count - 1);
    }
  }, []);

  return { isPending: runningCount > 0, runInForeground };
}
