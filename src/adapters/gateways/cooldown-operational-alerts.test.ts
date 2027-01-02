import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  OperationalAlert,
  PageRequest,
} from '@/src/application/ports/operational-alerts';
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
  options: { failSend?: Error } = {},
) {
  const sent: OperationalAlertEvent[] = [];
  const rateLimiter = new FakeRateLimiter(limiterResults);
  const logger = new FakeLogger();
  const clock = { now: new Date('2026-10-08T01:00:00Z') };
  const localCooldown = new LocalAlertCooldown();
  const alerts = new CooldownOperationalAlerts({
    rateLimiter,
    send: async (event) => {
      if (options.failSend) throw options.failSend;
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

  // DEBT-559: any account can set these off, and each request has a kind of
  // its own. Together they get five in a window.
  it('sends no alert about a refused request once five others have gone out', async () => {
    const { alerts, sent, rateLimiter } = setup([allowed(), taken()]);

    await expect(
      alerts.raise({ kind: 'page_request_refused.setBookmark', count: 1 }),
    ).resolves.toBe('suppressed');

    expect(sent).toEqual([]);
    expect(rateLimiter.inputs).toEqual([
      {
        key: 'operational-alert:page_request_refused.setBookmark',
        limit: 1,
        windowMs: OPERATIONAL_ALERT_COOLDOWN_MS,
      },
      {
        key: 'operational-alert:page_request_refused',
        limit: 5,
        windowMs: OPERATIONAL_ALERT_COOLDOWN_MS,
      },
    ]);
  });

  it.each([
    'page_request_refused.createCheckoutSession',
    'page_request_refused.createPortalSession',
    'page_request_refused.createTrialPaymentMethodSetupSession',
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

  it.each([
    'page_request_refused.createCheckoutSession',
    'renewal_notice_deadline_missed',
  ] as const)(
    'sends %s after those five when the shared limit is unavailable',
    async (kind) => {
      const requests = [
        'setBookmark',
        'submitAnswer',
        'getNextQuestion',
        'rateQuestion',
        'getTags',
      ] as const;
      const { alerts, sent } = setup(
        [...requests, kind].map(() => new Error('connection refused')),
      );
      for (const request of requests) {
        await alerts.raise({
          kind: `page_request_refused.${request}`,
          count: 1,
        });
      }
      expect(sent).toHaveLength(5);

      await expect(alerts.raise({ kind, count: 1 })).resolves.toBe('sent');
    },
  );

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

  it('counts an alert that comes in late in the window that it began in', async () => {
    const late = createDeferred<never>();
    const unavailable = new Error('connection refused');
    const { alerts, sent, advance } = setup([
      ...Array.from({ length: 5 }, () => unavailable),
      late.promise,
      unavailable,
    ]);
    const raise = (request: PageRequest) =>
      alerts.raise({ kind: `page_request_refused.${request}`, count: 1 });
    await raise('setBookmark');
    await raise('submitAnswer');
    await raise('getNextQuestion');
    await raise('rateQuestion');
    await raise('getTags');

    const sixth = raise('startPracticeSession');
    advance(OPERATIONAL_ALERT_COOLDOWN_MS);
    await expect(raise('getSessionHistory')).resolves.toBe('sent');
    late.reject(unavailable);

    await expect(sixth).resolves.toBe('suppressed');
    expect(sent.map((event) => event.window)).toEqual([
      ...Array.from({ length: 5 }, () => '2026-10-08T00:00:00.000Z'),
      '2026-10-08T06:00:00.000Z',
    ]);
  });

  it('lets a request that the limits held back alert again in the next window', async () => {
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
