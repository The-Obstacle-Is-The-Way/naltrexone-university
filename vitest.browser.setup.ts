import type { ReactNode } from 'react';
import { createElement } from 'react';
import { vi } from 'vitest';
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

// A server action cannot run in a browser. A page test gives each one that its
// page calls a reply, or connects the page to the in-memory server in
// app/(app)/app/shared/in-memory-server-test-helpers.ts. They are replaced here
// because a mock must come before any file that imports the action.
vi.mock('@/src/adapters/controllers/bookmark-actions', { spy: true });
vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-feedback-actions', { spy: true });
vi.mock('@/src/adapters/controllers/question-view-actions', { spy: true });
vi.mock('@/src/adapters/controllers/tag-actions', { spy: true });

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
