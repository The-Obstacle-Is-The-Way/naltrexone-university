import type { ReactNode } from 'react';
import { createElement } from 'react';
import { afterEach, vi } from 'vitest';
import 'vitest-browser-react';

type BrowserProcess = {
  env?: Record<string, string | undefined>;
} & Record<string, unknown>;

const browserGlobal = globalThis as typeof globalThis & {
  process?: BrowserProcess;
};

browserGlobal.process = {
  ...browserGlobal.process,
  env: {
    ...browserGlobal.process?.env,
    NODE_ENV: 'test',
  },
};

vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
  }) => createElement('a', { href, ...props }, children),
}));

// A server action cannot run in a browser. A page test connects its page to the
// in-memory server in app/(app)/app/shared/in-memory-server-test-helpers.ts, or
// makes up a reply to each action that the page calls. The actions are replaced
// here because a mock must come before any file that imports them.
vi.mock('@/src/adapters/controllers/bookmark-actions', { spy: true });
vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-feedback-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-view-actions', { spy: true });
vi.mock('@/src/adapters/controllers/tag-actions', { spy: true });
// The one request that is not a server action. Its own code still runs.
vi.mock('@/app/(app)/app/shared/exam-submission', { spy: true });

// A reply that a test makes up accepts anything the page sends, so the server's
// own input check sees every request too. vitest.browser.config.mts runs this
// before a test file's own cleanup, which forgets the requests.
afterEach(async () => {
  // Not a static import: this code reads the process that is set above.
  const { failOnRefusedPageRequests } = await import(
    '@/tests/shared/refused-page-requests'
  );
  await failOnRefusedPageRequests();
});

const VITEST_MOTION_STYLE_ID = 'vitest-motion-style';

const existingMotionStyle = document.getElementById(VITEST_MOTION_STYLE_ID);
if (existingMotionStyle && !(existingMotionStyle instanceof HTMLStyleElement)) {
  existingMotionStyle.remove();
}

const motionStyle =
  existingMotionStyle instanceof HTMLStyleElement
    ? existingMotionStyle
    : document.createElement('style');

motionStyle.id = VITEST_MOTION_STYLE_ID;
motionStyle.textContent = `
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
  }
`;

if (!motionStyle.isConnected) {
  document.head.appendChild(motionStyle);
}
