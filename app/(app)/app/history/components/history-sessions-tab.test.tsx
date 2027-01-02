// @vitest-environment jsdom
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildHistorySessionsHref } from '@/app/(app)/app/history/history-search-params';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { GetSessionHistoryOutput } from '@/src/adapters/controllers/practice-controller';
import { MAX_PAGINATION_OFFSET } from '@/src/adapters/shared/validation-limits';
import { createSessionHistoryRow as createSessionHistoryRowShared } from '@/src/application/test-helpers/view-rows';
import { findAnchorByHref, parseHtml } from '@/tests/shared/dom-helpers';

const {
  fixtureSession1Id,
  fixtureSessionExamId,
  fixtureSessionLongId,
  fixtureSessionTutorId,
} = vi.hoisted(() => ({
  fixtureSession1Id: crypto.randomUUID(),
  fixtureSessionExamId: crypto.randomUUID(),
  fixtureSessionLongId: crypto.randomUUID(),
  fixtureSessionTutorId: crypto.randomUUID(),
}));

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

let HistorySessionsTab: typeof import('./history-sessions-tab').HistorySessionsTab;
let SessionSummaryContent: ComponentType<{
  mode: 'tutor' | 'exam';
  fractionLabel: string;
  accuracyLabel: string;
  durationLabel: string;
  endedOn: string;
}>;

beforeAll(async () => {
  const module = await import('./history-sessions-tab');
  HistorySessionsTab = module.HistorySessionsTab;
  SessionSummaryContent =
    module.SessionSummaryContent as typeof SessionSummaryContent;
});

type SessionHistoryResult = ActionResult<GetSessionHistoryOutput>;
type SessionHistoryRow = GetSessionHistoryOutput['rows'][number];

// The suite's rows keep its fixture sessionId unless a case passes another.
function makeSessionHistoryRow(
  overrides: Partial<SessionHistoryRow> = {},
): SessionHistoryRow {
  return createSessionHistoryRowShared({
    sessionId: fixtureSession1Id,
    ...overrides,
  });
}

function getClassTokens(className: string): Set<string> {
  return new Set(className.split(/\s+/).filter(Boolean));
}

function findSessionRowById(doc: Document, sessionId: string) {
  return (
    doc
      .querySelector(`button[aria-controls="breakdown-${sessionId}"]`)
      ?.closest('li') ?? undefined
  );
}

