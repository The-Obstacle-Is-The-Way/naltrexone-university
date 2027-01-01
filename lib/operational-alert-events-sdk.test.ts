import * as Sentry from '@sentry/nextjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendOperationalAlertEvent } from '@/src/adapters/shared/operational-alert-events';
import { SENTRY_SERVER_SETTINGS } from './sentry-data-collection';

// DEBT-505: what leaves the process is proven through the real SDK and our
// production settings. The transport keeps each envelope and sends nothing.
let sent: string[] = [];
let transportFlushes = true;

beforeAll(() => {
  Sentry.init({
    dsn: 'https://public@sentry.invalid/1',
    // CI and Vercel give Sentry a release, which turns on release-health
    // sessions; set one here so a run without it proves the same thing.
    release: 'operational-alert-test',
    ...SENTRY_SERVER_SETTINGS,
    // From @sentry/nextjs 11.2 the server drops an event identical to the
    // one before it; added here so the alerts are proven with it, whichever
    // version is installed.
    integrations: (defaults) => [
      ...SENTRY_SERVER_SETTINGS.integrations(defaults),
      Sentry.dedupeIntegration(),
    ],
    transport: () => ({
      send: async (envelope: unknown) => {
        sent.push(JSON.stringify(envelope));
        return {};
      },
      flush: async () => transportFlushes,
    }),
  });
});

afterAll(async () => {
  await Sentry.close();
});

function sentEvents(): Array<Record<string, unknown>> {
  return sent.flatMap((envelope) => {
    const [, items] = JSON.parse(envelope) as [
      unknown,
      Array<[{ type: string }, Record<string, unknown>]>,
    ];
    return items
      .filter(([header]) => header.type === 'event')
      .map(([, payload]) => payload);
  });
}

// Everything a request scope can hold, as an alert raised inside a request
// would inherit it: the request itself, a user, extra data, tags, a Next.js
// context, and console and HTTP breadcrumbs. Each value is a marker.
const inherited = {
  nonce: 'NONCE-MARKER',
  sessionCookie: 'SESSION-MARKER',
  clerkUser: 'user_MARKER',
  stripeCustomer: 'cus_MARKER',
  appUser: 'APP-USER-MARKER',
};

function fillRequestScope(scope: Sentry.Scope) {
  scope.setSDKProcessingMetadata({
    normalizedRequest: {
      url: `https://example.com/pricing?__clerk_handshake_nonce=${inherited.nonce}`,
      method: 'GET',
      headers: {
        cookie: `__session=${inherited.sessionCookie}`,
        'user-agent': 'test-agent',
      },
    },
  });
  scope.setUser({ id: inherited.clerkUser });
  scope.setExtra('userId', inherited.appUser);
  scope.setTag('route', `/pricing?nonce=${inherited.nonce}`);
  scope.setContext('nextjs', { request_path: `/pricing/${inherited.appUser}` });
  scope.addBreadcrumb({
    category: 'console',
    level: 'error',
    message: `Checkout sync failed for ${inherited.appUser}`,
  });
  scope.addBreadcrumb({
    category: 'http',
    type: 'http',
    data: {
      url: `https://api.stripe.com/v1/subscriptions?customer=${inherited.stripeCustomer}`,
      'url.query': `nonce=${inherited.nonce}`,
    },
  });
}

