import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { setBookmark } from '@/src/adapters/controllers/bookmark-controller';
import { createQuestion } from '@/src/domain/test-helpers';
import { createInMemoryServer } from '../shared/in-memory-server-test-helpers';
import { removeBookmarkAction } from './bookmarks-actions';
import { BookmarksView } from './page';
import { removeBookmark } from './remove-bookmark';

vi.mock('./bookmarks-actions', { spy: true });
vi.mock('next/navigation', () => ({
  redirect: () => undefined,
  usePathname: () => '/app/bookmarks',
  useRouter: () => ({ replace: () => undefined }),
}));

// No styles are loaded here, so the dialog closes at once.
it('removes the bookmark when the learner confirms', async () => {
  const question = createQuestion({ id: crypto.randomUUID() });
  const server = createInMemoryServer({ questions: [question] });
  await server.bookmarks.add(server.user.id, question.id);
  const redirectFn = vi.fn();
  vi.mocked(removeBookmarkAction).mockImplementation((formData) =>
    removeBookmark(formData, {
      setBookmarkFn: (input) =>
        setBookmark(input, server.controllers.createBookmarkControllerDeps()),
      revalidatePathFn: () => undefined,
      redirectFn: redirectFn as never,
    }),
  );
  const screen = await render(
    <BookmarksView
      rows={[
        {
          isAvailable: true,
          questionId: question.id,
          slug: question.slug,
          stemMd: question.stemMd,
          difficulty: question.difficulty,
          bookmarkedAt: new Date().toISOString(),
        },
      ]}
    />,
  );

  await screen.getByRole('button', { name: /^Remove bookmark: / }).click();
  await screen
    .getByRole('button', { name: 'Remove bookmark', exact: true })
    .click();

  await expect
    .poll(() => redirectFn.mock.calls.flat())
    .toEqual([expect.stringContaining('toast=bookmark_removed')]);
  await expect(
    server.bookmarks.exists(server.user.id, question.id),
  ).resolves.toBe(false);
});
