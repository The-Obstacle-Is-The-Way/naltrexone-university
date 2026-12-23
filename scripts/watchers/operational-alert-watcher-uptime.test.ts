import { describe, expect, it } from 'vitest';
import { findAlertPathProblems } from './operational-alert-watcher';
import {
  ago,
  monitor,
  NOW,
  sentry,
  uptime,
  uptimeWorkflow,
} from './operational-alert-watcher-test-helpers';

const LATE = ago(25 * 60 * 60 * 1000 + 60_000);

describe('the uptime monitor of the live site', () => {
  // DEBT-548: in the 2026-12 outage this finding named only the renewal job,
  // while no page loaded at all. Sentry gives a missed, failed or timed-out run
  // the same status, `error`.
  it.each([
    ['is late', { lastCheckIn: LATE }],
    ['was missed, after a recent run by hand', { status: 'error' }],
  ])(
    'says to load the live site first when a check-in %s',
    async (_, environment) => {
      const { api } = sentry({
        monitor: { status: 200, body: monitor(environment) },
      });

      expect(await findAlertPathProblems(api, NOW)).toEqual([
        expect.stringContaining(
          'First load https://addictionboards.com/: the whole site may be down.',
        ),
      ]);
    },
  );

  it('says it once when a check-in is both late and missed', async () => {
    const { api } = sentry({
      monitor: {
        status: 200,
        body: monitor({ lastCheckIn: LATE, status: 'error' }),
      },
    });

    const problems = await findAlertPathProblems(api, NOW);

    expect(problems).toHaveLength(2);
    expect(problems.join(' ').split('First load')).toHaveLength(2);
  });

  it.each([
    ['no longer exists', { status: 404, body: null }],
    ['is disabled', { status: 200, body: uptime({ enabled: false }) }],
    [
      'has lost the address it checks',
      { status: 200, body: uptime({ dataSources: [{ queryObj: null }] }) },
    ],
    [
      'has lost the address it checks',
      { status: 200, body: uptime({ dataSources: [] }) },
    ],
    [
      'has lost the address it checks',
      { status: 200, body: uptime({ dataSources: null }) },
    ],
  ])('reports an uptime monitor that %s', async (what, answer) => {
    const { api } = sentry({ uptime: answer });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      `The live site's Sentry uptime monitor ${what}, so nothing promptly reports that the site is down.`,
    ]);
  });

  it.each([
    ['url', 'https://addictionboards.com/uptime-test'],
    ['method', 'HEAD'],
    ['body', 'x'],
    ['headers', [['x-test', '1']]],
    ['intervalSeconds', 3_600],
    ['timeoutMs', 60_000],
    ['traceSampling', true],
    // One that accepts any answer would call a paused site up.
    ['assertion', { root: { op: 'status_code_check' } }],
  ])(
    'reports a changed %s in what the uptime monitor requests',
    async (part, value) => {
      const { api } = sentry({
        uptime: { status: 200, body: uptime({}, { [part]: value }) },
      });

      expect(await findAlertPathProblems(api, NOW)).toEqual([
        `The live site's Sentry uptime monitor changed (\`${part}\`). If the change was intended, update the expected monitor in scripts/watchers/operational-alert-watcher.ts.`,
      ]);
    },
  );

  it.each([
    ['mode', 2],
    ['environment', 'preview'],
    ['downtimeThreshold', 10],
    ['recoveryThreshold', 5],
  ])(
    "reports a changed %s in the uptime monitor's settings",
    async (part, value) => {
      const config = { ...uptime().config, [part]: value };
      const { api } = sentry({
        uptime: { status: 200, body: uptime({ config }) },
      });

      expect(await findAlertPathProblems(api, NOW)).toEqual([
        expect.stringContaining(`uptime monitor changed (\`${part}\`)`),
      ]);
    },
  );

  it('reports an uptime monitor no longer connected to its workflow', async () => {
    const { api } = sentry({
      uptime: { status: 200, body: uptime({ workflowIds: [] }) },
    });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      expect.stringContaining('uptime monitor changed (`workflowIds`)'),
    ]);
  });

  it.each([
    ['no longer exists', { status: 404, body: null }],
    ['is disabled', { status: 200, body: uptimeWorkflow({ enabled: false }) }],
  ])("reports an uptime monitor's workflow that %s", async (what, answer) => {
    const { api } = sentry({ uptimeWorkflow: answer });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      `The uptime monitor's Sentry workflow ${what}, so an outage is not emailed.`,
    ]);
  });

  it("reports an uptime monitor's workflow whose email action changed", async () => {
    const changed = uptimeWorkflow();
    const action = changed.actionFilters[0]?.actions[0];
    if (action) action.status = 'inactive';
    const { api } = sentry({ uptimeWorkflow: { status: 200, body: changed } });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      expect.stringContaining(
        "uptime monitor's Sentry workflow changed (`actionFilters`)",
      ),
    ]);
  });

  // A revoked token must surface, never read as healthy.
  it.each([
    ['uptime monitor', { uptime: { status: 403, body: null } }],
    ['uptime workflow', { uptimeWorkflow: { status: 403, body: null } }],
  ])('reports a refused read of the %s', async (what, answer) => {
    const { api } = sentry(answer);

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      expect.stringContaining(
        `could not read the ${what} from Sentry (HTTP 403)`,
      ),
    ]);
  });

  it('reports an uptime monitor in an unexpected shape', async () => {
    const { api } = sentry({
      uptime: { status: 200, body: uptime({ config: 'not an object' }) },
    });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      "The watcher could not read the uptime monitor from Sentry: the answer was not in the shape it expects. Sentry's API may have changed.",
    ]);
  });
});
