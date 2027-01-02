// @vitest-environment jsdom

import { redirect } from 'next/navigation';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { RefusedRequest } from '@/lib/report-refused-request';
import { ROUTES, toQuestionRoute } from '@/lib/routes';
import {
  type ActionResult,
  err,
  ok,
} from '@/src/adapters/controllers/action-result';
import type {
  BookmarkControllerDeps,
  GetBookmarksOutput,
} from '@/src/adapters/controllers/bookmark-controller';
import { getStemPreview } from '@/src/adapters/shared/stem-preview';
import {
  FakeAuthGateway,
  FakeGetBookmarkQuestionIdsUseCase,
  FakeGetBookmarkStatusUseCase,
  FakeGetBookmarksUseCase,
  FakeIdempotencyKeyRepository,
  FakeLogger,
  FakeRateLimiter,
  FakeSetBookmarkUseCase,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import { createAvailableBookmarkRow as createAvailableBookmarkRowShared } from '@/src/application/test-helpers/view-rows';
import { CheckEntitlementUseCase } from '@/src/application/use-cases/check-entitlement';
import type { User } from '@/src/domain/entities';
import { createSubscription, createUser } from '@/src/domain/test-helpers';
import { parseHtml } from '@/tests/shared/dom-helpers';

const { fixtureQuestion1Id, fixtureQuestionOrphanedId, fixtureUser1Id } =
  vi.hoisted(() => ({
    fixtureQuestion1Id: crypto.randomUUID(),
    fixtureQuestionOrphanedId: crypto.randomUUID(),
    fixtureUser1Id: crypto.randomUUID(),
  }));

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn() }),
}));

function getClassTokens(className: string): Set<string> {
  return new Set(className.split(/\s+/).filter(Boolean));
}

type AvailableBookmarkRow = Extract<
  GetBookmarksOutput['rows'][number],
  { isAvailable: true }
>;

// The suite's rows keep its fixture questionId unless a case passes another.
function createAvailableBookmarkRow(
  overrides: Partial<AvailableBookmarkRow> = {},
): AvailableBookmarkRow {
  return createAvailableBookmarkRowShared({
    questionId: fixtureQuestion1Id,
    ...overrides,
  });
}

function createBookmarksSuccessResult(
  rows: GetBookmarksOutput['rows'] = [createAvailableBookmarkRow()],
): ActionResult<GetBookmarksOutput> {
  return ok({ rows });
}

function createGetBookmarksFn(
  result: ActionResult<GetBookmarksOutput> = createBookmarksSuccessResult(),
) {
  return vi.fn(async () => result);
}

type BookmarkActionControllerDeps = BookmarkControllerDeps & {
  setBookmarkUseCase: FakeSetBookmarkUseCase;
};

function createBookmarkActionControllerDeps(overrides?: {
  user?: User | null;
  isEntitled?: boolean;
  setBookmarkOutput?: { bookmarked: boolean };
}): BookmarkActionControllerDeps {
  const user =
    overrides?.user === undefined
      ? createUser({
          id: fixtureUser1Id,
          email: 'user@example.com',
          createdAt: new Date('2026-02-01T00:00:00Z'),
          updatedAt: new Date('2026-02-01T00:00:00Z'),
        })
      : overrides.user;
  const now = new Date('2026-02-01T00:00:00Z');

  const subscriptionRepository = new FakeSubscriptionRepository(
    overrides?.isEntitled === false
      ? []
      : [
          createSubscription({
            userId: user?.id ?? fixtureUser1Id,
            status: 'active',
            currentPeriodEnd: new Date('2026-12-31T00:00:00Z'),
          }),
        ],
  );

  return {
    authGateway: new FakeAuthGateway(user),
    logger: new FakeLogger(),
    rateLimiter: new FakeRateLimiter(),
    idempotencyKeyRepository: new FakeIdempotencyKeyRepository(() => now),
    checkEntitlementUseCase: new CheckEntitlementUseCase(
      subscriptionRepository,
      () => now,
    ),
    setBookmarkUseCase: new FakeSetBookmarkUseCase(
      overrides?.setBookmarkOutput ?? { bookmarked: false },
    ),
    getBookmarksUseCase: new FakeGetBookmarksUseCase({ rows: [] }),
    getBookmarkQuestionIdsUseCase: new FakeGetBookmarkQuestionIdsUseCase({
      questionIds: [],
    }),
    getBookmarkStatusUseCase: new FakeGetBookmarkStatusUseCase({
      bookmarked: false,
    }),
    now: () => now,
  };
}

