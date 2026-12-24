// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { findHeadingByText, parseHtml } from '@/tests/shared/dom-helpers';

vi.mock('server-only', () => ({}));

vi.mock('next/link', () => ({
  default: (props: Record<string, unknown>) => <a {...props} />,
}));

let PrivacyPage: typeof import('./page').default;
let renderPrivacyPage: typeof import('./privacy-page-renderer').renderPrivacyPage;
let privacyContent: typeof import('./privacy-content').privacyContent;

beforeAll(async () => {
  [{ default: PrivacyPage }, { renderPrivacyPage }, { privacyContent }] =
    await Promise.all([
      import('./page'),
      import('./privacy-page-renderer'),
      import('./privacy-content'),
    ]);
});

function publicPrivacyMarkdown(): string {
  const source = readFileSync('docs/policies/legal/privacy-policy.md', 'utf8');
  const publicSection = source
    .split('## Privacy Policy\n\n')[1]
    ?.split('\n---\n\n## Provenance and adversarial verification')[0];
  const body = publicSection?.replace(
    /^\*\*Last updated: December 23, 2026\*\*\n\n/,
    '',
  );

  if (!body) {
    throw new Error('Expected published Privacy Policy section');
  }

  return body.trim();
}

describe('PrivacyPage', () => {
  it('distinguishes the revised copy from the verified production baseline', () => {
    const source = readFileSync(
      'docs/policies/legal/privacy-policy.md',
      'utf8',
    );

    expect(source).toContain(
      '**2026-12-23 revision: production-verified the same day.**',
    );
    expect(source).toContain(
      '**2026-09-16 revision: production-verified 2026-09-17.**',
    );
    expect(source).toContain(
      '#2026-09-17-revised-privacy-production-verification',
    );
    expect(source).toContain(
      'https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/pull/760#issuecomment-5227563312',
    );
  });

  it('keeps the typed page content verbatim with the committed public copy', () => {
    expect(privacyContent.title).toBe('Privacy Policy');
    expect(privacyContent.effectiveDate).toBe('December 23, 2026');
    expect(privacyContent.bodyMarkdown).toBe(publicPrivacyMarkdown());
  });

  it('renders mandatory clauses and every selected direct provider', async () => {
    const html = renderToStaticMarkup(
      await renderPrivacyPage({ authNavSlot: <div>Auth</div> }),
    );
    const doc = parseHtml(html);
    const text = doc.body.textContent ?? '';

    expect(
      findHeadingByText(doc, 'Privacy Policy', { level: 1 }),
    ).not.toBeNull();
    expect(text).toContain('We do not sell personal information');
    expect(text).toContain(
      'We do not sell personal information, share it for cross-context behavioural advertising, use advertising trackers, or use session replay.',
    );
    expect(text).toContain('support@addictionboards.com');
    for (const provider of [
      'Clerk',
      'Stripe',
      'Neon',
      'Vercel',
      'Sentry',
      'ImprovMX',
      'Google Workspace',
      'Resend',
      'Apple',
      'Bitwarden',
    ]) {
      expect(text).toContain(provider);
    }
    expect(text).toContain('Twenty-four hours is not a guaranteed maximum');
    expect(text).toContain('Sentry session replay is disabled');
    expect(text).toContain('Renewal-consent evidence');
    expect(text).toContain(
      'later of three years after consent or one year after subscription termination',
    );
    expect(text).toContain(
      'Cleanup is webhook-triggered, bounded, and best effort, so an eligible record may remain longer',
    );
    expect(text).toContain(
      'local user reference cleared and the pseudonymous consumer reference retained',
    );
    expect(text).toContain(
      'Sending subscription acknowledgments and renewal notices',
    );
    expect(text).toContain(
      'Renewal acknowledgment and notice delivery records',
    );
    expect(text).toContain(
      'Recipient and message payloads remain immutable across retries; delivery status, provider-event data, and retry metadata are retained and may change',
    );
    expect(text).not.toContain('change-notice contents');
    expect(text).not.toContain('change identifiers');
    expect(text).toContain(
      'Scheduled-notice rows currently have no automatic terminal deletion policy',
    );
    expect(text).toContain(
      'renewal-consent, related acknowledgment-delivery, or scheduled-notice delivery records',
    );
    expect(text).toContain(
      'We use Vercel Web Analytics on four public pages: home, pricing, Terms of Service, and Privacy Policy.',
    );
    expect(text).toContain(
      'We do not collect these statistics on sign-in, sign-up, checkout, or question-bank pages, and we do not use them to follow you across other sites or for advertising.',
    );
    expect(text).toContain('Vercel Web Analytics does not use cookies');
    expect(text).toContain(
      'Page-view statistics are available to us for up to 12 months on the current plan',
    );
    expect(text).not.toContain(
      'does not currently include Vercel Web Analytics',
    );
    expect(text).not.toContain('Provenance and adversarial verification');
    expect(text).not.toContain('OWNER TO IDENTIFY');
    expect(doc.querySelectorAll('code')).toHaveLength(0);
  });

  it('delegates the route default export to the privacy renderer', async () => {
    // Element-tree equality (not just "resolves defined") so the route cannot
    // silently swap in a different renderer. It does NOT cover a content-module
    // swap — both operands call the same renderer, which is where the content
    // module is imported; the verbatim-mirror and mandatory-clause tests above
    // are what pin the content.
    expect(await PrivacyPage()).toEqual(await renderPrivacyPage());
  });
});
