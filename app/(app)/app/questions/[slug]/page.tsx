import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { awaitRequestBoundary } from '@/app/(app)/app/request-boundary';
import { normalizeSearchParam } from '@/lib/search-params';
import { zQuestionSlug, zUuid } from '@/src/adapters/shared/zod-schemas';
import QuestionPageClient, {
  QuestionView,
  type QuestionViewProps,
} from './question-page-client';

export const maxDuration = 30;

export const metadata: Metadata = {
  title: 'Question - Addiction Boards',
};

export type { QuestionViewProps };
export { QuestionView };

/** An address can hold anything. What is not an ID is left out. */
function readId(value: string | string[] | undefined): string | undefined {
  return zUuid.safeParse(normalizeSearchParam(value)).data;
}

export default async function QuestionPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    from?: string | string[];
    mode?: string | string[];
    sessionId?: string | string[];
    attemptId?: string | string[];
    historyHref?: string | string[];
    historySeq?: string | string[];
    historyIndex?: string | string[];
  }>;
}) {
  const requestBoundary = awaitRequestBoundary();
  const paramsPromise = Promise.resolve(params);
  const searchParamsPromise = Promise.resolve(searchParams);

  await requestBoundary;

  const [{ slug }, resolvedSearchParams] = await Promise.all([
    paramsPromise,
    searchParamsPromise,
  ]);
  if (!zQuestionSlug.safeParse(slug).success) notFound();

  const from = normalizeSearchParam(resolvedSearchParams?.from);
  const mode = normalizeSearchParam(resolvedSearchParams?.mode);
  const sessionId = readId(resolvedSearchParams?.sessionId);
  const attemptId = readId(resolvedSearchParams?.attemptId);
  const historyHref = normalizeSearchParam(resolvedSearchParams?.historyHref);
  const historySeq = normalizeSearchParam(resolvedSearchParams?.historySeq);
  const historyIndex = normalizeSearchParam(resolvedSearchParams?.historyIndex);
  const normalizedAttemptId =
    mode === 'review' && sessionId && attemptId ? undefined : attemptId;

  if (mode === 'review' && sessionId && attemptId) {
    console.info('[Telemetry]', {
      event: 'review_identifier_normalized',
      mode,
      normalizedTo: 'sessionId',
      hadAttemptId: true,
      hadSessionId: true,
      // BUG-325: the caller's text, so capped.
      slug: slug.slice(0, 100),
      from: from?.slice(0, 100),
    });
  }

  return (
    <QuestionPageClient
      slug={slug}
      from={from}
      mode={mode}
      sessionId={sessionId}
      attemptId={normalizedAttemptId}
      historyHref={historyHref}
      historySeq={historySeq}
      historyIndex={historyIndex}
    />
  );
}
