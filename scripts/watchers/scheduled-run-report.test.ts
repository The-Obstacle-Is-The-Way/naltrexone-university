import { describe, expect, it } from 'vitest';
import { MemoryIssues } from './github-alert-issues-test-helpers';
import {
  createGithubScheduledRuns,
  reportScheduledRun,
  runScheduledRunReport,
  type ScheduledRun,
  scheduledRunInputFromEnv,
  scheduledRunIssueTitle,
} from './scheduled-run-report';

const WORKFLOW = {
  workflowName: 'Stripe hosted Checkout compatibility',
  workflowFile: 'stripe-hosted-checkout-smoke.yml',
};
const TITLE = scheduledRunIssueTitle(WORKFLOW.workflowName);

function run(
  id: number,
  status: string,
  conclusion: string | null,
): ScheduledRun {
  return { id, status, conclusion };
}

function report(
  issues: MemoryIssues,
  runs: ScheduledRun[],
  input: { runId: number; testResult: string },
) {
  return reportScheduledRun(
    {
      ...WORKFLOW,
      runId: input.runId,
      runUrl: `https://github.com/example/repo/actions/runs/${input.runId}`,
      testResult: input.testResult,
    },
    { issues, runs: { list: async () => runs } },
  );
}

function openIssue(issues: MemoryIssues) {
  issues.issues.push({ number: 1, title: TITLE, body: 'old', state: 'OPEN' });
}

// BUG-380: a scheduled Stripe workflow's failure ran three days unseen. Its
// report job raises it as one issue, assigned to the owner, and closes it
// when a later scheduled run passes.
describe('reportScheduledRun', () => {
  it('names one issue per workflow', () => {
    expect(TITLE).toBe(
      'Scheduled run failing: Stripe hosted Checkout compatibility',
    );
  });

  it("opens the workflow's issue with the run's link when its test job failed", async () => {
    const issues = new MemoryIssues();

    await expect(
      report(issues, [run(20, 'in_progress', null)], {
        runId: 20,
        testResult: 'failure',
      }),
    ).resolves.toBe('created');

    expect(issues.issues).toHaveLength(1);
    expect(issues.issues[0]?.title).toBe(TITLE);
    expect(issues.issues[0]?.body).toContain(
      'https://github.com/example/repo/actions/runs/20',
    );
  });

  it('closes the open issue when the next scheduled run passes', async () => {
    const issues = new MemoryIssues();
    openIssue(issues);

    await expect(
      report(
        issues,
        [run(21, 'in_progress', null), run(20, 'completed', 'failure')],
        { runId: 21, testResult: 'success' },
      ),
    ).resolves.toBe('closed');

    expect(issues.issues[0]?.state).toBe('CLOSED');
  });

  it('leaves the issue open when a re-run of an older run passes after a newer one failed', async () => {
    const issues = new MemoryIssues();
    openIssue(issues);

    await expect(
      report(
        issues,
        [run(21, 'completed', 'failure'), run(20, 'in_progress', null)],
        { runId: 20, testResult: 'success' },
      ),
    ).resolves.toBe('superseded');

    expect(issues.issues[0]?.state).toBe('OPEN');
    expect(issues.writes).toBe(0);
  });

  it('still reports a failing re-run whose only newer run was canceled', async () => {
    const issues = new MemoryIssues();

    await expect(
      report(
        issues,
        [run(21, 'completed', 'cancelled'), run(20, 'in_progress', null)],
        { runId: 20, testResult: 'failure' },
      ),
    ).resolves.toBe('created');
  });

  it('still acts on a re-run of the newest run', async () => {
    const issues = new MemoryIssues();
    openIssue(issues);

    await expect(
      report(
        issues,
        [run(21, 'in_progress', null), run(20, 'completed', 'failure')],
        { runId: 21, testResult: 'success' },
      ),
    ).resolves.toBe('closed');
  });

  it("leaves the issue open while a newer failure's re-run waits, since that run reports for itself", async () => {
    const issues = new MemoryIssues();
    openIssue(issues);

    await expect(
      report(issues, [run(21, 'pending', null), run(20, 'in_progress', null)], {
        runId: 20,
        testResult: 'success',
      }),
    ).resolves.toBe('superseded');
    expect(issues.issues[0]?.state).toBe('OPEN');
  });

  // The report job does not run when the workflow is canceled, so a
  // canceled test job here is one that reached its time limit.
  it('reports a test job that ran out of time as a failure', async () => {
    const issues = new MemoryIssues();

    await expect(
      report(issues, [run(20, 'in_progress', null)], {
        runId: 20,
        testResult: 'cancelled',
      }),
    ).resolves.toBe('created');
  });

  it('learns nothing from a test job that was skipped', async () => {
    const issues = new MemoryIssues();
    openIssue(issues);

    await expect(
      report(issues, [run(20, 'in_progress', null)], {
        runId: 20,
        testResult: 'skipped',
      }),
    ).resolves.toBe('none');

    expect(issues.writes).toBe(0);
  });
});

