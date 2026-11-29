import { isMain } from '../lib/entry-point.mts';
import { createGhRunner, withGhFailureReason } from '../lib/github-cli.mts';
import { repositoryOwner } from '../lib/github-issues.mts';
import {
  type AlertIssueSync,
  type AlertIssues,
  createGithubAlertIssues,
  syncAlertIssue,
} from './github-alert-issues';

// BUG-380: a scheduled Stripe workflow's failure ran three days unseen, since
// no workflow reported its own failed run. Each scheduled Stripe workflow's
// report job raises a failed test job as one issue, assigned to the owner so
// that GitHub emails them, and closes it when a later scheduled run passes.

export type ScheduledRun = {
  id: number;
  status: string;
  conclusion: string | null;
};

export type ScheduledRuns = {
  list(workflowFile: string): Promise<ScheduledRun[]>;
};

export type ScheduledRunReport = AlertIssueSync | 'superseded';

export function scheduledRunIssueTitle(workflowName: string): string {
  return `Scheduled run failing: ${workflowName}`;
}

const MESSAGES = {
  resolved: 'A later scheduled run passed.',
  changed: 'Another scheduled run failed; the description links it.',
};

// GitHub numbers runs in the order they start, and a re-run keeps its run's
// number. So a run is superseded by any newer scheduled run that was not
// canceled, finished or not, since that run reports for itself: a re-run of an
// older run cannot close a newer failure's issue, even while the newer run is
// itself re-run, and a newer run canceled before this check cannot silence an
// older failure. A newer run canceled after this check, by a person or by a
// later run taking its pending place in the concurrency group, leaves this run
// unreported until the next scheduled run, an accepted limit.
function isSuperseded(runs: readonly ScheduledRun[], runId: number): boolean {
  return runs.some(
    (other) => other.id > runId && other.conclusion !== 'cancelled',
  );
}

export async function reportScheduledRun(
  input: {
    workflowName: string;
    workflowFile: string;
    runId: number;
    runUrl: string;
    // The test job's result: success, failure, cancelled or skipped. The
    // report job does not run when the workflow is canceled, so a canceled
    // test job is one that reached its time limit, and counts as a failure.
    testResult: string;
  },
  deps: { issues: AlertIssues; runs: ScheduledRuns },
): Promise<ScheduledRunReport> {
  const failed =
    input.testResult === 'failure' || input.testResult === 'cancelled';
  if (!failed && input.testResult !== 'success') return 'none';
  if (isSuperseded(await deps.runs.list(input.workflowFile), input.runId)) {
    return 'superseded';
  }
  const title = scheduledRunIssueTitle(input.workflowName);
  // Each failing run links itself, so every red day emails the owner again
  // until a scheduled run passes: a deliberate nag (BUG-380).
  const body = failed
    ? `The scheduled \`${input.workflowName}\` run failed or ran out of time: ${input.runUrl}\n\nThis issue closes when a later scheduled run passes.`
    : null;
  return syncAlertIssue(deps.issues, title, body, MESSAGES);
}

// The newest scheduled runs, enough to hold any run a re-run could follow.
const RUN_LIST_LIMIT = 30;

const gh = createGhRunner({ timeout: 30000, maxBuffer: 4 * 1024 * 1024 });

function parseRuns(json: string): ScheduledRun[] {
  const entries: unknown = JSON.parse(json);
  if (!Array.isArray(entries)) throw new Error('Invalid GitHub run response');
  return entries.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('databaseId' in entry) ||
      typeof entry.databaseId !== 'number' ||
      !('status' in entry) ||
      typeof entry.status !== 'string' ||
      !('conclusion' in entry) ||
      (entry.conclusion !== null && typeof entry.conclusion !== 'string')
    )
      throw new Error('Invalid GitHub run response');
    return {
      id: entry.databaseId,
      status: entry.status,
      // gh prints an empty conclusion for a run still going.
      conclusion: entry.conclusion === '' ? null : entry.conclusion,
    };
  });
}

export function createGithubScheduledRuns(run: typeof gh = gh): ScheduledRuns {
  return {
    async list(workflowFile) {
      return parseRuns(
        run([
          'run',
          'list',
          '--workflow',
          workflowFile,
          '--event',
          'schedule',
          '--json',
          'databaseId,status,conclusion',
          '--limit',
          String(RUN_LIST_LIMIT),
        ]),
      );
    },
  };
}

// The workflow's report step sets WORKFLOW_FILE and TEST_RESULT; GitHub
// sets the rest in every job.
export function scheduledRunInputFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): Parameters<typeof reportScheduledRun>[0] {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  const runId = Number(required('GITHUB_RUN_ID'));
  if (!Number.isSafeInteger(runId)) {
    throw new Error('GITHUB_RUN_ID must be a run id');
  }
  return {
    workflowName: required('GITHUB_WORKFLOW'),
    workflowFile: required('WORKFLOW_FILE'),
    runId,
    runUrl: `${required('GITHUB_SERVER_URL')}/${required('GITHUB_REPOSITORY')}/actions/runs/${runId}`,
    testResult: required('TEST_RESULT'),
  };
}

export async function runScheduledRunReport(
  report: () => Promise<ScheduledRunReport>,
  output: Pick<Console, 'log' | 'error'> = console,
): Promise<number> {
  try {
    output.log(`Scheduled run report: ${await report()}`);
    return 0;
  } catch (error) {
    output.error(
      withGhFailureReason(
        'Scheduled run report failed; inspect GitHub issue and run access.',
        error,
      ),
    );
    return 1;
  }
}

/* v8 ignore start */
// No top-level await: tsx runs this repository's scripts as CommonJS.
if (isMain(import.meta.url)) {
  void runScheduledRunReport(async () =>
    reportScheduledRun(scheduledRunInputFromEnv(process.env), {
      issues: createGithubAlertIssues(repositoryOwner()),
      runs: createGithubScheduledRuns(),
    }),
  ).then((code) => {
    process.exitCode = code;
  });
}
/* v8 ignore stop */
