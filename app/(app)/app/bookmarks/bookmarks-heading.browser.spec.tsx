import { afterEach, beforeAll, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { NotificationProvider } from '@/components/ui/notification-provider';
import { err } from '@/src/adapters/controllers/action-result';
import { BookmarksHeading } from './bookmarks-heading';

const originalUrl = window.location.href;
let BookmarksPage: typeof import('./page').default;

beforeAll(async () => {
  BookmarksPage = (await import('./page')).default;
});

afterEach(() => window.history.replaceState(null, '', originalUrl));

test('announces a completed removal even when reloading the list fails', async () => {
  const query = { toast: 'bookmark_removed', signal: 'list-reload-failed' };
  window.history.replaceState(null, '', `?${new URLSearchParams(query)}`);
  const page = await BookmarksPage({
    deps: { getBookmarksFn: async () => err('INTERNAL_ERROR', 'Load failed') },
    searchParams: Promise.resolve(query),
  });
  const screen = await render(
    <NotificationProvider>{page}</NotificationProvider>,
  );
  await expect.element(screen.getByText('Load failed')).toBeVisible();
  await expect.element(screen.getByText('Bookmark removed.')).toBeVisible();
  await expect
    .element(screen.getByRole('heading', { name: 'Bookmarks' }))
    .toHaveFocus();
  expect(window.location.search).toBe('');
  expect(document.body.textContent).not.toContain(query.signal);
});

test('announces distinct removals once, cleans replays and never displays the signal', async () => {
  function removal(signal: string) {
    const params = new URLSearchParams({
      toast: 'bookmark_removed',
      signal,
      keep: 'yes',
    });
    window.history.replaceState(null, '', `?${params}#list`);
    return (
      <NotificationProvider>
        <BookmarksHeading toast="bookmark_removed" signal={signal} />
        <a href="#list">Questions</a>
      </NotificationProvider>
    );
  }

  const first = 'opaque & <first>';
  const screen = await render(removal(first));
  const messages = () => document.querySelectorAll('[role="status"]').length;
  await expect.poll(messages).toBe(1);
  expect(document.body.textContent).not.toContain(first);
  await screen.rerender(removal(first));
  expect(messages()).toBe(1);
  expect(window.location.search).toBe('?keep=yes');
  await screen.rerender(removal('second'));
  await expect.poll(messages).toBe(2);
  const questions = screen.getByRole('link', { name: 'Questions' });
  questions.element().focus();
  await screen.rerender(removal(first));
  expect(messages()).toBe(2);
  await expect.element(questions).toHaveFocus();
  expect(window.location.search).toBe('?keep=yes');
  expect(window.location.hash).toBe('#list');
  await screen.unmount();
  await render(removal(first));
  expect(messages()).toBe(0);
  expect(window.location.search).toBe('?keep=yes');
});

test('shows a toast when a bookmark is removed', async () => {
  window.history.replaceState(null, '', '?toast=bookmark_removed');
  const screen = await render(
    <NotificationProvider>
      <BookmarksHeading toast="bookmark_removed" />
      <div>page</div>
    </NotificationProvider>,
  );

  await expect.element(screen.getByText('Bookmark removed.')).toBeVisible();
});

test('shows toast when code is a multi-value array', async () => {
  window.history.replaceState(
    null,
    '',
    '?toast=bookmark_removed&toast=ignored',
  );
  const screen = await render(
    <NotificationProvider>
      <BookmarksHeading toast={['bookmark_removed', 'ignored']} />
      <div>page</div>
    </NotificationProvider>,
  );

  await expect.element(screen.getByText('Bookmark removed.')).toBeVisible();
});