describe('createGithubScheduledRuns', () => {
  it("lists the workflow's scheduled runs, newest first, and reads a running one's empty conclusion as none", async () => {
    const calls: string[][] = [];
    const runs = createGithubScheduledRuns((args) => {
      calls.push(args);
      return JSON.stringify([
        { databaseId: 21, status: 'in_progress', conclusion: '' },
        { databaseId: 20, status: 'completed', conclusion: 'failure' },
      ]);
    });

    await expect(
      runs.list('stripe-hosted-checkout-smoke.yml'),
    ).resolves.toEqual([
      run(21, 'in_progress', null),
      run(20, 'completed', 'failure'),
    ]);
    expect(calls).toEqual([
      [
        'run',
        'list',
        '--workflow',
        'stripe-hosted-checkout-smoke.yml',
        '--event',
        'schedule',
        '--json',
        'databaseId,status,conclusion',
        '--limit',
        '30',
      ],
    ]);
  });

  it.each([
    ['not a list', '{}'],
    ['a run without an id', '[{"status":"completed","conclusion":"success"}]'],
  ])('refuses a response that is %s', async (_label, response) => {
    const runs = createGithubScheduledRuns(() => response);

    await expect(runs.list('stripe-hosted-checkout-smoke.yml')).rejects.toThrow(
      'Invalid GitHub run response',
    );
  });
});

describe('runScheduledRunReport', () => {
  it('prints the outcome and succeeds', async () => {
    const logs: string[] = [];

    await expect(
      runScheduledRunReport(async () => 'created', {
        log: (line: string) => logs.push(line),
        error: () => undefined,
      }),
    ).resolves.toBe(0);

    expect(logs).toEqual(['Scheduled run report: created']);
  });

  it('fails when the report cannot run, so the job shows it', async () => {
    const errors: string[] = [];

    await expect(
      runScheduledRunReport(
        async () => {
          throw new Error('gh failed');
        },
        { log: () => undefined, error: (line: string) => errors.push(line) },
      ),
    ).resolves.toBe(1);

    expect(errors[0]).toContain('Scheduled run report failed');
  });
});

describe('scheduledRunInputFromEnv', () => {
  const env = {
    GITHUB_RUN_ID: '46210910684',
    GITHUB_WORKFLOW: 'Stripe provider contracts',
    WORKFLOW_FILE: 'stripe-trial-clock-smoke.yml',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'example/repo',
    TEST_RESULT: 'failure',
  };

  it("reads the run, the workflow and the test job's result from the job's environment", () => {
    expect(scheduledRunInputFromEnv(env)).toEqual({
      workflowName: 'Stripe provider contracts',
      workflowFile: 'stripe-trial-clock-smoke.yml',
      runId: 46210910684,
      runUrl: 'https://github.com/example/repo/actions/runs/46210910684',
      testResult: 'failure',
    });
  });

  it.each([
    [
      'a missing result',
      { ...env, TEST_RESULT: undefined },
      'TEST_RESULT is required',
    ],
    [
      'a run id that is not a number',
      { ...env, GITHUB_RUN_ID: 'abc' },
      'GITHUB_RUN_ID must be a run id',
    ],
  ])('refuses %s', (_label, input, message) => {
    expect(() => scheduledRunInputFromEnv(input)).toThrow(message);
  });
});
