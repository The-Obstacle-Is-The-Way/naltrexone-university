import { describe, expect, it } from 'vitest';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import {
  checkPreviewLogin,
  type SignedOutAnswer,
  SignedOutReadUnanswered,
} from './preview-login-check';

// DEBT-542: every preview shares one database, which holds the real question
// bank, and only Vercel's login keeps a stranger out. The renewal job asks
// the `dev` alias for its health route signed out, and only the login passes.
const ORIGIN = 'https://naltrexone-university-git-dev-team-slug.vercel.app';
const LOGIN = {
  status: 302,
  location:
    'https://vercel.com/sso-api?url=https%3A%2F%2Fexample.vercel.app%2Fapi%2Fhealth&nonce=n',
};

function setup(
  answer: () => Promise<SignedOutAnswer>,
  configured: { origin: string | undefined } = { origin: ORIGIN },
) {
  const { origin } = configured;
  const alerts = new FakeOperationalAlerts();
  const logger = new FakeLogger();
  const requested: string[] = [];
  return {
    alerts,
    logger,
    requested,
    deps: {
      origin,
      reader: {
        read: async (url: URL) => {
          requested.push(url.href);
          return answer();
        },
      },
      alerts,
      logger,
    },
  };
}

describe('checkPreviewLogin', () => {
  it("raises nothing when the dev alias answers with Vercel's login, and logs it", async () => {
    const { deps, alerts, logger, requested } = setup(async () => LOGIN);

    await expect(checkPreviewLogin(deps)).resolves.toBe('login');

    expect(requested).toEqual([`${ORIGIN}/api/health`]);
    expect(alerts.raised).toEqual([]);
    // A cron run's response cannot be read in production, so its log is the
    // only proof the check ran.
    expect(logger.infoCalls).toEqual([
      { context: { outcome: 'login' }, msg: 'Preview login check' },
    ]);
  });

  it.each([
    ['a 200, the preview open', { status: 200, location: null }],
    ['a 500', { status: 500, location: null }],
    ["a 307 to the login's address", { ...LOGIN, status: 307 }],
    [
      'a 302 to another host',
      { status: 302, location: 'https://example.com/sso-api?url=x' },
    ],
    [
      'a 302 to another vercel.com page',
      { status: 302, location: 'https://vercel.com/login?next=x' },
    ],
    [
      'a 302 to a vercel.com path that only starts /sso-api',
      { status: 302, location: 'https://vercel.com/sso-api-other?url=x' },
    ],
    [
      'a 302 to the login without a query',
      { status: 302, location: 'https://vercel.com/sso-api' },
    ],
    ['a 302 with no address', { status: 302, location: null }],
  ])('raises the alert for %s', async (_case, answer) => {
    const { deps, alerts, logger } = setup(async () => answer);

    await expect(checkPreviewLogin(deps)).resolves.toBe('not_login');

    expect(alerts.raised).toEqual([
      { kind: 'preview_login_unconfirmed', count: 1 },
    ]);
    expect(logger.errorCalls).toHaveLength(1);
    expect(logger.errorCalls[0]?.context).toMatchObject({
      outcome: 'not_login',
      status: answer.status,
    });
  });

  // The login's address carries a nonce; the log keeps only where it led.
  it('logs where another answer redirected, without its query', async () => {
    const { deps, logger } = setup(async () => ({
      status: 302,
      location: 'https://vercel.com/login?next=secret-ish',
    }));

    await checkPreviewLogin(deps);

    expect(logger.errorCalls[0]?.context).toEqual({
      outcome: 'not_login',
      status: 302,
      redirectsTo: 'https://vercel.com/login',
    });
  });

  // A redirect to the alias's exact origin, absolute or relative, is logged
  // by its path alone, so the configured address stays out of the log.
  it.each([
    ['an absolute address on the alias', `${ORIGIN}/sign-in?next=x`],
    ['a relative address', '/sign-in?next=x'],
  ])('logs a redirect to %s by its path alone', async (_shape, location) => {
    const { deps, logger } = setup(async () => ({ status: 307, location }));

    await checkPreviewLogin(deps);

    expect(logger.errorCalls[0]?.context).toEqual({
      outcome: 'not_login',
      status: 307,
      redirectsTo: '/sign-in',
    });
  });

  // Only the exact origin is shortened: another port on the alias's host is
  // another origin, and is logged with it.
  it("logs a redirect to another port on the alias's host with its origin", async () => {
    const { deps, logger } = setup(async () => ({
      status: 302,
      location: `${ORIGIN}:8443/sign-in?next=x`,
    }));

    await checkPreviewLogin(deps);

    expect(logger.errorCalls[0]?.context).toMatchObject({
      redirectsTo: `${ORIGIN}:8443/sign-in`,
    });
  });

  it('logs a redirect address that does not parse as unparseable', async () => {
    const { deps, logger } = setup(async () => ({
      status: 302,
      location: 'http://[::1',
    }));

    await expect(checkPreviewLogin(deps)).resolves.toBe('not_login');

    expect(logger.errorCalls[0]?.context).toMatchObject({
      redirectsTo: 'unparseable',
    });
  });

  it.each([
    ['unset', undefined, 'unset'],
    ['empty', '', 'unset'],
    ['not an address', 'naltrexone-university-git-dev-x', 'malformed'],
    ['the public site', 'https://addictionboards.com', 'malformed'],
    [
      'another branch alias',
      'https://naltrexone-university-git-main-team-slug.vercel.app',
      'malformed',
    ],
    [
      'plain HTTP',
      'http://naltrexone-university-git-dev-team-slug.vercel.app',
      'malformed',
    ],
    ['an address with a path', `${ORIGIN}/api/health`, 'malformed'],
    ['an address with a query', `${ORIGIN}/?x=1`, 'malformed'],
    [
      'an address with credentials',
      'https://user:pass@naltrexone-university-git-dev-team-slug.vercel.app',
      'malformed',
    ],
    [
      'a host that only ends like the alias',
      'https://naltrexone-university-git-dev-x.vercel.app.example.com',
      'malformed',
    ],
  ])(
    'raises the alert without a request for an address %s',
    async (_case, origin, reason) => {
      const { deps, alerts, logger, requested } = setup(async () => LOGIN, {
        origin,
      });

      await expect(checkPreviewLogin(deps)).resolves.toBe('misconfigured');

      expect(requested).toEqual([]);
      expect(alerts.raised).toEqual([
        { kind: 'preview_login_unconfirmed', count: 1 },
      ]);
      // The address itself is never logged.
      expect(logger.errorCalls).toEqual([
        {
          context: { outcome: 'misconfigured', reason },
          msg: 'Preview login check',
        },
      ]);
    },
  );

  it('accepts the alias address with a trailing slash', async () => {
    const { deps, requested } = setup(async () => LOGIN, {
      origin: `${ORIGIN}/`,
    });

    await expect(checkPreviewLogin(deps)).resolves.toBe('login');
    expect(requested).toEqual([`${ORIGIN}/api/health`]);
  });

  // A preview unreachable for days is the one silent case, as a GitHub
  // outage is for the scheduled-checks check.
  it('logs a request that got no answer, and raises nothing', async () => {
    const { deps, alerts, logger } = setup(async () => {
      throw new SignedOutReadUnanswered();
    });

    await expect(checkPreviewLogin(deps)).resolves.toBe('unanswered');

    expect(alerts.raised).toEqual([]);
    expect(logger.warnCalls).toHaveLength(1);
    expect(logger.warnCalls[0]).toMatchObject({
      context: { outcome: 'unanswered' },
      msg: 'Preview login check',
    });
  });

  // Only a timeout or a network failure is silent. A reader that fails any
  // other way is a broken check, which would otherwise pass unseen forever.
  it('raises the alert when the read fails for another reason, and never rejects', async () => {
    const { deps, alerts, logger } = setup(async () => {
      throw new TypeError('unexpected');
    });

    await expect(checkPreviewLogin(deps)).resolves.toBe('failed');

    expect(alerts.raised).toEqual([
      { kind: 'preview_login_unconfirmed', count: 1 },
    ]);
    expect(logger.warnCalls).toEqual([]);
    expect(logger.errorCalls).toHaveLength(1);
    expect(logger.errorCalls[0]).toMatchObject({
      context: { outcome: 'failed', error: { name: 'TypeError' } },
      msg: 'Preview login check',
    });
  });
});
