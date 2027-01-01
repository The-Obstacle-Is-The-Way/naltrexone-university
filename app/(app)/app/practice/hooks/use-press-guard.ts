import { useEffect, useState } from 'react';

const GUARD_MS = 300;

/**
 * True for the first moment after the page has loaded something. Nobody can
 * have seen it yet, so a press then was meant for what was there before: the
 * second of two quick presses on **Next** would answer a question unread.
 */
export function usePressGuard(isLoading: boolean): boolean {
  const [isGuarding, setIsGuarding] = useState(false);
  // Set before the page shows what it has loaded.
  if (isLoading && !isGuarding) setIsGuarding(true);

  useEffect(() => {
    if (isLoading || !isGuarding) return;
    const timeoutId = setTimeout(() => setIsGuarding(false), GUARD_MS);
    return () => clearTimeout(timeoutId);
  }, [isLoading, isGuarding]);

  return isGuarding && !isLoading;
}
