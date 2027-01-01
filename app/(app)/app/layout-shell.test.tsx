// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createTrialPaymentConsent } from '@/lib/pricing-data';
import { ROUTES } from '@/lib/routes';
import {
  findAnchorByHref,
  findButtonByText,
  findElementByText,
  findMainLandmarkById,
  isNodeBefore,
  parseHtml,
} from '@/tests/shared/dom-helpers';

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));

// The trial banner's dialog needs Next's router, which no test mounts.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const userId = crypto.randomUUID();

type AppLayoutModule = typeof import('@/app/(app)/app/layout');

let AppLayoutShell: AppLayoutModule['AppLayoutShell'];
let renderAppLayout: AppLayoutModule['renderAppLayout'];

beforeAll(async () => {
  const module = await import('@/app/(app)/app/layout');
  AppLayoutShell = module.AppLayoutShell;
  renderAppLayout = module.renderAppLayout;
});

describe('app/(app)/app/layout (shell)', () => {
  it('renders the app navigation and children', async () => {
    const html = renderToStaticMarkup(
      <AppLayoutShell
        authNav={<div>AuthNav</div>}
        mobileNav={<div>MobileNav</div>}
      >
        <div>Child content</div>
      </AppLayoutShell>,
    );
    const doc = parseHtml(html);
    const shell = doc.body.firstElementChild;
    const header = doc.querySelector('header');
    const brandLink = header
      ? findAnchorByHref(header, ROUTES.APP_DASHBOARD)
      : null;
    const main = findMainLandmarkById(doc, 'main-content');
    const expectedAppRoutes = [
      ROUTES.APP_DASHBOARD,
      ROUTES.APP_PRACTICE,
      ROUTES.APP_HISTORY,
      ROUTES.APP_BOOKMARKS,
      ROUTES.APP_BILLING,
    ];

    expect(shell).not.toBeNull();
    if (!shell) {
      throw new Error('Expected app shell root element to exist');
    }
    expect(brandLink).not.toBeNull();
    if (!brandLink) {
      throw new Error('Expected app header brand link to exist');
    }
    expect(main).not.toBeNull();
    if (!main) {
      throw new Error('Expected app main shell to exist');
    }
    const shellClassTokens = (shell.getAttribute('class') ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const brandClassTokens = (brandLink.getAttribute('class') ?? '')
      .split(/\s+/)
      .filter(Boolean);

    expect(html).toContain('Addiction Boards');
    expect(
      expectedAppRoutes.map(
        (route) => findAnchorByHref(doc, route)?.getAttribute('href') ?? null,
      ),
    ).toEqual(expectedAppRoutes);
    expect(html).toContain('AuthNav');
    expect(html).toContain('MobileNav');
    expect(html).toContain('Child content');
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(shellClassTokens).toContain('flex');
    expect(shellClassTokens).toContain('h-dvh');
    expect(shellClassTokens).toContain('min-h-screen');
    expect(shellClassTokens).toContain('flex-col');
    expect(shellClassTokens).toContain('bg-background');
    expect(shellClassTokens).not.toContain('bg-muted');
    const mainClassTokens = (main.getAttribute('class') ?? '')
      .split(/\s+/)
      .filter(Boolean);
    expect(brandClassTokens).toContain('font-heading');
    expect(brandClassTokens).toContain('font-bold');
    expect(brandClassTokens).toContain('text-base');
    expect(brandClassTokens).toContain('whitespace-nowrap');
    expect(mainClassTokens).toContain('flex');
    expect(mainClassTokens).toContain('flex-1');
    expect(mainClassTokens).toContain('flex-col');
    expect(mainClassTokens).toContain('min-h-0');
    expect(mainClassTokens).toContain('w-full');
  });

  it('keeps banner, header, and main in one flex column shell', async () => {
    const html = renderToStaticMarkup(
      <AppLayoutShell
        authNav={<div>AuthNav</div>}
        mobileNav={<div>MobileNav</div>}
        banner={<div data-testid="app-banner">Banner</div>}
      >
        <div>Child content</div>
      </AppLayoutShell>,
    );

    const doc = parseHtml(html);
    const shell = doc.body.firstElementChild;
    const main = findMainLandmarkById(doc, 'main-content');

    expect(shell).not.toBeNull();
    expect(main).not.toBeNull();
    expect(shell?.children[0]?.getAttribute('data-testid')).toBe('app-banner');
    expect(shell?.children[1]?.tagName).toBe('HEADER');
    expect(shell?.children[2]?.tagName).toBe('MAIN');
    expect(shell?.className).toContain('h-dvh');
    expect(shell?.className).toContain('flex-col');
    expect(main?.className).toContain('flex-1');
    expect(main?.className).toContain('min-h-0');
  });

  it('renders AppLayout via renderAppLayout with injected deps', async () => {
    const enforceEntitledAppUserFn = vi.fn(async () => ({
      userId,
      subscriptionStatus: 'active' as const,
      plan: 'monthly' as const,
      trialEndsAt: null,
      trialEnding: null,
    }));
    const authNavFn = vi.fn(async () => <div>AuthNav</div>);

    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn,
      authNavFn,
      mobileNav: <div>MobileNav</div>,
    });

    const html = renderToStaticMarkup(element);

    expect(enforceEntitledAppUserFn).toHaveBeenCalledTimes(1);
    expect(authNavFn).toHaveBeenCalledTimes(1);
    expect(html).toContain('AuthNav');
    expect(html).toContain('MobileNav');
    expect(html).toContain('Child content');
    expect(html).not.toContain('payment failed');
  });

  it('starts auth nav before entitlement resolves', async () => {
    type EntitledActiveUser = {
      userId: string;
      subscriptionStatus: 'active';
      plan: 'monthly';
      trialEndsAt: null;
      trialEnding: null;
    };
    let resolveEntitledAppUser:
      | ((value: EntitledActiveUser) => void)
      | undefined;
    const enforceEntitledAppUserFn = vi.fn(
      () =>
        new Promise<EntitledActiveUser>((resolve) => {
          resolveEntitledAppUser = resolve;
        }),
    );
    const authNavFn = vi.fn(async () => <div>AuthNav</div>);

    const renderPromise = renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn,
      authNavFn,
      mobileNav: <div>MobileNav</div>,
    });

    expect(enforceEntitledAppUserFn).toHaveBeenCalledTimes(1);
    expect(authNavFn).toHaveBeenCalledTimes(1);

    resolveEntitledAppUser?.({
      userId,
      subscriptionStatus: 'active',
      plan: 'monthly',
      trialEndsAt: null,
      trialEnding: null,
    });

    const element = await renderPromise;
    const html = renderToStaticMarkup(element);

    expect(html).toContain('AuthNav');
    expect(html).toContain('Child content');
  });

  it('renders payment-failed banner for pastDue subscribers', async () => {
    const enforceEntitledAppUserFn = vi.fn(async () => ({
      userId,
      subscriptionStatus: 'pastDue' as const,
      plan: 'monthly' as const,
      trialEndsAt: null,
      trialEnding: null,
    }));
    const authNavFn = vi.fn(async () => <div>AuthNav</div>);

    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn,
      authNavFn,
      mobileNav: <div>MobileNav</div>,
    });

    const html = renderToStaticMarkup(element);
    const doc = parseHtml(html);
    const billingLink = findAnchorByHref(doc, ROUTES.APP_BILLING);

    if (!billingLink) {
      throw new Error('Expected billing link to be present in past-due banner');
    }
    const banner = billingLink.parentElement;

    expect(html).toContain('Your payment failed');
    expect(html).toContain('update your billing information');
    expect(billingLink.getAttribute('href')).toBe(ROUTES.APP_BILLING);
    expect(banner?.tagName).toBe('DIV');
    expect(html).toContain('Child content');
  });

  it('renders the trial countdown banner for inTrial subscribers', async () => {
    const enforceEntitledAppUserFn = vi.fn(async () => ({
      userId,
      subscriptionStatus: 'inTrial' as const,
      plan: 'annual' as const,
      trialEndsAt: new Date('2026-02-08T00:00:00Z'),
      trialEnding: 'needsCard' as const,
    }));
    const createTrialPaymentMethodActionFn = vi.fn(async () => undefined);

    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn,
      authNavFn: vi.fn(async () => <div>AuthNav</div>),
      mobileNav: <div>MobileNav</div>,
      createTrialPaymentMethodActionFn,
      nowFn: () => new Date('2026-02-04T12:00:00Z'),
    });

    const html = renderToStaticMarkup(element);
    const doc = parseHtml(html);
    const shell = doc.body.firstElementChild;
    const banner = shell?.children[0];
    const summary = banner
      ? findElementByText(
          banner,
          'span',
          'Add a card before your trial ends to keep access.',
        )
      : null;
    const actionButton = banner
      ? findButtonByText(banner, 'Add a card to keep access')
      : null;

    expect(
      banner ? findElementByText(banner, 'span', '3 days left in trial') : null,
    ).not.toBeNull();
    expect(summary).not.toBeNull();
    expect(actionButton).not.toBeNull();
    expect(
      summary && actionButton ? isNodeBefore(summary, actionButton) : false,
    ).toBe(true);
    // DEBT-414 F03b: the terms, legal links and form live in the consent
    // dialog the button opens, not in the banner.
    expect(banner?.textContent).not.toContain(
      createTrialPaymentConsent('annual', new Date('2026-02-08T00:00:00Z'))
        .optIn,
    );
    expect(banner ? findAnchorByHref(banner, ROUTES.TERMS) : null).toBeNull();
    expect(banner?.querySelector('form')).toBeNull();
    expect(banner?.textContent).toContain('days left in trial');
    expect(shell?.children[1]?.tagName).toBe('HEADER');
    expect(html).not.toContain('Your payment failed');
    expect(html).toContain('Child content');
  });

  // BUG-308: once the add-card flow saved a card, the banner states the
  // renewal instead of asking for a card.
  it('states the renewal instead of asking for a card once one is saved', async () => {
    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn: vi.fn(async () => ({
        userId,
        subscriptionStatus: 'inTrial' as const,
        plan: 'annual' as const,
        trialEndsAt: new Date('2026-02-08T00:00:00Z'),
        trialEnding: 'renewsOnSavedCard' as const,
      })),
      authNavFn: vi.fn(async () => <div>AuthNav</div>),
      mobileNav: <div>MobileNav</div>,
      createTrialPaymentMethodActionFn: vi.fn(async () => undefined),
      nowFn: () => new Date('2026-02-04T12:00:00Z'),
    });

    const doc = parseHtml(renderToStaticMarkup(element));
    const banner = doc.body.firstElementChild?.children[0];
    const renewal = banner
      ? findElementByText(
          banner,
          'span',
          'Pro Annual renews at $199 per year on your saved card when your trial ends.',
        )
      : null;
    const billingLink = banner
      ? findAnchorByHref(banner, ROUTES.APP_BILLING)
      : null;

    expect(
      banner ? findElementByText(banner, 'span', '3 days left in trial') : null,
    ).not.toBeNull();
    expect(renewal).not.toBeNull();
    expect(billingLink?.textContent).toBe('Manage billing');
    expect(
      banner ? findButtonByText(banner, 'Add a card to keep access') : null,
    ).toBeNull();
    expect(banner?.textContent).not.toContain('Add a card');
  });

  // BUG-364 (DEBT-414 F22): a scheduled cancellation ends the trial without a
  // charge, so the banner states when access ends, not a renewal or a card.
  it('states when access ends instead of a renewal or a card once cancellation is scheduled', async () => {
    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn: vi.fn(async () => ({
        userId,
        subscriptionStatus: 'inTrial' as const,
        plan: 'annual' as const,
        trialEndsAt: new Date('2026-02-08T00:00:00Z'),
        trialEnding: 'cancellationScheduled' as const,
      })),
      authNavFn: vi.fn(async () => <div>AuthNav</div>),
      mobileNav: <div>MobileNav</div>,
      createTrialPaymentMethodActionFn: vi.fn(async () => undefined),
      nowFn: () => new Date('2026-02-04T12:00:00Z'),
    });

    const doc = parseHtml(renderToStaticMarkup(element));
    const banner = doc.body.firstElementChild?.children[0];
    const accessEnd = banner
      ? findElementByText(
          banner,
          'span',
          'Cancellation scheduled. Your access ends February 8, 2026 at 12:00 AM UTC (February 7 at 7:00 PM EST, February 7 at 4:00 PM PST).',
        )
      : null;

    expect(
      banner ? findElementByText(banner, 'span', '3 days left in trial') : null,
    ).not.toBeNull();
    expect(accessEnd).not.toBeNull();
    expect(
      banner ? findAnchorByHref(banner, ROUTES.APP_BILLING)?.textContent : null,
    ).toBe('Manage billing');
    expect(
      banner ? findButtonByText(banner, 'Add a card to keep access') : null,
    ).toBeNull();
    expect(banner?.textContent).not.toContain('renews');
    expect(banner?.textContent).not.toContain('Add a card');
  });

  it.each([
    ['the last full day', '2026-02-07T00:00:00Z', '1 day left in trial'],
    [
      'the final hours',
      '2026-02-07T21:00:00Z',
      'Less than 1 day left in trial',
    ],
  ])('names %s of a trial', async (_case, now, countdown) => {
    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn: vi.fn(async () => ({
        userId,
        subscriptionStatus: 'inTrial' as const,
        plan: 'monthly' as const,
        trialEndsAt: new Date('2026-02-08T00:00:00Z'),
        trialEnding: 'needsCard' as const,
      })),
      authNavFn: vi.fn(async () => <div>AuthNav</div>),
      mobileNav: <div>MobileNav</div>,
      createTrialPaymentMethodActionFn: vi.fn(async () => undefined),
      nowFn: () => new Date(now),
    });

    const banner = parseHtml(renderToStaticMarkup(element)).body
      .firstElementChild?.children[0];
    expect(
      banner ? findElementByText(banner, 'span', countdown) : null,
    ).not.toBeNull();
  });

  it.each([
    ['2026-02-07T23:59:00.000Z', true],
    ['2026-02-07T23:59:00.001Z', false],
  ] as const)(
    'offers a card only while setup can start at %s',
    async (now, allowed) => {
      const element = await renderAppLayout({
        children: <div>Child content</div>,
        enforceEntitledAppUserFn: async () => ({
          userId,
          subscriptionStatus: 'inTrial',
          plan: 'monthly',
          trialEndsAt: new Date('2026-02-08T00:00:00Z'),
          trialEnding: 'needsCard',
        }),
        authNavFn: async () => <div>AuthNav</div>,
        mobileNav: <div>MobileNav</div>,
        nowFn: () => new Date(now),
      });
      const { body } = parseHtml(renderToStaticMarkup(element));
      expect(Boolean(findButtonByText(body, 'Add a card to keep access'))).toBe(
        allowed,
      );
      expect(
        body.textContent?.includes(
          'It’s too late to add a card to this trial.',
        ),
      ).toBe(!allowed);
    },
  );

  it('renders no trial banner for active subscribers', async () => {
    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn: vi.fn(async () => ({
        userId,
        subscriptionStatus: 'active' as const,
        plan: 'monthly' as const,
        trialEndsAt: null,
        trialEnding: null,
      })),
      authNavFn: vi.fn(async () => <div>AuthNav</div>),
      mobileNav: <div>MobileNav</div>,
    });

    const html = renderToStaticMarkup(element);
    const doc = parseHtml(html);
    const shell = doc.body.firstElementChild;

    expect(html).not.toContain('left in trial');
    expect(html).not.toContain('Add a card to keep access');
    expect(shell?.children[0]?.tagName).toBe('HEADER');
  });

  it('renders no trial banner when inTrial has no trialEndsAt', async () => {
    const element = await renderAppLayout({
      children: <div>Child content</div>,
      enforceEntitledAppUserFn: vi.fn(async () => ({
        userId,
        subscriptionStatus: 'inTrial' as const,
        plan: 'monthly' as const,
        trialEndsAt: null,
        trialEnding: 'needsCard' as const,
      })),
      authNavFn: vi.fn(async () => <div>AuthNav</div>),
      mobileNav: <div>MobileNav</div>,
    });

    const html = renderToStaticMarkup(element);

    expect(html).not.toContain('left in trial');
    expect(html).not.toContain('Add a card to keep access');
  });

  it('renders a suspense fallback when child content suspends', async () => {
    function Suspends(): never {
      throw Promise.resolve();
    }

    const html = renderToStaticMarkup(
      <AppLayoutShell
        authNav={<div>AuthNav</div>}
        mobileNav={<div>MobileNav</div>}
      >
        <Suspends />
      </AppLayoutShell>,
    );

    expect(html).toContain('Loading app content…');
    expect(html).toContain('aria-live="polite"');
  });
});