describe('HistorySessionsTab', () => {
  it('renders SessionSummaryContent with mode, score, duration, and date', () => {
    const html = renderToStaticMarkup(
      <SessionSummaryContent
        mode="exam"
        fractionLabel="8/10"
        accuracyLabel="80%"
        durationLabel="20m"
        endedOn="Feb 7, 2026"
      />,
    );

    expect(html).toContain('Exam');
    expect(html).toContain('8/10 correct (80%)');
    expect(html).toContain('20m');
    expect(html).toContain('Feb 7, 2026');
  });

  it('renders session rows with expected summary fields', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSession1Id,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: 'q-1',
            answered: 10,
            scored: 10,
            correct: 8,
            accuracy: 0.8,
            durationSeconds: 1200,
            startedAt: '2026-02-07T00:00:00.000Z',
            endedAt: '2026-02-07T00:20:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const breakdownToggle = doc.querySelector(
      `button[aria-controls="breakdown-${fixtureSession1Id}"]`,
    );

    expect(html).toContain('Exam');
    expect(html).toContain('8/10 correct (80%)');
    expect(html).toContain('20m');
    expect(html).toContain('Feb 7, 2026');
    expect(breakdownToggle).not.toBeNull();
    expect(breakdownToggle?.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders showing-count context and mode filter controls', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSession1Id,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: 'q-1',
            answered: 10,
            scored: 10,
            correct: 8,
            accuracy: 0.8,
            durationSeconds: 1200,
            startedAt: '2026-02-07T00:00:00.000Z',
            endedAt: '2026-02-07T00:20:00.000Z',
          },
        ],
        total: 3,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);

    expect(html).toContain('Showing 1–1 of 3 sessions');
    expect(html).toContain('mode=tutor');
    expect(html).toContain('mode=exam');
  });

  it('renders Previous and Next pagination links with shared header-action styling', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: Array.from({ length: 20 }, (_, index) =>
          makeSessionHistoryRow({
            sessionId: `session-${index + 1}`,
            firstQuestionSlug: `q-${index + 1}`,
          }),
        ),
        total: 60,
        limit: 20,
        offset: 20,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const previousLink = Array.from(doc.querySelectorAll('a')).find(
      (link) => link.textContent?.trim() === 'Previous',
    );
    const nextLink = Array.from(doc.querySelectorAll('a')).find(
      (link) => link.textContent?.trim() === 'Next',
    );

    expect(previousLink).not.toBeUndefined();
    expect(nextLink).not.toBeUndefined();

    const previousClassName = previousLink?.getAttribute('class') ?? '';
    const nextClassName = nextLink?.getAttribute('class') ?? '';

    expect(previousClassName).toContain('h-auto');
    expect(previousClassName).toContain('p-0');
    expect(previousClassName).toContain('text-muted-foreground');
    expect(previousClassName).toContain('no-underline');
    expect(previousClassName).toContain('hover:text-foreground');
    expect(previousClassName).toContain('hover:no-underline');
    expect(nextClassName).toContain('h-auto');
    expect(nextClassName).toContain('p-0');
    expect(nextClassName).toContain('text-muted-foreground');
    expect(nextClassName).toContain('no-underline');
    expect(nextClassName).toContain('hover:text-foreground');
    expect(nextClassName).toContain('hover:no-underline');
  });

  it('offers no Next past the last place that the server reads', () => {
    const linksAt = (offset: number) => {
      const result: SessionHistoryResult = {
        ok: true,
        data: {
          rows: [makeSessionHistoryRow({ sessionId: fixtureSession1Id })],
          total: 2 * MAX_PAGINATION_OFFSET,
          limit: 20,
          offset,
        },
      };
      const doc = parseHtml(
        renderToStaticMarkup(<HistorySessionsTab result={result} />),
      );
      return Array.from(doc.querySelectorAll('a'), (link) => link.textContent);
    };

    expect(linksAt(MAX_PAGINATION_OFFSET - 20)).toContain('Next');
    expect(linksAt(MAX_PAGINATION_OFFSET)).not.toContain('Next');
    expect(linksAt(MAX_PAGINATION_OFFSET)).toContain('Previous');
  });

  it('renders the session summary as a primary review link when a first question exists', () => {
    const row = {
      sessionId: fixtureSession1Id,
      mode: 'exam' as const,
      questionCount: 10,
      answered: 10,
      scored: 10,
      correct: 8,
      accuracy: 0.8,
      durationSeconds: 1200,
      startedAt: '2026-02-07T00:00:00.000Z',
      endedAt: '2026-02-07T00:20:00.000Z',
      firstQuestionSlug: 'q-1',
    };
    const result = {
      ok: true as const,
      data: {
        rows: [row],
        total: 1,
        limit: 20,
        offset: 0,
      },
    } satisfies SessionHistoryResult;

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const reviewLink = Array.from(doc.querySelectorAll('a')).find((link) =>
      link.textContent?.includes('8/10 correct (80%)'),
    );
    const reviewLinkClassTokens = getClassTokens(
      reviewLink?.getAttribute('class') ?? '',
    );

    expect(reviewLink?.getAttribute('href')).toContain('/app/questions/q-1');
    expect(reviewLink?.getAttribute('href')).toContain('mode=review');
    expect(reviewLink?.getAttribute('href')).toContain(
      `sessionId=${fixtureSession1Id}`,
    );
    expect(reviewLinkClassTokens.has('rounded-md')).toBe(true);
    expect(reviewLinkClassTokens.has('text-sm')).toBe(true);
    expect(reviewLinkClassTokens.has('text-foreground')).toBe(true);
    expect(reviewLinkClassTokens.has('ring-focus')).toBe(true);
    expect(reviewLinkClassTokens.has('hover:underline')).toBe(false);
    expect(reviewLinkClassTokens.has('transition-colors')).toBe(false);
    expect(html).toContain('data-session-summary-content="true"');
  });

  it('renders clickable row affordances when session review is available', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSession1Id,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: 'q-1',
            answered: 10,
            scored: 10,
            correct: 8,
            accuracy: 0.8,
            durationSeconds: 1200,
            startedAt: '2026-02-07T00:00:00.000Z',
            endedAt: '2026-02-07T00:20:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const row = findSessionRowById(doc, fixtureSession1Id);
    const rowClassTokens = getClassTokens(row?.getAttribute('class') ?? '');

    expect(row).toBeDefined();
    expect(rowClassTokens.has('cursor-pointer')).toBe(true);
    expect(rowClassTokens.has('rounded-xl')).toBe(true);
    expect(rowClassTokens.has('p-3')).toBe(true);
    expect(rowClassTokens.has('bg-foreground/[0.08]')).toBe(true);
    expect(rowClassTokens.has('bg-foreground/5')).toBe(false);
    expect(rowClassTokens.has('hover:bg-foreground/[0.08]')).toBe(false);
    expect(rowClassTokens.has('transition-colors')).toBe(false);
    expect(rowClassTokens.has('border')).toBe(false);
    expect(rowClassTokens.has('border-border/60')).toBe(false);
    expect(rowClassTokens.has('bg-muted/20')).toBe(false);
    expect(rowClassTokens.has('dark:border-foreground/40')).toBe(false);
    expect(rowClassTokens.has('dark:hover:border-foreground/70')).toBe(false);
    expect(rowClassTokens.has('hover:bg-accent/40')).toBe(false);
    expect(rowClassTokens.has('dark:hover:bg-foreground/10')).toBe(false);
    expect(html).not.toContain('tabindex="0"');
    expect(html).not.toContain('role="link"');
    expect(html).not.toContain('tabindex="-1"');
  });

  it('does not render clickable row affordances when session review is unavailable', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSession1Id,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: null,
            answered: 10,
            scored: 10,
            correct: 8,
            accuracy: 0.8,
            durationSeconds: 1200,
            startedAt: '2026-02-07T00:00:00.000Z',
            endedAt: '2026-02-07T00:20:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const row = findSessionRowById(doc, fixtureSession1Id);
    const rowClassTokens = getClassTokens(row?.getAttribute('class') ?? '');

    expect(row).toBeDefined();
    expect(rowClassTokens.has('cursor-pointer')).toBe(false);
    expect(rowClassTokens.has('rounded-xl')).toBe(true);
    expect(rowClassTokens.has('p-3')).toBe(true);
    expect(rowClassTokens.has('bg-foreground/[0.08]')).toBe(true);
    expect(rowClassTokens.has('bg-foreground/5')).toBe(false);
    expect(rowClassTokens.has('hover:bg-foreground/[0.08]')).toBe(false);
    expect(rowClassTokens.has('transition-colors')).toBe(false);
    expect(rowClassTokens.has('border')).toBe(false);
    expect(rowClassTokens.has('border-border/60')).toBe(false);
    expect(rowClassTokens.has('bg-muted/20')).toBe(false);
    expect(rowClassTokens.has('dark:border-foreground/40')).toBe(false);
    expect(rowClassTokens.has('dark:hover:border-foreground/70')).toBe(false);
    expect(rowClassTokens.has('hover:bg-accent/40')).toBe(false);
    expect(html).not.toContain('role="link"');
    expect(html).not.toContain('tabindex="0"');
  });

  it('renders a compact Button chevron disclosure with no row chrome', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [makeSessionHistoryRow()],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const toggle = doc.querySelector(
      `button[aria-controls="breakdown-${fixtureSession1Id}"]`,
    );
    const icon = toggle?.querySelector('svg');
    const toggleClassTokens = getClassTokens(
      toggle?.getAttribute('class') ?? '',
    );
    const iconClassTokens = getClassTokens(icon?.getAttribute('class') ?? '');

    expect(toggle).not.toBeNull();
    expect(toggle?.textContent).toBe('');
    expect(toggle?.getAttribute('data-slot')).toBe('button');
    expect(toggle?.getAttribute('data-variant')).toBe('ghost');
    expect(toggleClassTokens.has('rounded-full')).toBe(false);
    expect(toggleClassTokens.has('border')).toBe(false);
    expect(toggleClassTokens.has('focus-visible:border-ring')).toBe(true);
    expect(toggleClassTokens.has('focus-visible:ring-ring/50')).toBe(true);
    expect(toggleClassTokens.has('focus-visible:ring-[3px]')).toBe(true);
    expect(icon).not.toBeNull();
    expect(iconClassTokens.has('size-4')).toBe(true);
    expect(iconClassTokens.has('text-foreground/60')).toBe(true);
    expect(iconClassTokens.has('transition-transform')).toBe(true);
    expect(iconClassTokens.has('rotate-180')).toBe(false);
  });

  it('wires collapsed disclosure accessibility attributes on the breakdown toggle', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [makeSessionHistoryRow()],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const toggle = doc.querySelector(
      `button[aria-controls="breakdown-${fixtureSession1Id}"]`,
    );

    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle?.getAttribute('aria-controls')).toBe(
      `breakdown-${fixtureSession1Id}`,
    );
    expect(toggle?.getAttribute('aria-label')).toContain(
      'View breakdown for Exam session: 8/10 correct (80%), 20m, Feb 7, 2026',
    );
  });

  it('uses SessionSummaryContent for non-link session summaries', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSession1Id,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: null,
            answered: 10,
            scored: 10,
            correct: 8,
            accuracy: 0.8,
            durationSeconds: 1200,
            startedAt: '2026-02-07T00:00:00.000Z',
            endedAt: '2026-02-07T00:20:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    expect(html).toContain('data-session-summary-content="true"');
  });

  it('shows exam zero-answered accuracy as 0%', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSessionExamId,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: 'q-exam',
            answered: 0,
            scored: 10,
            correct: 0,
            accuracy: 0,
            durationSeconds: 1200,
            startedAt: '2026-02-07T00:00:00.000Z',
            endedAt: '2026-02-07T00:20:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);

    expect(html).toContain('0/10 correct (0%)');
  });

  it('shows tutor zero-answered accuracy as 0%', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSessionTutorId,
            mode: 'tutor',
            questionCount: 10,
            firstQuestionSlug: 'q-tutor',
            answered: 0,
            scored: 10,
            correct: 0,
            accuracy: 0,
            durationSeconds: 180,
            startedAt: '2026-02-08T00:00:00.000Z',
            endedAt: '2026-02-08T00:03:00.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);

    expect(html).toContain('0/10 correct (0%)');
  });

  it('caps displayed durations over 120 minutes', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          {
            sessionId: fixtureSessionLongId,
            mode: 'exam',
            questionCount: 10,
            firstQuestionSlug: 'q-long',
            answered: 10,
            scored: 10,
            correct: 8,
            accuracy: 0.8,
            durationSeconds: 7_230,
            startedAt: '2026-02-08T00:00:00.000Z',
            endedAt: '2026-02-08T02:00:30.000Z',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');

    expect(doc.body.textContent).toContain('>120m');
    expect(doc.body.textContent).not.toContain('120m 30s');
  });

  it('renders empty state when there are no completed sessions', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [],
        total: 0,
        limit: 20,
        offset: 0,
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);

    expect(html).toContain('No completed sessions yet.');
    expect(html).toContain('href="/app/practice"');
  });

  it('renders an out-of-range empty page state with a back-to-first-page link when total is nonzero', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [],
        total: 21,
        limit: 20,
        offset: 20,
      },
    };

    const html = renderToStaticMarkup(
      <HistorySessionsTab result={result} modeFilter="exam" />,
    );
    const doc = parseHtml(html);
    const backToFirstPageLink = findAnchorByHref(
      doc,
      buildHistorySessionsHref({ limit: 20, offset: 0, mode: 'exam' }),
    );

    expect(html).toContain('No more sessions on this page.');
    expect(html).not.toContain('No completed sessions yet.');
    expect(backToFirstPageLink).not.toBeNull();
    expect(backToFirstPageLink?.textContent?.trim()).toBe('Back to first page');
  });

  it('renders an error card when result is not ok', () => {
    const result: ActionResult<never> = {
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Unable to load sessions.',
      },
    };

    const html = renderToStaticMarkup(<HistorySessionsTab result={result} />);

    expect(html).toContain('data-error-card="true"');
    expect(html).toContain('Unable to load sessions.');
  });

  // ADR-022 Decision 3: the score counts only scored items, and says how many
  // it leaves out.
  it('scores a session over its scored items and discloses the rest', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          makeSessionHistoryRow({
            questionCount: 10,
            answered: 9,
            scored: 8,
            correct: 6,
            accuracy: 0.75,
          }),
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const doc = parseHtml(
      renderToStaticMarkup(<HistorySessionsTab result={result} />),
    );

    expect(doc.body.textContent).toContain('6/8 correct (75%)');
    expect(doc.body.textContent).toContain(
      "2 questions aren't scored: withdrawn, under review, removed mid-session, or their answer was corrected.",
    );
  });

  it('shows no score when nothing in the session is scored', () => {
    const result: SessionHistoryResult = {
      ok: true,
      data: {
        rows: [
          makeSessionHistoryRow({
            questionCount: 2,
            answered: 2,
            scored: 0,
            correct: 0,
            accuracy: 0,
          }),
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    };

    const doc = parseHtml(
      renderToStaticMarkup(<HistorySessionsTab result={result} />),
    );

    expect(doc.body.textContent).toContain('0/0 correct (—)');
    expect(doc.body.textContent).toContain("2 questions aren't scored");
  });
});
