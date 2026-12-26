import type { Metadata } from 'next';
import Link from 'next/link';
import { awaitRequestBoundary } from '@/app/(app)/app/request-boundary';
import { redirectIfUnsubscribed } from '@/app/(app)/app/shared/redirect-if-unsubscribed';
import { ErrorCard } from '@/components/error-card';
import { IdempotencyKeyField } from '@/components/idempotency-key-field';
import {
  questionAvailabilityHeading,
  questionAvailabilityLabel,
} from '@/components/question/question-availability-notice';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDate } from '@/lib/format-date';
import { ROUTES, toQuestionRoute } from '@/lib/routes';
import { normalizeSearchParam } from '@/lib/search-params';
import { headerActionLinkClasses } from '@/lib/shared-styles';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import {
  type GetBookmarksOutput,
  getBookmarks,
} from '@/src/adapters/controllers/bookmark-controller';
import {
  getStemPreview,
  toPlainText,
} from '@/src/adapters/shared/stem-preview';
import { BookmarkRowShell } from './bookmark-row-shell';
import { removeBookmarkAction } from './bookmarks-actions';
import {
  getRemoveBookmarkErrorMessage,
  parseRemoveBookmarkErrorCode,
} from './bookmarks-errors';
import { BookmarksToast } from './bookmarks-toast';

export const maxDuration = 30;

export const metadata: Metadata = {
  title: 'Bookmarks - Addiction Boards',
};

