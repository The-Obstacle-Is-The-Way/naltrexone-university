import { Activity, StrictMode } from 'react';
import { afterEach, beforeAll, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { NotificationProvider } from '@/components/ui/notification-provider';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { BookmarksHeading } from './bookmarks-heading';

const originalUrl = window.location.href;
let BookmarksPage: typeof import('./page').default;

beforeAll(async () => {
  BookmarksPage = (await import('./page')).default;
});

afterEach(() => window.history.replaceState(null, '', originalUrl));

test('leaves focus alone on a normal visit and when cached feedback has no matching URL', async () => {
  const screen = await render(
    <NotificationProvider>
      <BookmarksHeading />
      <a href="#list">Questions</a>
    </NotificationProvider>,
  );
  const heading = screen.getByRole('heading', { name: 'Bookmarks' });
  await expect.element(heading).not.toHaveFocus();
  const link = screen.getByRole('link', { name: 'Questions' });
  link.element().focus();
  await screen.rerender(
    <NotificationProvider>
      <BookmarksHeading toast="bookmark_removed" signal="previous-visit" />
      <a href="#list">Questions</a>
    </NotificationProvider>,
  );
  await expect.element(link).toHaveFocus();
  expect(screen.getByRole('status').elements()).toHaveLength(0);
});

async function renderRemovalFailure(signal?: string) {
  const query = new URLSearchParams({ error: 'remove_failed' });
  if (signal) query.set('signal', signal);
  window.history.replaceState(null, '', `?${query}`);
  const page = await BookmarksPage({
    deps: { getBookmarksFn: async () => ok({ rows: [] }) },
    searchParams: Promise.resolve(Object.fromEntries(query)),
  });
  return render(<NotificationProvider>{page}</NotificationProvider>);
}

test('announces a failure once without displaying its signal', async () => {
  const signal = 'retry & <opaque>';
  const screen = await renderRemovalFailure(signal);
  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent('Unable to remove bookmark. Please try again.');
  await expect
    .element(screen.getByRole('heading', { name: 'Bookmarks' }))
    .toHaveFocus();
  expect(document.body.textContent).not.toContain(signal);
  expect(window.location.search).toBe('');
});

test('a cached page does not restore an error or focus on return', async () => {
  const query = { error: 'remove_failed', signal: 'cached-failure' };
  window.history.replaceState(
    null,
    '',
    `/app/bookmarks?${new URLSearchParams(query)}`,
  );
  const page = await BookmarksPage({
    deps: { getBookmarksFn: async () => ok({ rows: [] }) },
    searchParams: Promise.resolve(query),
  });
  const view = (mode: 'visible' | 'hidden') => (
    <StrictMode>
      <NotificationProvider>
        <Activity mode={mode}>{page}</Activity>
        <a href="#question">Question</a>
      </NotificationProvider>
    </StrictMode>
  );
  const screen = await render(view('visible'));
  await expect.element(screen.getByRole('alert')).toBeVisible();
  expect(window.location.search).toBe('');
  window.history.replaceState(null, '', '/app/questions/q-1');
  await screen.rerender(view('hidden'));
  const question = screen.getByRole('link', { name: 'Question' });
  question.element().focus();
  await expect.element(question).toHaveFocus();
  window.history.replaceState(null, '', '/app/bookmarks');
  await screen.rerender(view('visible'));
  await expect.element(question).toHaveFocus();
  expect(screen.getByRole('alert').elements()).toHaveLength(0);
});

test('dismisses a failure when the next removal is submitted, before the response', async () => {
  const query = { error: 'remove_failed', signal: 'first-failure' };
  window.history.replaceState(
    null,
    '',
    `/app/bookmarks?${new URLSearchParams(query)}`,
  );
  const page = await BookmarksPage({
    deps: {
      getBookmarksFn: async () =>
        ok({
          rows: [
            {
              questionId: crypto.randomUUID(),
              bookmarkedAt: '2026-02-01T00:00:00.000Z',
              isAvailable: false,
              availability: null,
            },
          ],
        }),
    },
    searchParams: Promise.resolve(query),
  });
  const screen = await render(
    <NotificationProvider>{page}</NotificationProvider>,
  );
  await expect.element(screen.getByRole('alert')).toBeVisible();
  const form = document.querySelector('form');
  if (!form) throw new Error('Expected a bookmark removal form');
  // Exercise the submit event without running a server action in Browser Mode.
  form.addEventListener('submit', (event) => event.preventDefault(), {
    once: true,
  });
  form.requestSubmit();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

test('an older error link keeps its inline alert without a second announcement', async () => {
  const screen = await renderRemovalFailure();
  expect(screen.getByRole('alert').elements()).toHaveLength(1);
  await expect
    .element(screen.getByRole('heading', { name: 'Bookmarks' }))
    .not.toHaveFocus();
  expect(window.location.search).toBe('');
});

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
