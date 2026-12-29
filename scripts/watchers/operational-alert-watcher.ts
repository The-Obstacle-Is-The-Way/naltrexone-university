import { OPERATIONAL_ALERT_DRILL_TITLE } from '../../src/adapters/shared/operational-alert-drill-title';
import { isMain } from '../lib/entry-point.mts';
import { withGhFailureReason } from '../lib/github-cli.mts';
import { repositoryOwner } from '../lib/github-issues.mts';
import {
  type AlertIssueSync,
  type AlertIssues,
  createGithubAlertIssues,
  syncAlertIssue,
} from './github-alert-issues';

// DEBT-505: operational alerts reach the owner as Sentry email, and a monthly
// drill proves that path, but neither notices its own absence. This daily job
// reads Sentry with a read-only token and keeps one GitHub issue open, outside
// Sentry's email, while a check fails. It also checks the uptime monitor that
// loads the live site (DEBT-548). The checks and what to do about each:
// docs/architecture/observability.md, "Operational alerts", Watcher.
export const WATCHER_ISSUE_TITLE =
  'Operational alerts may not be reaching the owner';

export const WATCHED = {
  organization: 'novamindnyc',
  serverProjectId: '4512218274398208',
  errorDetectorId: '10572676',
  workflowId: '6133179',
  monitorSlug: 'send-renewal-notices',
  siteUrl: 'https://addictionboards.com/',
  uptimeMonitorId: '11373314',
  uptimeWorkflowId: '6562287',
  // The Developer plan's errors per billing period (checked 2026-10-08).
  monthlyErrorQuota: 5_000,
} as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Allow one hour for delays beyond a daily interval. By the scheduled
// 11:37 UTC read, yesterday's 09:00 check-in is already older than that.
const CHECK_IN_STALE_MS = DAY_MS + HOUR_MS;
// A drill makes the workflow send at least once per 30-day cycle; two more
// days allow a late cron and a next-day retry. The workflow's last send is
// read, not the drill's event, which the plan keeps for only 30 days.
export const DRILL_WINDOW_DAYS = 32;
const QUOTA_WARNING_RATIO = 0.8;
const DROP_WINDOW_DAYS = 2;
// The watcher runs daily, so a week of fire history leaves room for missed
// runs; an alert copied once is not copied again.
const COPY_WINDOW_DAYS = 7;
// One page, newest first. A full page may have left older alerts out, which
// the watcher reports rather than paging through them: such a week has
// already sent the owner a page of copies.
const HISTORY_PAGE_SIZE = 100;
const REQUEST_TIMEOUT_MS = 20_000;
const RETRY_DELAY_MS = 5_000;

export type SentryResponse = { status: number; body: unknown };
export type SentryApi = (
  path: string,
  query?: Record<string, string>,
) => Promise<SentryResponse>;

class UnreadableResponse extends Error {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new UnreadableResponse();
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new UnreadableResponse();
  return value;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new UnreadableResponse();
  return value;
}

async function monitorProblems(api: SentryApi, now: Date): Promise<string[]> {
  const response = await api(`monitors/${WATCHED.monitorSlug}/`, {
    environment: 'production',
  });
  if (response.status === 404)
    return [
      'The renewal job has no cron monitor in Sentry. Its first run after a release creates one; if a day has passed since, the job is not running.',
    ];
  if (response.status !== 200) throw new FailedRead(response.status);
  const monitor = record(response.body);
  const production = list(monitor.environments)
    .map(record)
    .find((environment) => environment.name === 'production');
  if (
    monitor.status !== 'active' ||
    monitor.isMuted === true ||
    production?.isMuted === true
  )
    return [
      "The renewal job's Sentry cron monitor is disabled or muted, so a missed run would go unrecorded.",
    ];
  if (!production)
    return ['The renewal job has never checked in from production.'];
  // A paused or broken site stops the job too, and this may be the first sign.
  const loadSiteFirst = ` First load ${WATCHED.siteUrl}: the whole site may be down.`;
  const problems: string[] = [];
  const lastCheckIn = production.lastCheckIn;
  if (typeof lastCheckIn !== 'string' || Number.isNaN(Date.parse(lastCheckIn)))
    throw new UnreadableResponse();
  const late = now.getTime() - Date.parse(lastCheckIn) > CHECK_IN_STALE_MS;
  if (late)
    problems.push(
      `The renewal job last checked in at ${lastCheckIn}, more than a day ago: its daily cron may have stopped.${loadSiteFirst}`,
    );
  if (production.status !== 'ok')
    problems.push(
      `The renewal job's last run's status is \`${String(production.status)}\` in Sentry.${late ? '' : loadSiteFirst}`,
    );
  return problems;
}

