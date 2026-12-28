import { existsSync } from 'node:fs';
import path from 'node:path';
import { isMain } from '../lib/entry-point.mts';
import { withGhFailureReason } from '../lib/github-cli.mts';
import { repositoryOwner } from '../lib/github-issues.mts';
import {
  type AlertIssueSync,
  type AlertIssues,
  createGithubAlertIssues,
  syncAlertIssue,
} from '../watchers/github-alert-issues';
import {
  addDays,
  auditRecordLifecycle,
  queueReviewDue,
  RECORDS,
  readDocumentationFiles,
} from './documentation-archive';

// Keep the existing issue title so rollout updates the same notification.
export const DUE_CHECKS_ISSUE_TITLE =
  'Overdue production checks on Verifying records';

// Include next Monday in case that week's scheduled run starts on Tuesday.
const OWNER_LOOKAHEAD_DAYS = 7;

export type DueCheck = { file: string; due: string };

// The repository's own text, so its message is safe to print.
export class QueueReviewError extends Error {}
export type DueChecksReport = {
  overdue: DueCheck[];
  farFuture: DueCheck[];
  ownerLeads: string[];
};

function describeReport({
  overdue,
  farFuture,
  ownerLeads,
}: DueChecksReport): string {
  const list = (checks: DueCheck[]) =>
    checks.map(({ file, due }) => `- \`${file}\` (due ${due})\n`).join('');
  return (
    (ownerLeads.length > 0
      ? `**Owner checklist — overdue, due today or in the next seven days** (\`docs/business/README.md\`)\n\n${ownerLeads.map((lead) => `- **${lead}**\n`).join('')}\n`
      : '') +
    (overdue.length > 0 ? `**Due or overdue:**\n\n${list(overdue)}\n` : '') +
    (farFuture.length > 0
      ? `**Dates too far ahead** (more than 90 days for records or seven days for the queue review)\n\n${list(farFuture)}\n`
      : '') +
    'Record owner actions on the checklist. For each record, do the named action and record its outcome. Close only after all required checks pass. For the records index, review every Waiting trigger and owner decision, record the outcome in the review PR description, update Now, then move Queue review due forward by at most seven days. Do not move dates merely to dismiss this issue. ' +
    'This issue closes itself once none remain. See "How Records Work" in docs/records/README.md.\n'
  );
}

export function reportDueChecks(
  report: DueChecksReport,
  issues: AlertIssues,
): Promise<AlertIssueSync> {
  const nothingDue =
    report.overdue.length === 0 &&
    report.farFuture.length === 0 &&
    report.ownerLeads.length === 0;
  return syncAlertIssue(
    issues,
    DUE_CHECKS_ISSUE_TITLE,
    nothingDue ? null : describeReport(report),
    {
      resolved:
        'No scheduled record, queue review or owner check needs attention.',
      changed:
        'The documentation checks needing attention changed; see the description.',
    },
  );
}

export function repositoryDueChecks(
  root = process.cwd(),
  today = new Date().toISOString().slice(0, 10),
): DueChecksReport {
  const files = readDocumentationFiles(root);
  // The job runs weekly, so it raises a record on its due day too.
  const result = auditRecordLifecycle(
    files,
    (file) => existsSync(path.resolve(root, file)),
    addDays(today, 1),
  );
  const through = addDays(today, OWNER_LOOKAHEAD_DAYS);
  const report = {
    overdue: result.scheduledOverdue,
    farFuture: result.scheduledFarFuture,
    ownerLeads: result.ownerChecks
      .filter(({ due }) => due <= through)
      .map(({ lead }) => lead),
  };
  const due = queueReviewDue(files.get(RECORDS.index) ?? '');
  if (!due) {
    throw new QueueReviewError(
      'Queue review due must name one valid calendar date in docs/records/README.md',
    );
  }
  if (result.invalidScheduledChecks.length > 0) {
    throw new QueueReviewError(
      `Invalid scheduled check in ${result.invalidScheduledChecks.join(', ')}`,
    );
  }
  if (result.invalidOwnerChecks.length > 0) {
    throw new QueueReviewError(
      `Missing checklist or invalid owner deadline in ${result.invalidOwnerChecks.join(', ')}`,
    );
  }
  // The queue review moves at most seven days at a time.
  if (due <= today) report.overdue.push({ file: RECORDS.index, due });
  else if (due > addDays(today, 7))
    report.farFuture.push({ file: RECORDS.index, due });
  return report;
}

export async function runDocumentationDueChecks(
  check: () => Promise<string>,
  output: Pick<Console, 'log' | 'error'> = console,
): Promise<number> {
  try {
    output.log(`Documentation checks: ${await check()}`);
    return 0;
  } catch (error) {
    // Other failures can carry a GitHub credential, so only the repository's
    // own message, or gh's own error line, is printed.
    output.error(
      error instanceof QueueReviewError
        ? `Overdue production check failed: ${error.message}.`
        : withGhFailureReason(
            'Overdue production check failed; inspect the records and GitHub issue access.',
            error,
          ),
    );
    return 1;
  }
}

// `--dry-run` reports what the job would raise without touching GitHub.
export function runFromCommandLine(
  argv: readonly string[],
  root = process.cwd(),
  output: Pick<Console, 'log' | 'error'> = console,
): Promise<number> {
  const check = argv.includes('--dry-run')
    ? async () => {
        const { overdue, farFuture, ownerLeads } = repositoryDueChecks(root);
        return `${overdue.length} due or overdue, ${farFuture.length} far off, ${ownerLeads.length} on the owner checklist (dry run; no issue touched)`;
      }
    : () =>
        reportDueChecks(
          repositoryDueChecks(root),
          createGithubAlertIssues(repositoryOwner()),
        );
  return runDocumentationDueChecks(check, output);
}

// No top-level await: tsx runs this repository's scripts as CommonJS.
if (isMain(import.meta.url)) {
  void runFromCommandLine(process.argv).then((code) => {
    process.exitCode = code;
  });
}