let BookmarksView: typeof import('./page').BookmarksView;
let BookmarksPage: typeof import('./page').default;
let renderBookmarks: typeof import('./page').renderBookmarks;
let removeBookmark: typeof import('./remove-bookmark').removeBookmark;
let setBookmark: typeof import('@/src/adapters/controllers/bookmark-controller').setBookmark;

beforeAll(async () => {
  const [pageModule, actionsModule, bookmarkControllerModule] =
    await Promise.all([
      import('./page'),
      import('./remove-bookmark'),
      import('@/src/adapters/controllers/bookmark-controller'),
    ]);

  BookmarksView = pageModule.BookmarksView;
  BookmarksPage = pageModule.default;
  renderBookmarks = pageModule.renderBookmarks;
  removeBookmark = actionsModule.removeBookmark;
  setBookmark = bookmarkControllerModule.setBookmark;
});

describe('app/(app)/app/bookmarks', () => {
  it('waits for searchParams before loading bookmarks behind the request boundary', async () => {
    let releaseSearchParams:
      | ((value: {
          error?: string | string[];
          toast?: string | string[];
        }) => void)
      | undefined;
    const getBookmarksFn = createGetBookmarksFn();
    const pagePromise = BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: new Promise((resolve) => {
        releaseSearchParams = resolve;
      }),
    });

    expect(getBookmarksFn).not.toHaveBeenCalled();

    releaseSearchParams?.({});

    const element = await pagePromise;
    const html = renderToStaticMarkup(element);

    expect(getBookmarksFn).toHaveBeenCalledTimes(1);
    expect(html).toContain('Bookmarks');
    expect(html).toContain('Stem for q1');
  });

  it('renders a truncated stem preview as the card title instead of raw slug text', () => {
    const longStem =
      'A very long stem that should be truncated in the card title for readability in bookmarks lists.';
    const expectedPreview = getStemPreview(longStem, 80);
    const html = renderToStaticMarkup(
      <BookmarksView
        rows={[
          {
            isAvailable: true,
            questionId: fixtureQuestion1Id,
            slug: 'q-1',
            stemMd: longStem,
            difficulty: 'easy',
            bookmarkedAt: '2026-02-01T00:00:00.000Z',
          },
        ]}
      />,
    );

    expect(html).toContain(expectedPreview);
    expect(html).toContain(longStem);
    expect(html).not.toContain('>q-1<');
  });

  it('renders stem description as plain text (no raw markdown syntax)', () => {
    const stemMd = '# Heading with [link](https://example.com) and **bold**';
    const html = renderToStaticMarkup(
      <BookmarksView
        rows={[
          {
            isAvailable: true,
            questionId: fixtureQuestion1Id,
            slug: 'q-1',
            stemMd,
            difficulty: 'easy',
            bookmarkedAt: '2026-02-01T00:00:00.000Z',
          },
        ]}
      />,
    );

    expect(html).toContain('Heading with link and bold');
    expect(html).not.toContain('# Heading');
    expect(html).not.toContain('[link](https://example.com)');
    expect(html).not.toContain('**bold**');
  });

  it('hides body text when stem plain text is short enough to fit the title', () => {
    const stemMd = 'Short stem question about pharmacology';
    const html = renderToStaticMarkup(
      <BookmarksView
        rows={[
          {
            isAvailable: true,
            questionId: fixtureQuestion1Id,
            slug: 'q-1',
            stemMd,
            difficulty: 'easy',
            bookmarkedAt: '2026-02-01T00:00:00.000Z',
          },
        ]}
      />,
    );

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const text = doc.body.textContent ?? '';

    const occurrences = text.split(stemMd).length - 1;
    expect(occurrences).toBe(1);
  });

  it('renders available bookmarks as standalone tonal rows with title-link navigation only', () => {
    const reviewHref = toQuestionRoute('q-1', {
      from: 'bookmarks',
      mode: 'review',
    });
    const html = renderToStaticMarkup(
      <BookmarksView
        rows={[
          {
            isAvailable: true,
            questionId: fixtureQuestion1Id,
            slug: 'q-1',
            stemMd: 'Stem for q1',
            difficulty: 'easy',
            bookmarkedAt: '2026-02-01T00:00:00.000Z',
          },
        ]}
      />,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const list = doc.querySelector('ul');
    const listTokens = getClassTokens(list?.getAttribute('class') ?? '');
    const bookmarkRow = doc.querySelector('li > div');
    const bookmarkRowTokens = getClassTokens(
      bookmarkRow?.getAttribute('class') ?? '',
    );
    const reviewLink = Array.from(doc.querySelectorAll('a')).find(
      (anchor) => anchor.getAttribute('href') === reviewHref,
    );
    const reviewLinkTokens = getClassTokens(
      reviewLink?.getAttribute('class') ?? '',
    );
    const removeButton = Array.from(doc.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Remove',
    );
    const removeButtonTokens = getClassTokens(
      removeButton?.getAttribute('class') ?? '',
    );

    expect(html).toContain('Bookmarks');
    expect(html).toContain('Stem for q1');
    expect(html).toContain('easy');
    expect(html).toContain('Bookmarked Feb 1, 2026');
    expect(html).not.toContain('>Review<');
    expect(html).not.toContain('aria-label="Review question: Stem for q1"');
    expect(html).toContain('Remove');
    expect(html).toContain('aria-label="Remove bookmark: Stem for q1"');
    expect(html).toContain('Go to Practice');
    expect(html).toContain(`href="${ROUTES.APP_PRACTICE}"`);
    expect(listTokens.has('space-y-4')).toBe(true);
    expect(listTokens.has('space-y-3')).toBe(false);
    expect(doc.querySelector('li [data-slot="card"]')).toBeNull();
    expect(bookmarkRowTokens.has('rounded-2xl')).toBe(true);
    expect(bookmarkRowTokens.has('bg-foreground/[0.08]')).toBe(true);
    expect(bookmarkRowTokens.has('p-4')).toBe(true);
    expect(bookmarkRowTokens.has('transition-colors')).toBe(true);
    expect(bookmarkRowTokens.has('hover:bg-foreground/[0.12]')).toBe(true);
    expect(bookmarkRowTokens.has('cursor-pointer')).toBe(true);
    expect(bookmarkRowTokens.has('shadow-sm')).toBe(false);
    expect(bookmarkRowTokens.has('dark:border-foreground/40')).toBe(false);
    expect(reviewLink).not.toBeUndefined();
    expect(reviewLinkTokens.has('hover:underline')).toBe(false);
    expect(reviewLinkTokens.has('ring-focus')).toBe(true);
    expect(removeButtonTokens.has('rounded-full')).toBe(true);
  });

  it('renders an idempotency key field in the remove-bookmark form', () => {
    const html = renderToStaticMarkup(
      <BookmarksView rows={[createAvailableBookmarkRow()]} />,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const removeForm = doc.querySelector(
      `form#remove-bookmark-${fixtureQuestion1Id}`,
    );
    const questionIdField = removeForm?.querySelector(
      'input[name="questionId"][type="hidden"]',
    );
    const idempotencyKeyField = removeForm?.querySelector(
      'input[name="idempotencyKey"][type="hidden"]',
    );

    expect(questionIdField?.getAttribute('value')).toBe(fixtureQuestion1Id);
    expect(idempotencyKeyField).not.toBeNull();
    expect(idempotencyKeyField?.getAttribute('value')).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });

  it('renders empty state when no bookmarks exist', () => {
    const html = renderToStaticMarkup(<BookmarksView rows={[]} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const emptyCard = doc.querySelector('[data-slot="card"]');
    const emptyCardTokens = getClassTokens(
      emptyCard?.getAttribute('class') ?? '',
    );

    expect(html).toContain('Bookmarks');
    expect(html).toContain('No bookmarks yet.');
    expect(html).toContain(
      'Bookmark questions as you practice to review them later.',
    );
    expect(html).toContain('Start practicing');
    expect(html).toContain(`href="${ROUTES.APP_PRACTICE}"`);
    expect(emptyCardTokens.has('dark:border-foreground/40')).toBe(false);
  });

  it('renders unavailable bookmarks as static tonal rows without review affordances', () => {
    const html = renderToStaticMarkup(
      <BookmarksView
        rows={[
          {
            isAvailable: false,
            availability: null,
            questionId: fixtureQuestionOrphanedId,
            bookmarkedAt: '2026-02-01T00:00:00.000Z',
          },
        ]}
      />,
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const unavailableRow = doc.querySelector('li > div');
    const unavailableRowTokens = getClassTokens(
      unavailableRow?.getAttribute('class') ?? '',
    );
    const unavailableListItem = doc.querySelector('li');

    expect(html).toContain('[Question no longer available]');
    expect(html).toContain('Bookmarked Feb 1, 2026');
    expect(html).toContain('Remove');
    expect(unavailableRowTokens.has('rounded-2xl')).toBe(true);
    expect(unavailableRowTokens.has('bg-foreground/[0.08]')).toBe(true);
    expect(unavailableRowTokens.has('p-4')).toBe(true);
    expect(unavailableRowTokens.has('cursor-pointer')).toBe(false);
    expect(unavailableRowTokens.has('transition-colors')).toBe(false);
    expect(html).not.toContain('Review question:');
    expect(unavailableListItem?.querySelectorAll('a')).toHaveLength(0);
  });

  // ADR-022 Decision 1, Pattern Registry F-11: the row names the question's
  // state, as History names an item never answered, and shows no content.
  it.each([
    ['withdrawn', 'This question was withdrawn.', 'Withdrawn'],
    ['under_review', 'This question is under review.', 'Under review'],
    ['retired', 'This question has been retired from the bank.', 'Retired'],
  ] as const)(
    'names a bookmarked question that is %s',
    (availability, heading, label) => {
      const html = renderToStaticMarkup(
        <BookmarksView
          rows={[
            {
              isAvailable: false,
              availability,
              questionId: fixtureQuestionOrphanedId,
              bookmarkedAt: '2026-02-01T00:00:00.000Z',
            },
          ]}
        />,
      );
      const item = new DOMParser()
        .parseFromString(html, 'text/html')
        .querySelector('li');

      expect(item?.querySelector('.font-medium')?.textContent).toBe(heading);
      expect(item?.querySelector('.text-xs span')?.textContent).toBe(label);
      expect(item?.textContent).not.toContain('[Question no longer available]');
      expect(item?.textContent).not.toContain('removed or unpublished');
      expect(item?.textContent).not.toContain('Unavailable');
      expect(item?.querySelectorAll('a')).toHaveLength(0);
    },
  );

  it('renders an error state when bookmarks load fails', () => {
    const element = renderBookmarks({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to load bookmarks.');
    expect(html).toContain('Internal error');
    expect(html).toContain('Go to Practice');
  });

  // BUG-365: client navigation keeps the layout, so its gate does not rerun.
  it('sends a learner without a subscription to Pricing instead of a bare refusal', () => {
    renderBookmarks({
      ok: false,
      error: { code: 'UNSUBSCRIBED', message: 'Subscription required' },
    });

    expect(vi.mocked(redirect)).toHaveBeenCalledWith(
      '/pricing?reason=subscription_required',
    );
  });

  it('renders ok state via renderBookmarks', () => {
    const element = renderBookmarks(
      ok({
        rows: [],
      }),
    );
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Bookmarks');
    expect(html).toContain('No bookmarks yet.');
  });

  it('calls revalidatePath when removeBookmark succeeds', async () => {
    const setBookmarkFn = vi.fn(async () => ok({ bookmarked: false }));
    const revalidatePathFn = vi.fn();

    const formData = new FormData();
    formData.set('questionId', fixtureQuestion1Id);

    await expect(
      removeBookmark(formData, {
        setBookmarkFn,
        revalidatePathFn,
        redirectFn: (url: string): never => {
          throw new Error(`redirect:${url}`);
        },
      }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(
        /^redirect:\/app\/bookmarks\?toast=bookmark_removed&signal=[0-9a-f-]{36}$/,
      ),
    });

    expect(setBookmarkFn).toHaveBeenCalledWith({
      questionId: fixtureQuestion1Id,
      bookmarked: false,
    });
    expect(revalidatePathFn).toHaveBeenCalledWith(ROUTES.APP_BOOKMARKS);
  });

  it('passes desired removal state and idempotencyKey from the form data to setBookmarkFn', async () => {
    const setBookmarkFn = vi.fn(async () => ok({ bookmarked: false }));

    const formData = new FormData();
    formData.set('questionId', fixtureQuestion1Id);
    formData.set('idempotencyKey', '11111111-1111-1111-1111-111111111111');

    await expect(
      removeBookmark(formData, {
        setBookmarkFn,
        revalidatePathFn: vi.fn(),
        redirectFn: (url: string): never => {
          throw new Error(`redirect:${url}`);
        },
      }),
    ).rejects.toMatchObject({
      message: `redirect:${ROUTES.APP_BOOKMARKS}?toast=bookmark_removed&signal=11111111-1111-1111-1111-111111111111`,
    });

    expect(setBookmarkFn).toHaveBeenCalledWith({
      questionId: fixtureQuestion1Id,
      bookmarked: false,
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    });
  });

  it('replays the original removal result when duplicate submissions reuse the same idempotency key', async () => {
    const deps = createBookmarkActionControllerDeps({
      setBookmarkOutput: { bookmarked: false },
    });
    const revalidatePathFn = vi.fn();
    const questionId = '11111111-1111-1111-1111-111111111111';
    const idempotencyKey = '22222222-2222-2222-2222-222222222222';

    async function submitRemoval() {
      const formData = new FormData();
      formData.set('questionId', questionId);
      formData.set('idempotencyKey', idempotencyKey);

      return removeBookmark(formData, {
        setBookmarkFn: (input) => setBookmark(input, deps),
        revalidatePathFn,
        redirectFn: (url: string): never => {
          throw new Error(`redirect:${url}`);
        },
      });
    }

    await expect(submitRemoval()).rejects.toMatchObject({
      message: `redirect:${ROUTES.APP_BOOKMARKS}?toast=bookmark_removed&signal=${idempotencyKey}`,
    });
    await expect(submitRemoval()).rejects.toMatchObject({
      message: `redirect:${ROUTES.APP_BOOKMARKS}?toast=bookmark_removed&signal=${idempotencyKey}`,
    });

    expect(deps.setBookmarkUseCase.inputs).toEqual([
      {
        userId: fixtureUser1Id,
        questionId,
        bookmarked: false,
      },
    ]);
    expect(revalidatePathFn).toHaveBeenCalledTimes(2);
  });

  // The form reports only what it refuses itself. The server reports the rest.
  it.each([
    [undefined, 'missing_question_id', 1],
    ['', 'missing_question_id', 1],
    ['not-a-uuid', 'remove_failed', 0],
  ])(
    'gives each failure a fresh signal for questionId %s on the same form',
    async (questionId, code, reports) => {
      const formData = new FormData();
      if (questionId !== undefined) formData.set('questionId', questionId);
      const key = crypto.randomUUID();
      formData.set('idempotencyKey', key);
      const deps = createBookmarkActionControllerDeps();
      const signals = new Set<string>();
      const reported: RefusedRequest[] = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(
          removeBookmark(formData, {
            setBookmarkFn: (input) => setBookmark(input, deps),
            reportRefusal: async (refused) => {
              reported.push(refused);
            },
            redirectFn: (target) => {
              const url = new URL(target, 'https://example.org');
              expect(url.pathname).toBe(ROUTES.APP_BOOKMARKS);
              expect(url.searchParams.get('error')).toBe(code);
              const signal = url.searchParams.get('signal');
              expect(signal).toBeTruthy();
              expect(signal).not.toBe(key);
              if (signal) signals.add(signal);
              throw new Error('redirect');
            },
          }),
        ).rejects.toThrow('redirect');
      }
      expect(signals.size).toBe(2);
      expect(reported).toHaveLength(2 * reports);
    },
  );

  // DEBT-559: the form refuses before any request exists, so nothing else can
  // tell the owner that removing a bookmark is broken.
  it('reports a form that came without its question', async () => {
    const reported: RefusedRequest[] = [];

    await expect(
      removeBookmark(new FormData(), {
        redirectFn: () => {
          throw new Error('redirect');
        },
        reportRefusal: async (refused) => {
          reported.push(refused);
        },
      }),
    ).rejects.toThrow('redirect');

    expect(reported).toEqual([
      {
        request: 'setBookmark',
        message: 'The form is incomplete',
        fields: ['questionId'],
      },
    ]);
  });

  it('redirects when removeBookmark cannot remove bookmark', async () => {
    const formData = new FormData();
    formData.set('questionId', fixtureQuestion1Id);

    await expect(
      removeBookmark(formData, {
        setBookmarkFn: async () => err('INTERNAL_ERROR', 'Boom'),
        redirectFn: (url: string): never => {
          throw new Error(`redirect:${url}`);
        },
      }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(
        /^redirect:\/app\/bookmarks\?error=remove_failed&signal=[0-9a-f-]{36}$/,
      ),
    });
  });

  it('loads bookmarks through the injected loader', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({ deps: { getBookmarksFn } });
    const html = renderToStaticMarkup(element);

    expect(getBookmarksFn).toHaveBeenCalledWith({});
    expect(html).toContain('Stem for q1');
  });

  it('renders a banner when redirected back with an error code', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({ error: 'remove_failed' }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to remove bookmark. Please try again.');
    expect(html).toContain('Stem for q1');
  });

  it('renders one removal alert in the server HTML without exposing the signal', async () => {
    const signal = 'opaque-failure-response';
    const page = await BookmarksPage({
      deps: { getBookmarksFn: createGetBookmarksFn() },
      searchParams: Promise.resolve({ error: 'remove_failed', signal }),
    });
    const html = renderToStaticMarkup(page);
    const alerts = parseHtml(html).querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe(
      'Unable to remove bookmark. Please try again.',
    );
    expect(html).not.toContain(signal);
  });

  it('renders a banner when redirected back with missing_question_id', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({ error: 'missing_question_id' }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to remove bookmark: missing question id.');
    expect(html).toContain('Stem for q1');
  });

  it('renders error banner when error searchParam is an array', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({ error: ['remove_failed'] }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to remove bookmark. Please try again.');
    expect(html).toContain('Stem for q1');
  });

  it('renders the first matching error when error searchParam has multiple values', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({
        error: ['remove_failed', 'missing_question_id'],
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to remove bookmark. Please try again.');
    expect(html).not.toContain(
      'Unable to remove bookmark: missing question id.',
    );
  });

  it('renders error banner when error searchParam is an array with missing_question_id', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({ error: ['missing_question_id'] }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to remove bookmark: missing question id.');
    expect(html).toContain('Stem for q1');
  });

  it('does not render an error when first error value is invalid even if a later value is valid', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({
        error: ['unknown_code', 'remove_failed'],
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Stem for q1');
    expect(html).not.toContain('Unable to remove bookmark');
  });

  it('renders page without error when toast searchParam is a multi-value array', async () => {
    const getBookmarksFn = createGetBookmarksFn();

    const element = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({
        toast: ['bookmark_removed', 'ignored'],
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Stem for q1');
    expect(html).not.toContain('Unable to remove bookmark');
  });

  it('keeps the removal alert when reloading the list also fails', async () => {
    const getBookmarksFn = createGetBookmarksFn(
      err('INTERNAL_ERROR', 'Load failed'),
    );
    const page = await BookmarksPage({
      deps: { getBookmarksFn },
      searchParams: Promise.resolve({
        error: 'remove_failed',
        signal: 'opaque',
      }),
    });
    const alerts = parseHtml(renderToStaticMarkup(page)).querySelectorAll(
      '[role="alert"]',
    );
    const messages = Array.from(alerts, (alert) => alert.textContent);
    expect(messages).toHaveLength(2);
    expect(messages).toContain('Unable to remove bookmark. Please try again.');
    expect(messages).toContain('Load failed');
  });

  it('renders an error view when the injected loader fails to load bookmarks', async () => {
    const getBookmarksFn = createGetBookmarksFn(err('INTERNAL_ERROR', 'Boom'));

    const element = await BookmarksPage({ deps: { getBookmarksFn } });
    const html = renderToStaticMarkup(element);

    expect(html).toContain('Unable to load bookmarks.');
    expect(html).toContain('Boom');
  });
});
