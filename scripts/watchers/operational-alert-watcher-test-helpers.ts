import { type SentryApi, WATCHED } from './operational-alert-watcher';

export const NOW = new Date('2026-10-20T11:37:00Z');
export const DAY_MS = 24 * 60 * 60 * 1000;
export const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

// The DEBT-505 workflow as Sentry returns it, ids included.
export function workflow(overrides: Record<string, unknown> = {}) {
  return {
    id: WATCHED.workflowId,
    name: 'Operational alerts — email the owner (DEBT-505)',
    enabled: true,
    environment: 'production',
    detectorIds: [WATCHED.errorDetectorId],
    lastTriggered: ago(3 * DAY_MS),
    config: { frequency: 0 },
    triggers: {
      id: '1',
      logicType: 'any-short',
      conditions: [
        {
          id: '2',
          type: 'first_seen_event',
          comparison: true,
          conditionResult: true,
        },
        {
          id: '3',
          type: 'regression_event',
          comparison: true,
          conditionResult: true,
        },
        {
          id: '4',
          type: 'reappeared_event',
          comparison: true,
          conditionResult: true,
        },
      ],
      actions: [],
    },
    actionFilters: [
      {
        id: '5',
        logicType: 'all',
        conditions: [
          {
            id: '6',
            type: 'tagged_event',
            comparison: { key: 'alert.kind', match: 'is' },
            conditionResult: true,
          },
        ],
        actions: [
          {
            id: '7',
            type: 'email',
            integrationId: null,
            data: { fallthroughType: 'ActiveMembers' },
            config: {
              targetType: 'issue_owners',
              targetDisplay: null,
              targetIdentifier: null,
            },
            status: 'active',
          },
        ],
      },
    ],
    ...overrides,
  };
}

export function monitor(
  environment: Record<string, unknown> = {},
  overrides = {},
) {
  return {
    slug: WATCHED.monitorSlug,
    status: 'active',
    isMuted: false,
    environments: [
      {
        name: 'production',
        status: 'ok',
        isMuted: false,
        lastCheckIn: ago(2 * 60 * 60 * 1000),
        ...environment,
      },
    ],
    ...overrides,
  };
}

// The DEBT-548 uptime monitor as Sentry returns it.
export function uptime(
  overrides: Record<string, unknown> = {},
  request: Record<string, unknown> = {},
) {
  return {
    id: WATCHED.uptimeMonitorId,
    type: 'uptime_domain_failure',
    enabled: true,
    workflowIds: [WATCHED.uptimeWorkflowId],
    config: {
      mode: 1,
      environment: 'production',
      downtimeThreshold: 3,
      recoveryThreshold: 1,
    },
    dataSources: [
      {
        id: '1',
        type: 'uptime_subscription',
        queryObj: {
          url: 'https://addictionboards.com/',
          method: 'GET',
          body: null,
          headers: [],
          intervalSeconds: 300,
          timeoutMs: 10_000,
          traceSampling: false,
          responseCaptureEnabled: true,
          assertion: null,
          ...request,
        },
      },
    ],
    ...overrides,
  };
}

// Its workflow: the alerts' own, for every issue of the uptime monitor.
export function uptimeWorkflow(overrides: Record<string, unknown> = {}) {
  const alerts = workflow();
  return {
    ...alerts,
    id: WATCHED.uptimeWorkflowId,
    detectorIds: [WATCHED.uptimeMonitorId],
    lastTriggered: null,
    actionFilters: alerts.actionFilters.map((filter) => ({
      ...filter,
      conditions: [],
    })),
    ...overrides,
  };
}

export const outcome = (name: string, total: number) => ({
  by: { outcome: name },
  totals: { 'sum(quantity)': total },
});

// The organization's accepted errors over 30 days.
export const usage = (accepted: number) => ({
  groups: [outcome('accepted', accepted), outcome('filtered', 4_000)],
});

// The server project's dropped errors over two days.
export const drops = (rateLimited: number) => ({
  groups: [outcome('accepted', 12), outcome('rate_limited', rateLimited)],
});

export type Responses = Partial<
  Record<
    | 'monitor'
    | 'workflow'
    | 'uptime'
    | 'uptimeWorkflow'
    | 'usage'
    | 'drops'
    | 'history',
    { status: number; body: unknown }
  >
>;

// A Sentry API answering each watched read; any read is overridable.
export function sentry(overrides: Responses = {}) {
  const reads: Array<{ path: string; query: Record<string, string> }> = [];
  const responses = {
    monitor: { status: 200, body: monitor() },
    workflow: { status: 200, body: workflow() },
    uptime: { status: 200, body: uptime() },
    uptimeWorkflow: { status: 200, body: uptimeWorkflow() },
    usage: { status: 200, body: usage(1_200) },
    drops: { status: 200, body: drops(0) },
    history: { status: 200, body: [] as unknown },
    ...overrides,
  };
  const api: SentryApi = async (path, query = {}) => {
    reads.push({ path, query });
    if (path === `monitors/${WATCHED.monitorSlug}/`) return responses.monitor;
    if (path === `workflows/${WATCHED.workflowId}/`) return responses.workflow;
    if (path === `workflows/${WATCHED.workflowId}/group-history/`)
      return responses.history;
    if (path === `detectors/${WATCHED.uptimeMonitorId}/`)
      return responses.uptime;
    if (path === `workflows/${WATCHED.uptimeWorkflowId}/`)
      return responses.uptimeWorkflow;
    if (path === 'stats_v2/')
      return query.project ? responses.drops : responses.usage;
    return { status: 404, body: null };
  };
  return { api, reads };
}
