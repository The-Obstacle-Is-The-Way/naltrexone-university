'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { focusElementWithoutScroll } from '@/app/(app)/app/practice/components/focus-element-without-scroll';
import { ErrorCard } from '@/components/error-card';
import { useNotification } from '@/components/ui/notification-provider';
import { ROUTES } from '@/lib/routes';
import { normalizeSearchParam } from '@/lib/search-params';

export type BookmarkFeedback = {
  toast?: string | string[] | undefined;
  signal?: string | undefined;
  errorMessage?: string | null;
};

// Redirects and Back can remount the page. Only client effects and event
// handlers add signals, so these sets last for this document, across mounts.
const announcedRemovals = new Set<string>();
const dismissedFailures = new Set<string>();

function consumeRemovalQuery(signal: string | undefined) {
  const url = new URL(window.location.href);
  const isCurrent = signal
    ? url.searchParams.get('signal') === signal
    : url.searchParams.has('toast') || url.searchParams.has('error');
  if (!isCurrent) return false;

  url.searchParams.delete('toast');
  url.searchParams.delete('error');
  url.searchParams.delete('signal');
  window.history.replaceState(
    null,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
  return true;
}

export function BookmarksContent({
  signal,
  errorMessage,
  children,
}: BookmarkFeedback & { children: ReactNode }) {
  // Back can remount an older failure after a newer one was dismissed.
  // Older links have no signal, so dismiss those only in this instance.
  const [dismissed, setDismissed] = useState<string | undefined | null>(null);
  const dismiss = useCallback(() => {
    if (!errorMessage) return;
    if (signal) dismissedFailures.add(signal);
    setDismissed(signal);
  }, [errorMessage, signal]);
  useEffect(() => {
    // Next can hide this page and restore its state on Back. Retire the
    // alert on departure, including when React keeps this component mounted.
    return () => {
      if (window.location.pathname !== ROUTES.APP_BOOKMARKS) dismiss();
    };
  }, [dismiss]);

  const isDismissed =
    dismissed === signal || (signal && dismissedFailures.has(signal));
  return (
    <div className="space-y-6" onSubmitCapture={dismiss}>
      {errorMessage && !isDismissed ? (
        <ErrorCard key={signal}>{errorMessage}</ErrorCard>
      ) : null}
      {children}
    </div>
  );
}

export function BookmarksHeading({
  toast,
  signal,
  errorMessage,
}: BookmarkFeedback) {
  const { notify } = useNotification();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // A replay can have identical props. Clean its URL even when its message
  // was already announced, and ignore a cached page's stale props on return.
  useEffect(() => {
    if (normalizeSearchParam(toast) !== 'bookmark_removed' && !errorMessage)
      return;
    if (!consumeRemovalQuery(signal)) return;
    if (errorMessage && !signal) return; // The page already rendered the alert.
    if (!errorMessage) {
      if (signal && announcedRemovals.has(signal)) return;
      if (signal) announcedRemovals.add(signal);
      notify({ message: 'Bookmark removed.', tone: 'success' });
    }
    focusElementWithoutScroll(headingRef.current);
  });

  return (
    <h1
      ref={headingRef}
      className="text-2xl font-bold font-heading tracking-tight text-foreground outline-none ring-focus"
      tabIndex={-1}
    >
      Bookmarks
    </h1>
  );
}
