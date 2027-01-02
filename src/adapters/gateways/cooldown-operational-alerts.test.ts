import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OperationalAlert } from '@/src/application/ports/operational-alerts';
import {
  FakeLogger,
  FakeRateLimiter,
} from '@/src/application/test-helpers/fakes';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import type { OperationalAlertEvent } from '../shared/operational-alert-events';
import {
  CooldownOperationalAlerts,
  LocalAlertCooldown,
  OPERATIONAL_ALERT_COOLDOWN_MS,
  SHARED_COOLDOWN_TIMEOUT_MS,
} from './cooldown-operational-alerts';

// DEBT-505: at most one event per kind per six-hour window across instances,
// through the shared limiter; and when that limiter fails, at most one per
// kind per instance per six hours, through the in-process cooldown.

const missedDeadline: OperationalAlert = {
  kind: 'renewal_notice_deadline_missed',
  count: 3,
};

function allowed() {
  return { success: true, limit: 1, remaining: 0, retryAfterSeconds: 0 };
}

function taken() {
  return { success: false, limit: 1, remaining: 0, retryAfterSeconds: 60 };
}

function setup(
  limiterResults: ConstructorParameters<typeof FakeRateLimiter>[0] = [],
  options: { failSend?: Error; failOnly?: OperationalAlert['kind'] } = {},
) {
  const sent: OperationalAlertEvent[] = [];
  const rateLimiter = new FakeRateLimiter(limiterResults);
  const logger = new FakeLogger();
  const clock = { now: new Date('2026-10-08T01:00:00Z') };
  const localCooldown = new LocalAlertCooldown();
  const alerts = new CooldownOperationalAlerts({
    rateLimiter,
    send: async (event) => {
      const { failSend, failOnly = event.kind } = options;
      if (failSend && failOnly === event.kind) throw failSend;
      sent.push(event);
    },
    logger,
    now: () => clock.now,
    localCooldown,
    keyPrefix: 'operational-alert:',
  });
  const advance = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  return { alerts, sent, rateLimiter, logger, advance };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('CooldownOperationalAlerts', () => {
  it('sends the first alert of a kind once it holds the shared cooldown', async () => {
    const { alerts, sent, rateLimiter } = setup([allowed()]);

    await expect(alerts.raise(missedDeadline)).resolves.toBe('sent');

    expect(rateLimiter.inputs).toEqual([
      {
        key: 'operational-alert:renewal_notice_deadline_missed',
        limit: 1,
        windowMs: OPERATIONAL_ALERT_COOLDOWN_MS,
      },
    ]);
    expect(sent).toEqual([
      {
        kind: 'renewal_notice_deadline_missed',
        count: 3,
        sharedCooldown: 'held',
        window: '2026-10-08T00:00:00.000Z',
      },
    ]);
  });

  it('sends nothing when another instance already took the shared cooldown', async () => {
    const { alerts, sent } = setup([taken()]);

    await expect(alerts.raise(missedDeadline)).resolves.toBe('suppressed');

    expect(sent).toEqual([]);
  });

  it('asks the shared cooldown at most once per kind per instance in six hours', async () => {
    const { alerts, sent, rateLimiter, advance } = setup([
      allowed(),
      allowed(),
    ]);

    await alerts.raise(missedDeadline);
    advance(OPERATIONAL_ALERT_COOLDOWN_MS - 1);
    await expect(alerts.raise(missedDeadline)).resolves.toBe('suppressed');
    expect(rateLimiter.inputs).toHaveLength(1);

    advance(1);
    await alerts.raise(missedDeadline);
    expect(rateLimiter.inputs).toHaveLength(2);
    expect(sent).toHaveLength(2);
  });

  it('keeps each kind on its own cooldown', async () => {
    const { alerts, sent } = setup([allowed(), allowed()]);

    await alerts.raise(missedDeadline);
    await alerts.raise({ kind: 'renewal_notice_outcome_unknown', count: 1 });

    expect(sent.map((event) => event.kind)).toEqual([
      'renewal_notice_deadline_missed',
      'renewal_notice_outcome_unknown',
    ]);
  });

  // DEBT-559: each request has a kind of its own. The refused ones get five in
  // a window together, since any account can set them off, and the failed ones
  // get five of their own.
  it.each(['page_request_refused', 'page_request_failed'] as const)(
    'sends no alert of %s once five others have gone out',
    async (group) => {
      const { alerts, sent, rateLimiter } = setup([allowed(), taken()]);

      await expect(
        alerts.raise({ kind: `${group}.setBookmark`, count: 1 }),
      ).resolves.toBe('suppressed');

      expect(sent).toEqual([]);
      expect(rateLimiter.inputs).toEqual([
        {
          key: `operational-alert:${group}.setBookmark`,
          limit: 1,
          windowMs: OPERATIONAL_ALERT_COOLDOWN_MS,
        },
        {
          key: `operational-alert:${group}`,
          limit: 5,
          windowMs: OPERATIONAL_ALERT_COOLDOWN_MS,
        },
      ]);
    },
  );

  it.each([
    'page_request_refused.createCheckoutSession',
    'page_request_refused.createPortalSession',
    'page_request_refused.createTrialPaymentMethodSetupSession',
    'page_request_failed.createCheckoutSession',
    'page_request_failed.createPortalSession',
    'page_request_failed.createTrialPaymentMethodSetupSession',
    'webhook_failed.stripe',
  ] as const)('gives %s no limit but its own', async (kind) => {
    const { alerts, sent, rateLimiter } = setup([allowed(), taken()]);

    await expect(alerts.raise({ kind, count: 1 })).resolves.toBe('sent');

    expect(sent.map((event) => event.kind)).toEqual([kind]);
    expect(rateLimiter.inputs).toHaveLength(1);
  });

  it('holds the limit of five by itself when the shared one is unavailable', async () => {
    const requests = [
      'setBookmark',
      'submitAnswer',
      'getNextQuestion',
      'rateQuestion',
      'getTags',
      'startPracticeSession',
    ] as const;
    const { alerts, advance } = setup(
      [...requests, 'again'].map(() => new Error('connection refused')),
    );
    const raise = (request: (typeof requests)[number]) =>
      alerts.raise({ kind: `page_request_refused.${request}`, count: 1 });

    const outcomes: string[] = [];
    for (const request of requests) outcomes.push(await raise(request));
    expect(outcomes).toEqual([
      ...Array.from({ length: 5 }, () => 'sent'),
      'suppressed',
    ]);

    advance(OPERATIONAL_ALERT_COOLDOWN_MS);
    await expect(raise('startPracticeSession')).resolves.toBe('sent');
  });

  // The shared limiter can take a second to fail, and a window can end in it.
  it('goes on counting when an alert from the last window comes in late', () => {
    const cooldown = new LocalAlertCooldown();
    const lastWindow = Date.parse('2026-10-08T05:59:59Z');
    const thisWindow = Date.parse('2026-10-08T06:00:01Z');
    for (let sent = 0; sent < 5; sent += 1)
      cooldown.admitRefusedRequest(thisWindow);

    cooldown.admitRefusedRequest(lastWindow);

    expect(cooldown.admitRefusedRequest(thisWindow)).toBe(false);
  });

  it('sends in the next window what the limits held back in this one', async () => {
    const { alerts, advance } = setup([
      allowed(),
      taken(),
      allowed(),
      allowed(),
    ]);
    const refused = {
      kind: 'page_request_refused.setBookmark',
      count: 1,
    } as const;
    // One minute before the window ends, and one minute after.
    advance(5 * 60 * 60 * 1000 - 60_000);
    await expect(alerts.raise(refused)).resolves.toBe('suppressed');
    await expect(alerts.raise(refused)).resolves.toBe('suppressed');

    advance(2 * 60_000);
    await expect(alerts.raise(refused)).resolves.toBe('sent');
  });

  // DEBT-559: then every request fails. One email says so, not one for each.
  it('says once that the database does not answer, whatever fails meanwhile', async () => {
    const down = () => new Error('connection refused');
    const { alerts, sent } = setup([down(), down(), down()]);

    const outcomes: string[] = [];
    for (const kind of [
      'page_request_failed.getNextQuestion',
      'page_request_failed.createCheckoutSession',
      'webhook_failed.stripe',
    ] as const) {
      outcomes.push(await alerts.raise({ kind, count: 1 }));
    }

    expect(outcomes).toEqual(['sent', 'suppressed', 'suppressed']);
    expect(sent).toEqual([
      {
        kind: 'database_unavailable',
        count: 1,
        sharedCooldown: 'unavailable',
        window: '2026-10-08T00:00:00.000Z',
      },
    ]);
  });

  it('names a request that still fails five minutes later, when the database answers again', async () => {
    const { alerts, sent, rateLimiter, advance } = setup([
      new Error('connection refused'),
      allowed(),
      allowed(),
    ]);
    const failed = {
      kind: 'page_request_failed.getNextQuestion',
      count: 1,
    } as const;

    await alerts.raise(failed);
    advance(5 * 60_000 - 1);
    // A database in trouble is not asked again for each request that fails.
    await expect(alerts.raise(failed)).resolves.toBe('suppressed');
    expect(rateLimiter.inputs).toHaveLength(1);

    advance(1);
    await expect(alerts.raise(failed)).resolves.toBe('sent');
    expect(sent.map((event) => event.kind)).toEqual([
      'database_unavailable',
      'page_request_failed.getNextQuestion',
    ]);
  });

  // The count is not taken back after a second. It can land later, and then no
  // server would name this request until the window ends.
  describe('when the database counts the alert late', () => {
    const failed = { kind: 'webhook_failed.stripe', count: 1 } as const;
    const kindsOf = (sent: OperationalAlertEvent[]) =>
      sent.map((event) => event.kind);

    async function raiseWithLateCount() {
      vi.useFakeTimers();
      const count = createDeferred<ReturnType<typeof allowed>>();
      const test = setup([count.promise, allowed()]);
      const raised = test.alerts.raise(failed);
      await vi.advanceTimersByTimeAsync(SHARED_COOLDOWN_TIMEOUT_MS);
      expect(kindsOf(test.sent)).toEqual(['database_unavailable']);
      return { ...test, count, raised };
    }

    it('still names what failed, and only once', async () => {
      const { alerts, sent, rateLimiter, advance, count, raised } =
        await raiseWithLateCount();

      await vi.advanceTimersByTimeAsync(10_000 - 1);
      count.resolve(allowed());
      await raised;
      expect(sent.slice(1)).toEqual([
        {
          kind: 'webhook_failed.stripe',
          count: 1,
          sharedCooldown: 'held',
          window: '2026-10-08T00:00:00.000Z',
        },
      ]);

      advance(5 * 60_000);
      await expect(alerts.raise(failed)).resolves.toBe('suppressed');
      expect(rateLimiter.inputs).toHaveLength(1);
    });

    it('names what else failed meanwhile, without a second email about the database', async () => {
      vi.useFakeTimers();
      const counts = [
        createDeferred<ReturnType<typeof allowed>>(),
        createDeferred<ReturnType<typeof allowed>>(),
      ];
      const { alerts, sent } = setup(counts.map((count) => count.promise));
      const raised = [
        alerts.raise(failed),
        alerts.raise({ kind: 'webhook_failed.clerk', count: 1 }),
      ];
      await vi.advanceTimersByTimeAsync(SHARED_COOLDOWN_TIMEOUT_MS);

      for (const count of counts) count.resolve(allowed());

      await expect(Promise.all(raised)).resolves.toEqual(['sent', 'sent']);
      expect(kindsOf(sent)).toEqual([
        'database_unavailable',
        'webhook_failed.stripe',
        'webhook_failed.clerk',
      ]);
    });

    it('still names what failed when the email about the database cannot go out', async () => {
      vi.useFakeTimers();
      const count = createDeferred<ReturnType<typeof allowed>>();
      const { alerts, sent, logger } = setup([count.promise], {
        failSend: new Error('Sentry did not answer'),
        failOnly: 'database_unavailable',
      });
      const raised = alerts.raise(failed);
      await vi.advanceTimersByTimeAsync(SHARED_COOLDOWN_TIMEOUT_MS);

      count.resolve(allowed());

      await expect(raised).resolves.toBe('sent');
      expect(kindsOf(sent)).toEqual(['webhook_failed.stripe']);
      expect(logger.errorCalls).toEqual([
        {
          context: expect.objectContaining({
            alertKind: 'database_unavailable',
          }),
          msg: 'operational_alert_send_failed',
        },
      ]);
    });

    it('says that the database email failed when nothing else goes out', async () => {
      vi.useFakeTimers();
      const { alerts } = setup([new Promise<never>(() => {})], {
        failSend: new Error('Sentry did not answer'),
      });
      const raised = alerts.raise(failed);

      await vi.advanceTimersByTimeAsync(SHARED_COOLDOWN_TIMEOUT_MS + 10_000);

      await expect(raised).resolves.toBe('failed');
    });

    it('sends no more when another server has named it', async () => {
      const { alerts, sent, rateLimiter, advance, count, raised } =
        await raiseWithLateCount();

      count.resolve(taken());
      await expect(raised).resolves.toBe('sent');
      advance(5 * 60_000);
      await expect(alerts.raise(failed)).resolves.toBe('suppressed');

      expect(kindsOf(sent)).toEqual(['database_unavailable']);
      expect(rateLimiter.inputs).toHaveLength(1);
    });

    it('waits ten more seconds, and asks again five minutes after the failure', async () => {
      const { alerts, sent, advance, raised } = await raiseWithLateCount();

      await vi.advanceTimersByTimeAsync(10_000);
      await expect(raised).resolves.toBe('sent');
      expect(kindsOf(sent)).toEqual(['database_unavailable']);

      advance(5 * 60_000);
      await expect(alerts.raise(failed)).resolves.toBe('sent');
      expect(kindsOf(sent)).toEqual([
        'database_unavailable',
        'webhook_failed.stripe',
      ]);
    });
  });

  // BUG-323's alert reports the same database failing, so suppressing the
  // event when the limiter fails would silence it.
  it('still sends, tagged, when the shared cooldown is unavailable, and only once per instance in six hours', async () => {
    const { alerts, sent, rateLimiter, logger } = setup([
      new Error('connection refused'),
    ]);

    await alerts.raise({ kind: 'clerk_backend_call_limiter_failed', count: 1 });
    await alerts.raise({ kind: 'clerk_backend_call_limiter_failed', count: 1 });

    expect(sent).toEqual([
      {
        kind: 'clerk_backend_call_limiter_failed',
        count: 1,
        sharedCooldown: 'unavailable',
        window: '2026-10-08T00:00:00.000Z',
      },
    ]);
    expect(rateLimiter.inputs).toHaveLength(1);
    expect(logger.warnCalls).toEqual([
      {
        context: {
          alertKind: 'clerk_backend_call_limiter_failed',
          error: expect.objectContaining({ name: 'Error' }),
        },
        msg: 'operational_alert_shared_cooldown_unavailable',
      },
    ]);
  });

  // The caller may be answering a user, and the limiter's database may be
  // the thing that is failing.
  it('treats a shared cooldown that has not answered within its timeout as unavailable', async () => {
    vi.useFakeTimers();
    const { alerts, sent } = setup([new Promise(() => {})]);

    const raised = alerts.raise(missedDeadline);
    await vi.advanceTimersByTimeAsync(SHARED_COOLDOWN_TIMEOUT_MS - 1);
    expect(sent).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await raised;
    expect(sent).toEqual([
      expect.objectContaining({ sharedCooldown: 'unavailable' }),
    ]);
  });

  it('resolves as failed, and logs the kind only, when the event cannot be sent', async () => {
    const { alerts, logger } = setup([allowed()], {
      failSend: new Error('transport down'),
    });

    await expect(alerts.raise(missedDeadline)).resolves.toBe('failed');

    expect(logger.errorCalls).toEqual([
      {
        context: {
          alertKind: 'renewal_notice_deadline_missed',
          error: expect.objectContaining({ name: 'Error' }),
        },
        msg: 'operational_alert_send_failed',
      },
    ]);
  });
});
