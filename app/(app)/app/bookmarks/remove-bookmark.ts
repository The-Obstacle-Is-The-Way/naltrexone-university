// The remove-bookmark action's logic, outside the 'use server' module so a
// client cannot reach its test seams: an exported server action takes only its
// form data, because a client can call one with any arguments.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ROUTES } from '@/lib/routes';
import { setBookmark } from '@/src/adapters/controllers/bookmark-controller';
import type { RemoveBookmarkErrorCode } from './bookmarks-errors';

function failureUrl(error: RemoveBookmarkErrorCode) {
  // The form keeps its key after a failed attempt. Each retry needs a new alert.
  const query = new URLSearchParams({ error, signal: crypto.randomUUID() });
  return `${ROUTES.APP_BOOKMARKS}?${query}`;
}

export async function removeBookmark(
  formData: FormData,
  deps?: {
    setBookmarkFn?: typeof setBookmark;
    revalidatePathFn?: typeof revalidatePath;
    redirectFn?: (url: string) => never;
  },
) {
  const setBookmarkFn = deps?.setBookmarkFn ?? setBookmark;
  const revalidatePathFn = deps?.revalidatePathFn ?? revalidatePath;
  const redirectFn = deps?.redirectFn ?? redirect;

  const questionId = formData.get('questionId');
  if (typeof questionId !== 'string' || questionId === '') {
    return redirectFn(failureUrl('missing_question_id'));
  }

  const rawKey = formData.get('idempotencyKey');
  const idempotencyKey = typeof rawKey === 'string' ? rawKey : undefined;

  const result = await setBookmarkFn({
    questionId,
    bookmarked: false,
    idempotencyKey,
  });
  if (!result.ok) {
    return redirectFn(failureUrl('remove_failed'));
  }

  revalidatePathFn(ROUTES.APP_BOOKMARKS);
  const query = new URLSearchParams({
    toast: 'bookmark_removed',
    signal: idempotencyKey ?? crypto.randomUUID(),
  });
  return redirectFn(`${ROUTES.APP_BOOKMARKS}?${query}`);
}
