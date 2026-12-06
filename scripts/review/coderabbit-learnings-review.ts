import { z } from 'zod';
import { isMain } from '../lib/entry-point.mts';
import { createGhRunner, withGhFailureReason } from '../lib/github-cli.mts';
import { repositoryOwner } from '../lib/github-issues.mts';
import {
  type AlertIssueSync,
  type AlertIssues,
  createGithubAlertIssues,
  syncAlertIssue,
} from '../watchers/github-alert-issues';
import { LEARNING_RECORDED, recordedLearnings } from './coderabbit-learnings';

// DEBT-515: CodeRabbit turns replies that agents post as the owner into
// learnings, and applies each to every later review. Since DEBT-544,
// `.coderabbit.yaml` opts out of CodeRabbit's knowledge base, so it should
// record none, and this weekly job is the monitor that the opt-out holds. It
// keeps one GitHub issue, assigned to the owner so GitHub notifies them,
// listing every learning since the last report. If the opt-out is removed,
// the config's hold keeps a new learning pending for HOLD_DAYS, and one nobody
// rejects applies when the hold ends, with no notice. Learnings that tell
// CodeRabbit to stop raising something come first, because those are the
// ones that can let a defect through.
const HOLD_DAYS = 30;
// Where a first run starts: a week, plus a day for a delayed scheduled run.
const LOOKBACK_DAYS = 8;
// The report records the newest learning it listed, so the next run starts
// after it, whatever runs were dropped in between. It is the report's last
// line, on its own: a learning quoted above it, or ending a body that lost
// the line, may contain the same marker.
const CURSOR = /(?:^|\n)<!-- coderabbit-learnings-through: (\S+) -->\s*$/;
export const LEARNINGS_REVIEW_ISSUE_TITLE =
  'CodeRabbit learnings recorded this week';
const DAY_MS = 24 * 60 * 60 * 1000;
// GitHub rejects an issue body over 65,536 characters.
const BODY_LIMIT = 60_000;