function RemoveBookmarkControl({
  ariaLabelStem,
  questionId,
  removeFormId,
}: {
  ariaLabelStem: string;
  questionId: string;
  removeFormId: string;
}) {
  return (
    <>
      <form id={removeFormId} action={removeBookmarkAction}>
        <input type="hidden" name="questionId" value={questionId} />
        <IdempotencyKeyField />
      </form>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="rounded-full"
            aria-label={`Remove bookmark: ${ariaLabelStem}`}
          >
            Remove
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove bookmark?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the question from your bookmarks list.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            <AlertDialogAction
              type="submit"
              form={removeFormId}
              variant="destructive"
            >
              Remove bookmark
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function BookmarksView({
  rows,
  toast,
  signal,
  errorMessage,
}: {
  rows: GetBookmarksOutput['rows'];
  toast?: string | string[] | undefined;
  signal?: string | undefined;
  errorMessage?: string | null;
}) {
  return (
    <div className="space-y-6">
      {/* Older links without a response signal still get their inline error. */}
      {errorMessage && !signal ? <ErrorCard>{errorMessage}</ErrorCard> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:justify-between">
        <div>
          <BookmarksToast
            code={toast}
            signal={signal}
            errorMessage={errorMessage}
          />
          <p className="mt-1 text-base text-muted-foreground">
            Review questions you&apos;ve bookmarked.
          </p>
        </div>
        <Button asChild variant="link" className={headerActionLinkClasses}>
          <Link href={ROUTES.APP_PRACTICE}>Go to Practice</Link>
        </Button>
      </div>

      {rows.length === 0 ? (
        <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
          <div>No bookmarks yet.</div>
          <div className="mt-2">
            Bookmark questions as you practice to review them later.
          </div>
          <div className="mt-4">
            <Button asChild variant="outline" className="rounded-full">
              <Link href={ROUTES.APP_PRACTICE}>Start practicing</Link>
            </Button>
          </div>
        </Card>
      ) : (
        <ul className="space-y-4">
          {rows.map((row) => {
            const plainStem = row.isAvailable ? toPlainText(row.stemMd) : '';
            const ariaLabelStem = row.isAvailable
              ? getStemPreview(row.stemMd, 80)
              : 'unavailable question';
            const removeFormId = `remove-bookmark-${row.questionId}`;
            const reviewHref = row.isAvailable
              ? toQuestionRoute(row.slug, {
                  from: 'bookmarks',
                  mode: 'review',
                })
              : null;
            const availability = row.isAvailable ? null : row.availability;

            return (
              <li key={row.questionId}>
                {row.isAvailable && reviewHref ? (
                  <BookmarkRowShell
                    href={reviewHref}
                    className="cursor-pointer rounded-2xl bg-foreground/[0.08] p-4 transition-colors hover:bg-foreground/[0.12]"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                      <div className="space-y-2">
                        <div className="text-sm font-medium text-foreground">
                          <Link
                            href={reviewHref}
                            className="rounded-sm ring-focus"
                          >
                            {getStemPreview(row.stemMd, 80)}
                          </Link>
                        </div>
                        {plainStem.length > 80 && (
                          <div className="text-sm text-muted-foreground">
                            {plainStem}
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground">
                          <span className="capitalize">{row.difficulty}</span>
                          <span className="mx-2">•</span>
                          <span>Bookmarked {formatDate(row.bookmarkedAt)}</span>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2 sm:items-end">
                        <RemoveBookmarkControl
                          ariaLabelStem={ariaLabelStem}
                          questionId={row.questionId}
                          removeFormId={removeFormId}
                        />
                      </div>
                    </div>
                  </BookmarkRowShell>
                ) : (
                  <div className="rounded-2xl bg-foreground/[0.08] p-4">
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                      <div className="space-y-2">
                        {/* ADR-022 Decision 1, Pattern Registry F-11: the
                            row names the state and shows no content. */}
                        <div className="text-sm font-medium text-foreground">
                          {availability
                            ? questionAvailabilityHeading(availability)
                            : '[Question no longer available]'}
                        </div>
                        {availability ? null : (
                          <div className="text-sm text-muted-foreground">
                            This question was removed or unpublished.
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground">
                          <span>
                            {availability
                              ? questionAvailabilityLabel(availability)
                              : 'Unavailable'}
                          </span>
                          <span className="mx-2">•</span>
                          <span>Bookmarked {formatDate(row.bookmarkedAt)}</span>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2 sm:items-end">
                        <RemoveBookmarkControl
                          ariaLabelStem={ariaLabelStem}
                          questionId={row.questionId}
                          removeFormId={removeFormId}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function renderBookmarks(result: ActionResult<GetBookmarksOutput>) {
  redirectIfUnsubscribed([result]);
  if (!result.ok) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold font-heading tracking-tight text-foreground">
            Bookmarks
          </h1>
          <p className="mt-1 text-base text-muted-foreground">
            Unable to load bookmarks.
          </p>
        </div>
        <ErrorCard>{result.error.message}</ErrorCard>
        <Button asChild className="rounded-full">
          <Link href={ROUTES.APP_PRACTICE}>Go to Practice</Link>
        </Button>
      </div>
    );
  }

  return <BookmarksView rows={result.data.rows} />;
}

export type BookmarksPageDeps = {
  getBookmarksFn?: typeof getBookmarks;
};

export type BookmarksPageProps = {
  deps?: BookmarksPageDeps;
  searchParams?: Promise<{
    error?: string | string[];
    toast?: string | string[];
    signal?: string | string[];
    [key: string]: string | string[] | undefined;
  }>;
};

export default async function BookmarksPage(props?: BookmarksPageProps) {
  const getBookmarksFn = props?.deps?.getBookmarksFn ?? getBookmarks;
  const searchParamsPromise = Promise.resolve(props?.searchParams);
  await awaitRequestBoundary();
  const bookmarksPromise = getBookmarksFn({});

  const [searchParams, result] = await Promise.all([
    searchParamsPromise,
    bookmarksPromise,
  ]);
  const errorMessage = getRemoveBookmarkErrorMessage(
    parseRemoveBookmarkErrorCode(searchParams?.error),
  );
  const toast = searchParams?.toast;
  const signal = normalizeSearchParam(searchParams?.signal);
  if (!result.ok) return renderBookmarks(result);

  return (
    <BookmarksView
      rows={result.data.rows}
      toast={toast}
      signal={signal}
      errorMessage={errorMessage}
    />
  );
}
