'use client';

import { useEffect, useRef } from 'react';
import { focusElementWithoutScroll } from '@/app/(app)/app/practice/components/focus-element-without-scroll';
import { ErrorCard } from '@/components/error-card';
import { useNotification } from '@/components/ui/notification-provider';
import { normalizeSearchParam } from '@/lib/search-params';

export type BookmarkFeedback = {
  toast?: string | string[] | undefined;
  signal?: string | undefined;
  errorMessage?: string | null;
};

// A redirect can remount the page even for an identical submission. Only
// client effects touch this set, so it lives for this document, across mounts.
const announcedRemovals = new Set<string>();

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
    if (signal && !errorMessage) {
      if (announcedRemovals.has(signal)) return;
      announcedRemovals.add(signal);
    }
    notify(
      errorMessage
        ? { message: errorMessage, tone: 'error' }
        : { message: 'Bookmark removed.', tone: 'success' },
    );
    focusElementWithoutScroll(headingRef.current);
  });

  return (
    <>
      <h1
        ref={headingRef}
        className="text-2xl font-bold font-heading tracking-tight text-foreground outline-none ring-focus"
        tabIndex={-1}
      >
        Bookmarks
      </h1>
      {signal && errorMessage ? (
        <noscript>
          <ErrorCard>{errorMessage}</ErrorCard>
        </noscript>
      ) : null}
    </>
  );
}