// What decides who the workflow emails and when; ids and order do not.
function projectWorkflow(workflow: Record<string, unknown>) {
  // Only the fields read here are compared, so a field Sentry adds later does
  // not read as a change.
  const conditions = (group: unknown) =>
    list(record(group).conditions)
      .map(record)
      .map(({ type, comparison, conditionResult }) => ({
        type,
        comparison:
          comparison && typeof comparison === 'object'
            ? {
                key: record(comparison).key,
                match: record(comparison).match,
                value: record(comparison).value,
              }
            : comparison,
        conditionResult,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    environment: workflow.environment,
    detectorIds: list(workflow.detectorIds).map(String).sort(),
    config: { frequency: record(workflow.config).frequency },
    triggers: {
      logicType: record(workflow.triggers).logicType,
      conditions: conditions(workflow.triggers),
    },
    actionFilters: list(workflow.actionFilters)
      .map(record)
      .map((filter) => ({
        logicType: filter.logicType,
        conditions: conditions(filter),
        actions: list(filter.actions)
          .map(record)
          .map(({ type, data, config, status }) => ({
            type,
            fallthroughType: record(data).fallthroughType,
            targetType: record(config).targetType,
            targetIdentifier: record(config).targetIdentifier,
            status,
          })),
      })),
  };
}

const condition = (type: string, comparison: unknown = true) => ({
  type,
  comparison,
  conditionResult: true,
});

// The DEBT-505 workflow as set up on 2026-10-08: a new, regressed or
// reappeared issue with an `alert.kind` tag in production emails the owner.
// After an intended change in Sentry, update this to match.
const EXPECTED_WORKFLOW = {
  environment: 'production',
  detectorIds: [WATCHED.errorDetectorId],
  config: { frequency: 0 },
  triggers: {
    logicType: 'any-short',
    conditions: [
      condition('first_seen_event'),
      condition('reappeared_event'),
      condition('regression_event'),
    ],
  },
  actionFilters: [
    {
      logicType: 'all',
      conditions: [
        condition('tagged_event', { key: 'alert.kind', match: 'is' }),
      ],
      actions: [
        {
          type: 'email',
          fallthroughType: 'ActiveMembers',
          targetType: 'issue_owners',
          targetIdentifier: null,
          status: 'active',
        },
      ],
    },
  ],
};

// Every issue of the uptime monitor is an outage, so no tag filters them.
const EXPECTED_UPTIME_WORKFLOW: ReturnType<typeof projectWorkflow> = {
  ...EXPECTED_WORKFLOW,
  detectorIds: [WATCHED.uptimeMonitorId],
  actionFilters: EXPECTED_WORKFLOW.actionFilters.map((filter) => ({
    ...filter,
    conditions: [],
  })),
};

// The DEBT-548 monitor as set up on 2026-12-23. After an intended change in
// Sentry, update this to match.
const EXPECTED_UPTIME_MONITOR = {
  url: WATCHED.siteUrl,
  method: 'GET',
  body: null,
  headers: [],
  intervalSeconds: 300,
  timeoutMs: 10_000,
  traceSampling: false,
  assertion: null,
  mode: 1,
  environment: 'production',
  downtimeThreshold: 3,
  recoveryThreshold: 1,
  workflowIds: [WATCHED.uptimeWorkflowId],
};

function changedParts<T extends object>(actual: T, expected: T): string[] {
  return (Object.keys(expected) as Array<keyof T & string>)
    .filter(
      (key) => JSON.stringify(actual[key]) !== JSON.stringify(expected[key]),
    )
    .map((key) => `\`${key}\``);
}

const describeChange = (
  what: string,
  kind: 'monitor' | 'workflow',
  changed: string[],
) =>
  `${what} changed (${changed.join(', ')}). If the change was intended, update the expected ${kind} in scripts/watchers/operational-alert-watcher.ts.`;

// DEBT-548: this monitor is the one check that loads the live site.
async function uptimeMonitorProblems(api: SentryApi): Promise<string[]> {
  const response = await api(`detectors/${WATCHED.uptimeMonitorId}/`);
  const unwatched = (what: string) => [
    `The live site's Sentry uptime monitor ${what}, so nothing promptly reports that the site is down.`,
  ];
  if (response.status === 404) return unwatched('no longer exists');
  if (response.status !== 200) throw new FailedRead(response.status);
  const monitor = record(response.body);
  if (monitor.enabled !== true) return unwatched('is disabled');
  const config = record(monitor.config);
  // Null once Sentry no longer holds the subscription.
  const source = list(monitor.dataSources ?? [])[0];
  const request = source ? record(source).queryObj : null;
  if (!request) return unwatched('has lost the address it checks');
  const changed = changedParts<Record<string, unknown>>(
    {
      ...record(request),
      ...config,
      workflowIds: list(monitor.workflowIds),
    },
    EXPECTED_UPTIME_MONITOR,
  );
  return changed.length > 0
    ? [
        describeChange(
          "The live site's Sentry uptime monitor",
          'monitor',
          changed,
        ),
      ]
    : [];
}

async function uptimeWorkflowProblems(api: SentryApi): Promise<string[]> {
  const response = await api(`workflows/${WATCHED.uptimeWorkflowId}/`);
  const silent = (what: string) => [
    `The uptime monitor's Sentry workflow ${what}, so an outage is not emailed.`,
  ];
  if (response.status === 404) return silent('no longer exists');
  if (response.status !== 200) throw new FailedRead(response.status);
  const workflow = record(response.body);
  if (workflow.enabled !== true) return silent('is disabled');
  const changed = changedParts(
    projectWorkflow(workflow),
    EXPECTED_UPTIME_WORKFLOW,
  );
  return changed.length > 0
    ? [
        describeChange(
          "The uptime monitor's Sentry workflow",
          'workflow',
          changed,
        ),
      ]
    : [];
}

async function workflowProblems(api: SentryApi, now: Date): Promise<string[]> {
  const response = await api(`workflows/${WATCHED.workflowId}/`);
  if (response.status === 404)
    return ["The alerts' Sentry workflow no longer exists."];
  if (response.status !== 200) throw new FailedRead(response.status);
  const workflow = record(response.body);
  if (workflow.enabled !== true)
    return ["The alerts' Sentry workflow is disabled, so no alert is emailed."];
  const problems: string[] = [];
  const changed = changedParts(projectWorkflow(workflow), EXPECTED_WORKFLOW);
  if (changed.length > 0)
    problems.push(
      describeChange("The alerts' Sentry workflow", 'workflow', changed),
    );
  const lastTriggered = workflow.lastTriggered;
  if (
    lastTriggered !== null &&
    (typeof lastTriggered !== 'string' ||
      Number.isNaN(Date.parse(lastTriggered)))
  )
    throw new UnreadableResponse();
  if (
    lastTriggered === null ||
    now.getTime() - Date.parse(lastTriggered) > DRILL_WINDOW_DAYS * DAY_MS
  )
    problems.push(
      `The alerts' Sentry workflow has sent nothing in ${DRILL_WINDOW_DAYS} days, though the drill should make it send every 30: check the renewal job's \`alertDrill\` result and the server project's issues for \`alert.kind:operational_alert_drill\`.`,
    );
  return problems;
}

function outcomes(response: SentryResponse) {
  if (response.status !== 200) throw new FailedRead(response.status);
  const groups = list(record(response.body).groups).map(record);
  return (name: string) =>
    groups.find((group) => record(group.by).outcome === name);
}

// The quota is the organization's, so every project's errors count.
async function usageProblems(api: SentryApi): Promise<string[]> {
  const accepted = outcomes(
    await api('stats_v2/', {
      field: 'sum(quantity)',
      category: 'error',
      groupBy: 'outcome',
      statsPeriod: '30d',
    }),
  )('accepted');
  const used = accepted ? count(record(accepted.totals)['sum(quantity)']) : 0;
  // Counts stay out of the text, so the issue changes only when its findings do.
  if (used < QUOTA_WARNING_RATIO * WATCHED.monthlyErrorQuota) return [];
  return [
    `Sentry accepted more than 80% of the plan's ${WATCHED.monthlyErrorQuota.toLocaleString('en-US')} monthly errors in the last 30 days. Once the quota runs out, Sentry drops alerts too.`,
  ];
}

// Only the server project's drops matter here: the browser's errors and CSP
// reports go to the web project and never carry an alert.
async function dropProblems(api: SentryApi): Promise<string[]> {
  const limited = outcomes(
    await api('stats_v2/', {
      field: 'sum(quantity)',
      category: 'error',
      groupBy: 'outcome',
      project: WATCHED.serverProjectId,
      statsPeriod: `${DROP_WINDOW_DAYS}d`,
    }),
  )('rate_limited');
  if (!limited || count(record(limited.totals)['sum(quantity)']) === 0)
    return [];
  return [
    'Sentry dropped server error events in the last two days for quota or rate limits; an operational alert may have been among them.',
  ];
}

class FailedRead extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

// A server error, a rate limit or no answer at all may pass, so it is tried
// once more; a refusal or an unexpected shape will not.
function isTransient(error: unknown): boolean {
  if (error instanceof FailedRead)
    return error.status === 429 || error.status >= 500;
  return !(error instanceof UnreadableResponse);
}

function describeFailedRead(what: string, error: unknown): string {
  // The cause stays out of the issue: it may quote a response or a header,
  // and a changing status would rewrite the issue each day.
  if (isTransient(error))
    return `Sentry did not answer the watcher's read of the ${what}, twice. If this persists, check Sentry's status page.`;
  if (error instanceof FailedRead)
    return `The watcher could not read the ${what} from Sentry (HTTP ${error.status}). If the token was revoked or lacks a scope, replace it (docs/architecture/observability.md).`;
  return `The watcher could not read the ${what} from Sentry: the answer was not in the shape it expects. Sentry's API may have changed.`;
}

async function withRetry<T>(
  check: () => Promise<T>,
  retryDelayMs: number,
): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (!isTransient(error)) throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  return check();
}

async function read(
  what: string,
  check: () => Promise<string[]>,
  retryDelayMs: number,
): Promise<string[]> {
  try {
    return await withRetry(check, retryDelayMs);
  } catch (error) {
    return [describeFailedRead(what, error)];
  }
}

export async function findAlertPathProblems(
  api: SentryApi,
  now: Date,
  retryDelayMs = RETRY_DELAY_MS,
): Promise<string[]> {
  const found = await Promise.all([
    read('cron monitor', () => monitorProblems(api, now), retryDelayMs),
    read('alerts workflow', () => workflowProblems(api, now), retryDelayMs),
    read('uptime monitor', () => uptimeMonitorProblems(api), retryDelayMs),
    read('uptime workflow', () => uptimeWorkflowProblems(api), retryDelayMs),
    read('error usage', () => usageProblems(api), retryDelayMs),
    read('dropped errors', () => dropProblems(api), retryDelayMs),
  ]);
  return found.flat();
}

type FiredAlert = {
  id: string;
  shortId: string;
  drill: boolean;
  lastTriggered: string;
};

function text(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new UnreadableResponse();
  return value;
}

// Each issue the alerts' workflow fired for, with the time it last fired.
async function firedAlerts(api: SentryApi): Promise<FiredAlert[]> {
  const response = await api(`workflows/${WATCHED.workflowId}/group-history/`, {
    statsPeriod: `${COPY_WINDOW_DAYS}d`,
    per_page: String(HISTORY_PAGE_SIZE),
  });
  if (response.status !== 200) throw new FailedRead(response.status);
  return list(response.body)
    .map(record)
    .map((entry) => {
      const group = record(entry.group);
      const lastTriggered = text(entry.lastTriggered);
      if (Number.isNaN(Date.parse(lastTriggered)))
        throw new UnreadableResponse();
      return {
        id: text(group.id),
        shortId: text(group.shortId),
        drill: text(group.title) === OPERATIONAL_ALERT_DRILL_TITLE,
        lastTriggered,
      };
    });
}

// The repository is public, so a copy names no alert kind: a title such as
// "clerk_backend_call_limiter_failed" would tell anyone that a defense has
// failed open. Only a drill says what it is, so its monthly copy reads as one.
function copyTitle(alert: FiredAlert): string {
  return `${alert.shortId} - ${alert.drill ? OPERATIONAL_ALERT_DRILL_TITLE : 'Operational alert'}`;
}

function copyBody(alert: FiredAlert): string {
  return (
    `Sentry's operational alerts workflow fired for [${alert.shortId}](https://${WATCHED.organization}.sentry.io/issues/${alert.id}/) at ${alert.lastTriggered}, and should have emailed you too. ` +
    'This copy reaches you through GitHub, so the alert arrives even if that email does not (BUG-377).\n\n' +
    'The Sentry issue names the alert. What it means and what to do: docs/architecture/observability.md, "Operational alerts". ' +
    'Close this issue once it is handled.\n'
  );
}

// One copy per Sentry issue, never rewritten: each episode of an alert opens
// a Sentry issue of its own. GitHub's title search matches whole words, and
// the prefix check keeps the match exact.
async function copyAlert(issues: AlertIssues, alert: FiredAlert) {
  const copied = (await issues.find(alert.shortId)).some((issue) =>
    issue.title.startsWith(`${alert.shortId} - `),
  );
  if (!copied) await issues.create(copyTitle(alert), copyBody(alert));
}

// BUG-377: Sentry's email was the alerts' only route to the owner, and on
// 2026-11-03 the drill's email never arrived, though the workflow fired. So
// each alert it fires also becomes a GitHub issue assigned to the owner: a
// second route, through another provider. Returns findings for the watcher's
// own issue, so a failed copy cannot keep the other findings from the owner.
export async function copyFiredAlerts(
  api: SentryApi,
  issues: AlertIssues,
  retryDelayMs = RETRY_DELAY_MS,
): Promise<string[]> {
  let alerts: FiredAlert[];
  try {
    alerts = await withRetry(() => firedAlerts(api), retryDelayMs);
  } catch (error) {
    return [describeFailedRead('alerts the workflow fired', error)];
  }
  const problems: string[] = [];
  for (const alert of alerts) {
    try {
      await copyAlert(issues, alert);
    } catch {
      // Reported below instead of thrown. The cause stays out of the issue,
      // as in describeFailedRead, so the finding reads the same each day.
      problems.push(
        `The watcher could not copy ${alert.shortId} into a GitHub issue: read it in Sentry, and run the watcher again.`,
      );
    }
  }
  if (alerts.length >= HISTORY_PAGE_SIZE)
    problems.push(
      `The alerts' workflow fired for at least ${HISTORY_PAGE_SIZE} issues in the last ${COPY_WINDOW_DAYS} days, more than the watcher copies in one read: read the server project's issues in Sentry.`,
    );
  return problems;
}

export const NOT_CONFIGURED =
  'The watcher has no Sentry token. The owner creates a read-only one and adds it as the repository secret `SENTRY_WATCHER_TOKEN` (docs/architecture/observability.md); until then only the monthly drill email shows the alerts work.';

function describeProblems(problems: string[]): string {
  return (
    'The daily watcher found something that may keep operational alerts, including the legal-deadline renewal alerts, or news of an outage from reaching the owner:\n\n' +
    problems.map((problem) => `- ${problem}\n`).join('') +
    '\nFix each one, then let the next daily run close this issue, or run the "Operational alert watcher" workflow by hand. ' +
    'What each check means: docs/architecture/observability.md, "Operational alerts".\n'
  );
}

export async function watchOperationalAlerts({
  token,
  api = token ? createSentryApi(token) : undefined,
  issues = createGithubAlertIssues(repositoryOwner()),
  now = new Date(),
}: {
  token: string | undefined;
  api?: SentryApi | undefined;
  issues?: AlertIssues;
  now?: Date;
}): Promise<AlertIssueSync> {
  const problems =
    token && api
      ? [
          ...(await findAlertPathProblems(api, now)),
          ...(await copyFiredAlerts(api, issues)),
        ]
      : [NOT_CONFIGURED];
  return syncAlertIssue(
    issues,
    WATCHER_ISSUE_TITLE,
    problems.length > 0 ? describeProblems(problems) : null,
    {
      resolved: 'Every operational alert check passes again.',
      changed: 'The operational alert findings changed; see the description.',
    },
  );
}

export function createSentryApi(
  token: string,
  fetchImpl: typeof fetch = fetch,
): SentryApi {
  return async (path, query = {}) => {
    const search = new URLSearchParams(query).toString();
    const response = await fetchImpl(
      `https://sentry.io/api/0/organizations/${WATCHED.organization}/${path}${search ? `?${search}` : ''}`,
      {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: response.status, body: null };
    }
    // A 200 that is not JSON is a changed shape, not an outage.
    try {
      return { status: response.status, body: await response.json() };
    } catch {
      throw new UnreadableResponse();
    }
  };
}

export async function runOperationalAlertWatcher(
  watch: () => Promise<string>,
  output: Pick<Console, 'log' | 'error'> = console,
): Promise<number> {
  try {
    output.log(`Operational alert watcher: ${await watch()}`);
    return 0;
  } catch (error) {
    output.error(
      withGhFailureReason(
        'Operational alert watcher failed; inspect GitHub issue access.',
        error,
      ),
    );
    return 1;
  }
}

// No top-level await: tsx runs this repository's scripts as CommonJS.
if (isMain(import.meta.url)) {
  void runOperationalAlertWatcher(() =>
    watchOperationalAlerts({
      token: process.env.SENTRY_WATCHER_TOKEN || undefined,
    }),
  ).then((code) => {
    process.exitCode = code;
  });
}