// Wording that tells a reviewer not to raise something: "do not require…",
// "is acceptable", "the owner accepts…", "not a prerequisite". A heuristic for
// ordering the list, not a verdict; every learning is still listed.
const SUPPRESSES =
  /\b(?:do not|don't|must not|should not|need not|never)\b[^.]{0,80}?\b(?:recommend|require|flag|request|treat|raise|suggest|report|infer|add|expect|ask)|\b(?:acceptable|intentionally|by design)\b|\bexplicitly accepts?\b|\bowner (?:accepts|confirmed|decided|ruled|approved)\b|\bnot an? (?:bug|defect|prerequisite|regression|issue)\b/i;

export function suppressesFindings(learning: string): boolean {
  return SUPPRESSES.test(learning);
}

const commentPagesSchema = z.array(
  z.array(
    z.object({
      html_url: z.string(),
      created_at: z.iso.datetime(),
      body: z.string().nullable(),
      user: z.object({ login: z.string() }).nullable(),
    }),
  ),
);

export type LearningReply = {
  url: string;
  // When CodeRabbit posted the reply, as GitHub reports it.
  recorded: string;
  // The pull request or issue the reply is on.
  number: number;
  recordedAt: string;
  appliesOn: string;
  learnings: { text: string; suppresses: boolean }[];
};

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

// CodeRabbit's replies, among PR comments and review-thread replies, that
// recorded a learning after `since`, newest first.
export function learningReplies(
  issueComments: unknown,
  reviewComments: unknown,
  since: Date,
): LearningReply[] {
  const comments = [issueComments, reviewComments].flatMap((input) => {
    const parsed = commentPagesSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid GitHub comment response');
    return parsed.data.flat();
  });
  return comments
    .filter(
      (comment) =>
        comment.user?.login === 'coderabbitai[bot]' &&
        LEARNING_RECORDED.test(comment.body ?? '') &&
        Date.parse(comment.created_at) > since.getTime(),
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .map((comment) => {
      const recorded = Date.parse(comment.created_at);
      return {
        url: comment.html_url,
        recorded: comment.created_at,
        number: Number(/\/(?:pull|issues)\/(\d+)#/.exec(comment.html_url)?.[1]),
        recordedAt: day(recorded),
        appliesOn: day(recorded + HOLD_DAYS * DAY_MS),
        learnings: recordedLearnings(comment.body ?? '').map((text) => ({
          text,
          suppresses: suppressesFindings(text),
        })),
      };
    });
}

// The oldest replies are taken first until the body would pass GitHub's
// limit, and the cut never falls between replies posted in the same second.
// So every reply up to the cursor, the newest one taken, is listed, and the
// newer ones wait for the next run, which starts after the cursor. Within the
// body, those that tell CodeRabbit to stop raising something come first.
function describeLearnings(replies: LearningReply[]): string {
  const link = (reply: LearningReply) =>
    `[#${reply.number}](${reply.url}), recorded ${reply.recordedAt}`;
  const flagged = (reply: LearningReply) =>
    reply.learnings.some((learning) => learning.suppresses);
  const entry = (reply: LearningReply) =>
    flagged(reply)
      ? `- ${link(reply)}; if still pending and the opt-out is removed, applies by itself ${reply.appliesOn}\n` +
        reply.learnings
          .map((learning) => `  > ${learning.text.slice(0, 600)}\n`)
          .join('')
      : `- ${link(reply)}: ${reply.learnings
          .map((learning) => learning.text)
          .join(' ')
          .slice(0, 240)}\n`;
  const intro =
    `CodeRabbit recorded these learnings from pull-request chat since the last report. Agents comment as the owner, so a learning may come from an agent's argument rather than the owner's ruling. \`.coderabbit.yaml\` opts this repository out of CodeRabbit's knowledge base (DEBT-544). A learning recorded on a pull-request head that predates the opt-out is expected; one recorded on a head that carries it means the opt-out is not holding. While the opt-out holds, CodeRabbit uses no learning. If it is removed, a pending one applies by itself after ${HOLD_DAYS} days unless the owner rejects it.\n\n` +
    'At https://app.coderabbit.ai/learnings, reject every listed learning under **Pending approvals**, or delete it if it has applied. A rule worth keeping goes into the repository through a pull request.\n\n';
  const firstHeading =
    '**Review first.** These tell CodeRabbit to stop raising something:\n\n';
  const restHeading = '**Also recorded:**\n\n';
  const outro =
    'This issue is rewritten weekly and closes itself in a week with no new learning. Procedure: docs/guides/release/review-and-merge.md, "Reading Findings".\n';
  // Room for the fixed text, the count line and the cursor.
  const budget =
    BODY_LIMIT -
    intro.length -
    firstHeading.length -
    restHeading.length -
    outro.length -
    300;
  const oldestFirst = [...replies].sort(
    (a, b) => Date.parse(a.recorded) - Date.parse(b.recorded),
  );
  let taken = 0;
  let used = 0;
  while (taken < oldestFirst.length) {
    const second = oldestFirst[taken]?.recorded;
    let end = taken;
    let size = 0;
    for (const reply of oldestFirst.slice(taken)) {
      if (Date.parse(reply.recorded) !== Date.parse(second ?? '')) break;
      size += entry(reply).length;
      end++;
    }
    // The first second is always taken, so every run makes progress.
    if (taken > 0 && used + size > budget) break;
    used += size;
    taken = end;
  }
  const shown = oldestFirst.slice(0, taken).reverse();
  const shownFirst = shown.filter(flagged).map(entry);
  const shownRest = shown.filter((reply) => !flagged(reply)).map(entry);
  const deferred = oldestFirst.length - taken;
  return (
    intro +
    (shownFirst.length > 0 ? `${firstHeading}${shownFirst.join('')}\n` : '') +
    (shownRest.length > 0 ? `${restHeading}${shownRest.join('')}\n` : '') +
    (deferred > 0
      ? `- …and ${deferred} newer learnings, which the next run lists. The Learnings list shows them now.\n\n`
      : '') +
    outro +
    `<!-- coderabbit-learnings-through: ${shown[0]?.recorded ?? ''} -->\n`
  );
}

export function reportLearnings(
  replies: LearningReply[],
  issues: AlertIssues,
): Promise<AlertIssueSync> {
  return syncAlertIssue(
    issues,
    LEARNINGS_REVIEW_ISSUE_TITLE,
    replies.length > 0 ? describeLearnings(replies) : null,
    {
      resolved: 'CodeRabbit recorded no new learning this week.',
      changed: "This week's CodeRabbit learnings are in the description.",
    },
  );
}

// Runs gh with the given arguments and returns its output. The command line
// supplies the real one below, so tests answer for GitHub without mocking a
// Node module.
type Gh = (args: string[]) => string;

// After the newest learning the last report listed, open or closed, or eight
// days back before any report; never before the hold, since older learnings
// already apply.
export async function coverageStart(
  issues: AlertIssues,
  now: Date,
): Promise<Date> {
  const marked = (await issues.find(LEARNINGS_REVIEW_ISSUE_TITLE))
    .filter((issue) => issue.title === LEARNINGS_REVIEW_ISSUE_TITLE)
    .map((issue) => Date.parse(CURSOR.exec(issue.body)?.[1] ?? ''))
    .filter((time) => Number.isFinite(time));
  const start =
    marked.length > 0
      ? Math.max(...marked)
      : now.getTime() - LOOKBACK_DAYS * DAY_MS;
  return new Date(Math.max(start, now.getTime() - HOLD_DAYS * DAY_MS));
}

// GitHub's `since` filters on the last update, which is never before creation,
// so it keeps every comment created after `start`.
export function readLearningReplies(start: Date, run: Gh): LearningReply[] {
  const since = start.toISOString();
  const read = (endpoint: string): unknown =>
    JSON.parse(
      run([
        'api',
        '--paginate',
        '--slurp',
        `repos/{owner}/{repo}/${endpoint}?since=${since}&per_page=100`,
      ]),
    );
  return learningReplies(
    read('issues/comments'),
    read('pulls/comments'),
    start,
  );
}

// `--dry-run` reports what the job would raise without touching GitHub issues.
export async function runFromCommandLine(
  argv: readonly string[],
  output: Pick<Console, 'log' | 'error'>,
  now: Date,
  run: Gh,
  // The repository owner, whom the issue is assigned to; none for a local run.
  owner: string | null,
): Promise<number> {
  try {
    const issues = createGithubAlertIssues(owner, run);
    const start = await coverageStart(issues, now);
    const replies = readLearningReplies(start, run);
    const flagged = replies.filter((reply) =>
      reply.learnings.some((learning) => learning.suppresses),
    ).length;
    const summary = `CodeRabbit learnings recorded since ${start.toISOString()}: ${replies.length}, ${flagged} telling it to stop raising something`;
    if (argv.includes('--dry-run')) {
      output.log(`${summary} (dry run; no issue touched)`);
      return 0;
    }
    const result = await reportLearnings(replies, issues);
    output.log(`${summary} (${result})`);
    return 0;
  } catch (error) {
    output.error(
      withGhFailureReason(
        'CodeRabbit learnings review failed; inspect GitHub comment and issue access.',
        error,
      ),
    );
    return 1;
  }
}

/* v8 ignore start */
const gh = createGhRunner({ timeout: 60000, maxBuffer: 64 * 1024 * 1024 });

// No top-level await: tsx runs this repository's scripts as CommonJS.
if (isMain(import.meta.url)) {
  void runFromCommandLine(
    process.argv,
    console,
    new Date(),
    gh,
    repositoryOwner(),
  ).then((code) => {
    process.exitCode = code;
  });
}
/* v8 ignore stop */
