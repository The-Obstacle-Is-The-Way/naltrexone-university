'use client';

import { useEffect, useRef } from 'react';
import { focusElementWithoutScroll } from '@/app/(app)/app/practice/components/focus-element-without-scroll';
import { useNotification } from '@/components/ui/notification-provider';
import { normalizeSearchParam } from '@/lib/search-params';

type BookmarksToastCode = 'bookmark_removed';

// A redirect can remount the page even for an identical submission. Only
// client effects touch this set, so it lives for this document, across mounts.
const announcedRemovals = new Set<string>();

function parseBookmarksToastCode(
  code: string | string[] | undefined,
): BookmarksToastCode | null {
  const normalized = normalizeSearchParam(code);
  if (normalized === 'bookmark_removed') return normalized;
  return null;
}

export function BookmarksToast({
  code,
  signal,
  errorMessage,
}: {
  code?: string | string[] | undefined;
  signal?: string | undefined;
  errorMessage?: string | null | undefined;
}) {
  const { notify } = useNotification();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // A replay can have identical props. Clean its URL even when its message
  // was already announced, and ignore a cached page's stale props on return.
  useEffect(() => {
    const toast = parseBookmarksToastCode(code);
    if (!toast && !errorMessage) return;

    const url = new URL(window.location.href);
    if (signal && url.searchParams.get('signal') !== signal) return;
    if (
      !signal &&
      !url.searchParams.has('toast') &&
      !url.searchParams.has('error')
    )
      return;
    url.searchParams.delete('toast');
    url.searchParams.delete('error');
    url.searchParams.delete('signal');
    window.history.replaceState(
      null,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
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
    <h1
      ref={headingRef}
      className="text-2xl font-bold font-heading tracking-tight text-foreground outline-none ring-focus"
      tabIndex={-1}
    >
      Bookmarks
    </h1>
  );
}
