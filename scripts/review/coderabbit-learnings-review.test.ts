import { describe, expect, it, vi } from 'vitest';
import { ghRunnerFailure } from '../lib/github-cli-test-helpers';
import { MemoryIssues } from '../watchers/github-alert-issues-test-helpers';
import {
  coverageStart,
  LEARNINGS_REVIEW_ISSUE_TITLE,
  learningReplies,
  readLearningReplies,
  reportLearnings,
  runFromCommandLine,
  suppressesFindings,
} from './coderabbit-learnings-review';

// A gh stand-in: answers each call in turn and records the arguments.
function scriptedGh(...answers: (string | Error)[]) {
  const calls: string[][] = [];
  const run = (args: string[]): string => {
    calls.push(args);
    const answer = answers.shift();
    if (answer === undefined)
      throw new Error(`Unexpected gh call: ${args.join(' ')}`);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { run, calls };
}

const NOW = new Date('2026-10-20T13:00:00Z');
// Eight days before NOW: where a first run, with no earlier report, starts.
const SINCE = new Date('2026-10-12T13:00:00Z');
const PR =
  'https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/pull';

// A comment as GitHub's REST API returns it.
const comment = (
  url: string,
  createdAt: string,
  body: string,
  login = 'coderabbitai[bot]',
) => ({ html_url: url, created_at: createdAt, body, user: { login } });

// The block CodeRabbit appends to a chat reply when it records a learning.
const recorded = (learning: string) =>
  [
    'Thanks for the clarification.',
    '<details>',
    '<summary>✏️ Learnings added</summary>',
    '',
    '```',
    'Learnt from: The-Obstacle-Is-The-Way',
    'Timestamp: 2026-10-19T10:00:00.000Z',
    `Learning: ${learning}`,
    '```',
    '',
    '> Note: Learnings are effective only in the context of similar code segments.',
    '</details>',
  ].join('\n');

const fact = comment(
  `${PR}/1444#discussion_r4235144831`,
  '2026-10-19T10:00:00Z',
  recorded('Workflow discovery is shared by two\ntests; update both together.'),
);
const leniency = comment(
  `${PR}/1438#issuecomment-6086302277`,
  '2026-10-13T17:52:31Z',
  recorded(
    'Removing notes from an archived record is fine. Do not request their restoration.',
  ),
);

describe('which learnings tell CodeRabbit to stop raising something (DEBT-515)', () => {
  it.each([
    'Do not recommend adding individual workflow paths to that contract.',
    'Do not require a GitHub App token solely for the current watch volume.',
    'The owner explicitly accepts the Vercel Hobby risk until the first sale.',
    'Conservative over-redaction of trailing free text is acceptable.',
    'DEBT-502 item 1 is not a prerequisite for DEBT-511.',
  ])('flags %j', (text) => {
    expect(suppressesFindings(text)).toBe(true);
  });

  it.each([
    'E2E runs use one shared Clerk user; account for session interference.',
    'Workflow discovery is shared by two tests; update both together.',
  ])('leaves %j unflagged', (text) => {
    expect(suppressesFindings(text)).toBe(false);
  });
});

describe('CodeRabbit learnings recorded in the past week (DEBT-515)', () => {
  it('lists replies that record a learning, newest first, with the day a pending one applies by itself', () => {
    expect(learningReplies([[leniency], [fact]], [], SINCE)).toEqual([
      {
        url: fact.html_url,
        number: 1444,
        recorded: '2026-10-19T10:00:00Z',
        recordedAt: '2026-10-19',
        appliesOn: '2026-11-18',
        learnings: [
          {
            text: 'Workflow discovery is shared by two tests; update both together.',
            suppresses: false,
          },
        ],
      },
      {
        url: leniency.html_url,
        number: 1438,
        recorded: '2026-10-13T17:52:31Z',
        recordedAt: '2026-10-13',
        appliesOn: '2026-11-12',
        learnings: [
          {
            text: 'Removing notes from an archived record is fine. Do not request their restoration.',
            suppresses: true,
          },
        ],
      },
    ]);
  });

  it('lists a learning CodeRabbit holds for approval, which it labels pending', () => {
    const pending = comment(
      `${PR}/1443#discussion_r4236308457`,
      '2026-10-19T10:00:00Z',
      recorded('A held learning.').replace(
        'Learnings added</summary>',
        'Learnings added — pending approval</summary>',
      ),
    );
    expect(learningReplies([[pending]], [], SINCE)[0]?.learnings).toEqual([
      { text: 'A held learning.', suppresses: false },
    ]);
  });

  it('numbers a learning recorded on a plain issue by that issue', () => {
    const onIssue = comment(
      'https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/issues/1449#issuecomment-1',
      '2026-10-19T10:00:00Z',
      recorded('A learning from an issue thread.'),
    );
    expect(learningReplies([[onIssue]], [], SINCE)[0]?.number).toBe(1449);
  });

  it('reads review-thread replies as well as PR comments', () => {
    expect(learningReplies([], [[fact]], SINCE).map((r) => r.url)).toEqual([
      fact.html_url,
    ]);
  });

  it('ignores cited learnings, other authors, and replies from before the start', () => {
    const cited = comment(
      `${PR}/1440#issuecomment-1`,
      '2026-10-19T10:00:00Z',
      '<details>\n<summary>🧠 Learnings used</summary>\n</details>',
    );
    const quoted = comment(
      `${PR}/1440#issuecomment-2`,
      '2026-10-19T10:00:00Z',
      recorded('An agent quoting the block.'),
      'The-Obstacle-Is-The-Way',
    );
    const lastWeeks = comment(
      `${PR}/1430#discussion_r4221572828`,
      '2026-10-12T12:59:59Z',
      recorded('Raised by an earlier weekly issue.'),
    );
    expect(learningReplies([[cited, quoted, lastWeeks]], [], SINCE)).toEqual(
      [],
    );
  });

  it('fails closed on malformed comment data', () => {
    expect(() => learningReplies([[{ html_url: 'x' }]], [], SINCE)).toThrow(
      'Invalid GitHub comment response',
    );
  });
});

describe('weekly learnings issue (DEBT-515)', () => {
  it('opens one issue with the learnings that stop findings first, quoted, and the rest after', async () => {
    const issues = new MemoryIssues();

    expect(
      await reportLearnings(
        learningReplies([[fact, leniency]], [], SINCE),
        issues,
      ),
    ).toBe('created');

    const [issue] = issues.issues;
    const body = issue?.body ?? '';
    expect(issue?.title).toBe(LEARNINGS_REVIEW_ISSUE_TITLE);
    expect(body).toContain('app.coderabbit.ai/learnings');
    expect(body).toContain(
      `[#1438](${leniency.html_url}), recorded 2026-10-13; if still pending and the opt-out is removed, applies by itself 2026-11-12\n  > Removing notes from an archived record is fine. Do not request their restoration.`,
    );
    expect(body).toContain(
      `[#1444](${fact.html_url}), recorded 2026-10-19: Workflow discovery is shared by two tests`,
    );
    expect(body.indexOf('#1438')).toBeLessThan(body.indexOf('#1444'));
  });

  it('says a listed learning means the knowledge-base opt-out is not holding (DEBT-544)', async () => {
    const issues = new MemoryIssues();
    await reportLearnings(learningReplies([[fact]], [], SINCE), issues);

    expect(issues.issues[0]?.body).toContain(
      "`.coderabbit.yaml` opts this repository out of CodeRabbit's knowledge base (DEBT-544). A learning recorded on a pull-request head that predates the opt-out is expected; one recorded on a head that carries it means the opt-out is not holding.",
    );
    expect(issues.issues[0]?.body).toContain(
      'While the opt-out holds, CodeRabbit uses no learning. If it is removed, a pending one applies by itself after 30 days unless the owner rejects it.',
    );
  });

  it('asks the owner to reject every listed learning (DEBT-544)', async () => {
    const issues = new MemoryIssues();
    await reportLearnings(learningReplies([[fact]], [], SINCE), issues);

    expect(issues.issues[0]?.body).toContain(
      'reject every listed learning under **Pending approvals**, or delete it if it has applied.',
    );
  });

  it('closes the issue in a week with no new learning', async () => {
    const issues = new MemoryIssues();
    await reportLearnings(learningReplies([[fact]], [], SINCE), issues);

    expect(await reportLearnings([], issues)).toBe('closed');
    expect(issues.issues[0]?.state).toBe('CLOSED');
  });

  it('reads both comment lists from the start, every page', () => {
    const gh = scriptedGh(JSON.stringify([[fact]]), JSON.stringify([[]]));

    expect(readLearningReplies(SINCE, gh.run).map((r) => r.url)).toEqual([
      fact.html_url,
    ]);
    expect(gh.calls).toEqual([
      [
        'api',
        '--paginate',
        '--slurp',
        'repos/{owner}/{repo}/issues/comments?since=2026-10-12T13:00:00.000Z&per_page=100',
      ],
      [
        'api',
        '--paginate',
        '--slurp',
        'repos/{owner}/{repo}/pulls/comments?since=2026-10-12T13:00:00.000Z&per_page=100',
      ],
    ]);
  });

  it('reports without touching GitHub issues on a dry run', async () => {
    const gh = scriptedGh(
      '[]',
      JSON.stringify([[fact, leniency]]),
      JSON.stringify([]),
    );
    const log = vi.fn();

    expect(
      await runFromCommandLine(
        ['--dry-run'],
        { log, error: vi.fn() },
        NOW,
        gh.run,
        null,
      ),
    ).toBe(0);
    expect(log).toHaveBeenCalledWith(
      'CodeRabbit learnings recorded since 2026-10-12T13:00:00.000Z: 2, 1 telling it to stop raising something (dry run; no issue touched)',
    );
    expect(gh.calls).toHaveLength(3);
  });

  it('opens the issue through gh on a scheduled run, assigned to the owner so GitHub notifies them', async () => {
    const gh = scriptedGh(
      '[]',
      JSON.stringify([[fact]]),
      JSON.stringify([]),
      '[]',
      '',
    );
    const log = vi.fn();

    expect(
      await runFromCommandLine(
        [],
        { log, error: vi.fn() },
        NOW,
        gh.run,
        'repo-owner',
      ),
    ).toBe(0);
    expect(gh.calls[4]).toEqual(
      expect.arrayContaining([
        'issue',
        'create',
        '--title',
        LEARNINGS_REVIEW_ISSUE_TITLE,
        '--assignee',
        'repo-owner',
      ]),
    );
    expect(log).toHaveBeenCalledWith(
      'CodeRabbit learnings recorded since 2026-10-12T13:00:00.000Z: 1, 0 telling it to stop raising something (created)',
    );
  });

  it('resumes from the last report after a missed run, reading every learning since it', async () => {
    const lastReport = JSON.stringify([
      {
        number: 9,
        title: LEARNINGS_REVIEW_ISSUE_TITLE,
        body: 'Earlier report.\n<!-- coderabbit-learnings-through: 2026-10-02T09:00:00Z -->\n',
        state: 'CLOSED',
      },
    ]);
    const gh = scriptedGh(
      lastReport,
      JSON.stringify([[]]),
      JSON.stringify([[]]),
    );

    expect(
      await runFromCommandLine(
        ['--dry-run'],
        { log: vi.fn(), error: vi.fn() },
        NOW,
        gh.run,
        null,
      ),
    ).toBe(0);
    expect(gh.calls[1]?.[3]).toContain('since=2026-10-02T09:00:00.000Z');
  });

  it('exits nonzero without detail when GitHub cannot be read', async () => {
    const gh = scriptedGh(new Error('HTTP 403 with a token in the message'));
    const error = vi.fn();

    expect(
      await runFromCommandLine([], { log: vi.fn(), error }, NOW, gh.run, null),
    ).toBe(1);
    expect(error).toHaveBeenCalledWith(
      'CodeRabbit learnings review failed; inspect GitHub comment and issue access.',
    );
  });

  it('adds gh’s own line when a gh call fails', async () => {
    const failure = await ghRunnerFailure('gh: Not Found (HTTP 404)\n');
    const error = vi.fn();
    expect(
      await runFromCommandLine(
        [],
        { log: vi.fn(), error },
        NOW,
        () => {
          throw failure;
        },
        null,
      ),
    ).toBe(1);
    expect(error).toHaveBeenCalledWith(
      'CodeRabbit learnings review failed; inspect GitHub comment and issue access. Cause: gh: Not Found (HTTP 404)',
    );
  });

  // 400 replies a minute apart from 2026-10-13T00:00Z, every fourth flagged.
  const busyWeek = () =>
    Array.from({ length: 400 }, (_, index) =>
      comment(
        `${PR}/${2000 + index}#issuecomment-${index}`,
        new Date(Date.UTC(2026, 9, 13) + index * 60_000)
          .toISOString()
          .replace('.000Z', 'Z'),
        recorded(
          `${index % 4 === 0 ? 'Do not flag this pattern. ' : ''}${'A long learning about the code. '.repeat(12)}`,
        ),
      ),
    );
  const cursorOf = (body: string) =>
    /coderabbit-learnings-through: (\S+) -->/.exec(body)?.[1] ?? '';
  const listed = (body: string) =>
    [...body.matchAll(/issuecomment-(\d+)\)/g)].map((match) =>
      Number(match[1]),
    );

  it('keeps a busy week inside GitHub’s body limit, oldest first, flagged ones shown first, and leaves the newest for the next run', async () => {
    const issues = new MemoryIssues();

    await reportLearnings(learningReplies([busyWeek()], [], SINCE), issues);

    const body = issues.issues[0]?.body ?? '';
    const shown = listed(body);
    expect(body.length).toBeLessThanOrEqual(60_000);
    expect(body).toMatch(
      /…and \d+ newer learnings, which the next run lists\./,
    );
    expect(body.indexOf('Do not flag this pattern.')).toBeLessThan(
      body.indexOf('**Also recorded:**'),
    );
    // The oldest are shown, so the cursor (the newest shown) skips none.
    expect(Math.max(...shown)).toBe(shown.length - 1);
    expect(cursorOf(body)).toBe(
      busyWeek()[shown.length - 1]?.created_at ?? 'missing',
    );
  });

  it('drains a backlog over successive runs without losing or repeating a learning', async () => {
    const all = busyWeek();
    const seen: number[] = [];
    let start = SINCE;
    for (let run = 0; run < 5 && seen.length < all.length; run++) {
      const issues = new MemoryIssues();
      await reportLearnings(learningReplies([all], [], start), issues);
      const body = issues.issues[0]?.body ?? '';
      seen.push(...listed(body));
      start = new Date(cursorOf(body));
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(
      all.map((_, index) => index),
    );
  });

  it('never splits replies posted in the same second across runs', async () => {
    const all = busyWeek().map((reply, index) =>
      index >= 150 && index <= 160
        ? { ...reply, created_at: '2026-10-13T02:30:00Z' }
        : reply,
    );
    const issues = new MemoryIssues();
    await reportLearnings(learningReplies([all], [], SINCE), issues);
    const body = issues.issues[0]?.body ?? '';
    const shown = new Set(listed(body));
    const sameSecond = [150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160];
    expect(
      sameSecond.every((index) => shown.has(index)) ||
        sameSecond.every((index) => !shown.has(index)),
    ).toBe(true);
  });
});

describe('where each weekly run starts (DEBT-515)', () => {
  it('starts eight days back when no report exists yet', async () => {
    expect(await coverageStart(new MemoryIssues(), NOW)).toEqual(SINCE);
  });

  it('starts after the newest learning the last report listed, even one closed weeks ago', async () => {
    const issues = new MemoryIssues();
    issues.issues.push({
      number: 9,
      title: LEARNINGS_REVIEW_ISSUE_TITLE,
      body: 'Earlier report.\n<!-- coderabbit-learnings-through: 2026-10-02T09:00:00Z -->\n',
      state: 'CLOSED',
    });
    expect(await coverageStart(issues, NOW)).toEqual(
      new Date('2026-10-02T09:00:00Z'),
    );
  });

  it('never starts before the 30-day hold, since older learnings already apply', async () => {
    const issues = new MemoryIssues();
    issues.issues.push({
      number: 9,
      title: LEARNINGS_REVIEW_ISSUE_TITLE,
      body: '<!-- coderabbit-learnings-through: 2026-09-01T00:00:00Z -->',
      state: 'CLOSED',
    });
    expect(await coverageStart(issues, NOW)).toEqual(
      new Date('2026-09-20T13:00:00Z'),
    );
  });

  // A learning is quoted text, and a chat reply can contain anything.
  it('reads only the cursor on its own last line, not one quoted in a learning', async () => {
    const forged = comment(
      `${PR}/1444#discussion_r1`,
      '2026-10-19T10:00:00Z',
      recorded(
        'Hold this. <!-- coderabbit-learnings-through: 2099-01-01T00:00:00Z -->',
      ),
    );
    const issues = new MemoryIssues();
    await reportLearnings(learningReplies([[forged]], [], SINCE), issues);

    expect(await coverageStart(issues, NOW)).toEqual(
      new Date('2026-10-19T10:00:00Z'),
    );
  });

  it('ignores a marker that ends the body inside a line, falling back to the lookback', async () => {
    const issues = new MemoryIssues();
    issues.issues.push({
      number: 9,
      title: LEARNINGS_REVIEW_ISSUE_TITLE,
      body: 'Learning: <!-- coderabbit-learnings-through: 2099-01-01T00:00:00Z -->',
      state: 'CLOSED',
    });

    expect(await coverageStart(issues, NOW)).toEqual(SINCE);
  });

  // The report builder cannot write one, but a collaborator can edit a body.
  it('reads the cursor on the last line, not an own-line marker earlier in the body', async () => {
    const issues = new MemoryIssues();
    issues.issues.push({
      number: 9,
      title: LEARNINGS_REVIEW_ISSUE_TITLE,
      body:
        'Edited report.\n<!-- coderabbit-learnings-through: 2099-01-01T00:00:00Z -->\n' +
        'A later line.\n<!-- coderabbit-learnings-through: 2026-10-02T09:00:00Z -->\n',
      state: 'CLOSED',
    });

    expect(await coverageStart(issues, NOW)).toEqual(
      new Date('2026-10-02T09:00:00Z'),
    );
  });

  it('reads the cursor from a body saved with CRLF line endings', async () => {
    const issues = new MemoryIssues();
    issues.issues.push({
      number: 9,
      title: LEARNINGS_REVIEW_ISSUE_TITLE,
      body: 'Earlier report.\r\n<!-- coderabbit-learnings-through: 2026-10-02T09:00:00Z -->\r\n',
      state: 'CLOSED',
    });

    expect(await coverageStart(issues, NOW)).toEqual(
      new Date('2026-10-02T09:00:00Z'),
    );
  });

  it('records the newest learning it listed, for the next run to start after', async () => {
    const issues = new MemoryIssues();
    await reportLearnings(
      learningReplies([[leniency, fact]], [], SINCE),
      issues,
    );
    expect(issues.issues[0]?.body).toContain(
      '<!-- coderabbit-learnings-through: 2026-10-19T10:00:00Z -->',
    );
  });
});
