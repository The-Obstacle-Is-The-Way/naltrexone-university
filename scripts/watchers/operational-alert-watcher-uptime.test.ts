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

describe('the uptime monitor of the live site', () => {
  // DEBT-548: in the 2026-12 outage this finding named only the renewal job,
  // while no page loaded at all.
  it.each([
    ['is late', { lastCheckIn: ago(25 * 60 * 60 * 1000 + 60_000) }],
    ['was missed', { status: 'missed_checkin' }],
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

  it.each([
    ['no longer exists', { status: 404, body: null }],
    ['is disabled', { status: 200, body: uptime({ enabled: false }) }],
  ])('reports an uptime monitor that %s', async (what, answer) => {
    const { api } = sentry({ uptime: answer });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      `The live site's Sentry uptime monitor ${what}, so nothing reports that the site is down.`,
    ]);
  });

  it.each([
    ['url', uptime({}, { url: 'https://addictionboards.com/uptime-test' })],
    ['intervalSeconds', uptime({}, { intervalSeconds: 3_600 })],
    [
      'downtimeThreshold',
      uptime({
        config: {
          environment: 'production',
          downtimeThreshold: 10,
          recoveryThreshold: 1,
        },
      }),
    ],
    ['workflowIds', uptime({ workflowIds: [] })],
  ])('reports an uptime monitor whose %s changed', async (part, body) => {
    const { api } = sentry({ uptime: { status: 200, body } });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      expect.stringContaining(`uptime monitor changed (\`${part}\`)`),
    ]);
  });

  it.each([
    ['no longer exists', { status: 404, body: null }],
    ['is disabled', { status: 200, body: uptimeWorkflow({ enabled: false }) }],
  ])("reports an uptime monitor's workflow that %s", async (what, answer) => {
    const { api } = sentry({ uptimeWorkflow: answer });

    expect(await findAlertPathProblems(api, NOW)).toEqual([
      expect.stringContaining(`uptime monitor's Sentry workflow ${what}`),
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

  it('reports an uptime monitor in an unexpected shape', async () => {
    const { api } = sentry({
      uptime: { status: 200, body: uptime({ dataSources: [] }) },
    });

    expect(await findAlertPathProblems(api, NOW, 0)).toEqual([
      "The watcher could not read the uptime monitor from Sentry: the answer was not in the shape it expects. Sentry's API may have changed.",
    ]);
  });
});
