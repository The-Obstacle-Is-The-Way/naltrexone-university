import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// BUG-380: each scheduled Stripe workflow reports a failed test job as an
// issue assigned to the owner, and closes it when a later scheduled run
// passes (scripts/watchers/scheduled-run-report.ts).
type Job = {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  steps?: Array<{ name?: string; run?: string; env?: Record<string, string> }>;
};

type Workflow = {
  permissions?: Record<string, string>;
  jobs?: Record<string, Job>;
};

const WORKFLOWS = [
  {
    file: 'stripe-hosted-checkout-smoke.yml',
    testJob: 'hosted-checkout',
  },
  {
    file: 'stripe-trial-clock-smoke.yml',
    testJob: 'smoke',
  },
] as const;

function readWorkflow(file: string): Workflow {
  return parse(readFileSync(`.github/workflows/${file}`, 'utf8')) as Workflow;
}

describe.each(WORKFLOWS)('$file scheduled run report', ({ file, testJob }) => {
  it('reports every scheduled run that was not canceled, after the test job', () => {
    const report = readWorkflow(file).jobs?.report;

    expect(report?.needs).toBe(testJob);
    expect(report?.if).toBe(
      `\${{ !cancelled() && github.event_name == 'schedule' }}`,
    );
  });

  it('holds only the permissions the report needs, and leaves every other job read-only', () => {
    const workflow = readWorkflow(file);
    const jobsWithPermissions = Object.entries(workflow.jobs ?? {})
      .filter(([, job]) => job.permissions !== undefined)
      .map(([name]) => name);

    expect(workflow.jobs?.report?.permissions).toEqual({
      contents: 'read',
      issues: 'write',
      actions: 'read',
    });
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(jobsWithPermissions).toEqual(['report']);
  });

  it("runs the report with the test job's result and the workflow's file", () => {
    const step = readWorkflow(file).jobs?.report?.steps?.find(
      (candidate) => candidate.name === 'Report the scheduled run',
    );

    expect(step?.run).toBe(
      'pnpm exec tsx scripts/watchers/scheduled-run-report.ts',
    );
    expect(step?.env).toEqual({
      GH_TOKEN: `\${{ github.token }}`,
      GH_REPO: `\${{ github.repository }}`,
      WORKFLOW_FILE: file,
      TEST_RESULT: `\${{ needs.${testJob}.result }}`,
    });
  });
});
