import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';

const GUARD_MS = 300;

/**
 * True for the first moment after the page has loaded something, or after its
 * question has moved. A press then was meant for what was there before. The
 * second of two quick presses on **Next** would answer the new question unread.
 * And when something appears above the choices, a press on one of them would
 * land on another.
 */
export function usePressGuard(
  loadStatus: LoadState['status'],
  question: RefObject<HTMLElement | null>,
): boolean {
  const lastRef = useRef<{ status: string; top: number | undefined }>(null);
  const [changes, setChanges] = useState(0);
  const [settledChanges, setSettledChanges] = useState(0);

  // After every render, and before the browser shows it.
  useLayoutEffect(() => {
    const top = question.current?.offsetTop;
    const last = lastRef.current;
    if (last?.status === loadStatus && last.top === top) return;
    lastRef.current = { status: loadStatus, top };
    setChanges((count) => count + 1);
  });

  useEffect(() => {
    const timeoutId = setTimeout(() => setSettledChanges(changes), GUARD_MS);
    return () => clearTimeout(timeoutId);
  }, [changes]);

  return changes !== settledChanges;
}