describe('sendOperationalAlertEvent', () => {
  it('sends the fixed fields only, whatever the surrounding request scope holds', async () => {
    sent = [];

    await Sentry.withIsolationScope(async (scope) => {
      fillRequestScope(scope);
      await sendOperationalAlertEvent({
        kind: 'checkout_stripe_holds_unrecorded',
        count: 1,
        sharedCooldown: 'held',
        window: '2026-10-08T00:00:00.000Z',
      });
    });

    const [event] = sentEvents();
    expect(event).toBeDefined();
    for (const field of ['breadcrumbs', 'request', 'user', 'extra']) {
      expect(event).not.toHaveProperty(field);
    }
    expect(Object.keys(event?.contexts ?? {})).toEqual(['alert']);
    expect(
      Object.keys(event?.tags ?? {}).every((tag) => tag.startsWith('alert.')),
    ).toBe(true);
    const envelope = sent.join('\n');
    for (const marker of Object.values(inherited)) {
      expect(envelope).not.toContain(marker);
    }
  });

  // A fingerprint set on the scope goes ahead of the alert's own, and a
  // scope's attachments travel beside the event.
  it('keeps an alert to its fixed fields when the scope sets a fingerprint or an attachment', async () => {
    sent = [];

    await Sentry.withIsolationScope(async (scope) => {
      fillRequestScope(scope);
      scope.setFingerprint(['{{ default }}']);
      scope.addAttachment({ filename: 'notes.txt', data: inherited.appUser });
      await sendOperationalAlertEvent({
        kind: 'checkout_stripe_holds_unrecorded',
        count: 1,
        sharedCooldown: 'held',
        window: '2026-10-08T00:00:00.000Z',
      });
    });

    const [event] = sentEvents();
    expect(event?.fingerprint).toEqual([
      'operational-alert',
      'checkout_stripe_holds_unrecorded',
      '2026-10-08T00:00:00.000Z',
    ]);
    expect(event).not.toHaveProperty('user');
    const envelope = sent.join('\n');
    expect(envelope).not.toContain('"type":"attachment"');
    for (const marker of Object.values(inherited)) {
      expect(envelope).not.toContain(marker);
    }
  });

  it('rejects when Sentry does not confirm the event, so the loss is logged', async () => {
    transportFlushes = false;
    try {
      await expect(
        sendOperationalAlertEvent({
          kind: 'renewal_notice_outcome_unknown',
          count: 1,
          sharedCooldown: 'held',
          window: '2026-10-08T00:00:00.000Z',
        }),
      ).rejects.toThrow('Sentry did not confirm the operational alert');
    } finally {
      transportFlushes = true;
    }
  });

  it('sends one error-level event with fixed tags and the count, and flushes it before resolving', async () => {
    sent = [];

    await sendOperationalAlertEvent({
      kind: 'renewal_notice_deadline_missed',
      count: 3,
      sharedCooldown: 'held',
      window: '2026-10-08T00:00:00.000Z',
    });

    const events = sentEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      level: 'error',
      message: 'Operational alert: renewal_notice_deadline_missed',
      fingerprint: [
        'operational-alert',
        'renewal_notice_deadline_missed',
        '2026-10-08T00:00:00.000Z',
      ],
      tags: {
        'alert.kind': 'renewal_notice_deadline_missed',
        'alert.shared_cooldown': 'held',
        'alert.window': '2026-10-08T00:00:00.000Z',
      },
      contexts: expect.objectContaining({ alert: { count: 3 } }),
    });
    expect(events[0]).not.toHaveProperty('user');
    expect(events[0]).not.toHaveProperty('extra');
  });

  // DEBT-505: the drill's email must read as a drill, while its level and
  // tags stay those of a real alert, so the same workflow sends it.
  it('titles a drill as one needing no action, with the level and tags of a real alert', async () => {
    sent = [];

    await sendOperationalAlertEvent({
      kind: 'operational_alert_drill',
      count: 1,
      sharedCooldown: 'held',
      window: '2026-10-08T06:00:00.000Z',
    });

    expect(sentEvents()).toEqual([
      expect.objectContaining({
        level: 'error',
        message: 'Operational alert drill: no action needed',
        tags: expect.objectContaining({
          'alert.kind': 'operational_alert_drill',
        }),
      }),
    ]);
  });

  // Sentry emails on a new issue, not on a later event in one still open. A
  // new issue per kind and cooldown window makes every episode notify. The
  // server drops an event identical to the one just before it (Dedupe), so a
  // repeat of the last alert's kind and window may not arrive; it would join
  // that alert's open issue without an email. The first event of each kind and
  // window differs from every earlier one, so it always arrives.
  it('opens a new issue for each kind and cooldown window, whatever the cooldown tag', async () => {
    sent = [];
    const first = '2026-10-08T00:00:00.000Z';
    const second = '2026-10-08T06:00:00.000Z';

    for (const [kind, sharedCooldown, window] of [
      ['clerk_backend_call_limiter_failed', 'held', first],
      ['clerk_backend_call_limiter_failed', 'held', second],
      ['clerk_backend_call_limiter_failed', 'unavailable', first],
      ['renewal_notice_outcome_unknown', 'held', first],
    ] as const) {
      await sendOperationalAlertEvent({
        kind,
        count: 1,
        sharedCooldown,
        window,
      });
    }

    const [held, later, unavailable, otherKind] = sentEvents().map(
      (event) => event.fingerprint,
    );
    expect(held).toEqual([
      'operational-alert',
      'clerk_backend_call_limiter_failed',
      first,
    ]);
    // A later window opens its own, even straight after the same kind.
    expect(later).toEqual([
      'operational-alert',
      'clerk_backend_call_limiter_failed',
      second,
    ]);
    // The cooldown tag does not split an issue.
    expect(unavailable).toEqual(held);
    // Another kind opens its own.
    expect(otherKind).toEqual([
      'operational-alert',
      'renewal_notice_outcome_unknown',
      first,
    ]);
    expect(sentEvents()[2]).toMatchObject({
      tags: { 'alert.shared_cooldown': 'unavailable' },
    });
  });

  // DEBT-559: a refused bookmark must not hide a refused payment.
  it('opens an issue for each refused request, and names the request', async () => {
    sent = [];
    const window = '2026-10-08T00:00:00.000Z';

    for (const request of ['setBookmark', 'createCheckoutSession'] as const) {
      await sendOperationalAlertEvent({
        kind: `page_request_refused.${request}`,
        count: 1,
        sharedCooldown: 'held',
        window,
      });
    }

    expect(
      sentEvents().map(({ message, fingerprint }) => ({
        message,
        fingerprint,
      })),
    ).toEqual([
      {
        message: 'Operational alert: page_request_refused.setBookmark',
        fingerprint: [
          'operational-alert',
          'page_request_refused.setBookmark',
          window,
        ],
      },
      {
        message:
          'Operational alert: page_request_refused.createCheckoutSession',
        fingerprint: [
          'operational-alert',
          'page_request_refused.createCheckoutSession',
          window,
        ],
      },
    ]);
  });
});

// Last, since it closes the client: with Sentry off nothing can be sent.
describe('sendOperationalAlertEvent without Sentry', () => {
  it('rejects, so the loss is logged', async () => {
    await Sentry.close();

    await expect(
      sendOperationalAlertEvent({
        kind: 'renewal_notice_outcome_unknown',
        count: 1,
        sharedCooldown: 'held',
        window: '2026-10-08T00:00:00.000Z',
      }),
    ).rejects.toThrow('Sentry is not enabled');
  });
});
