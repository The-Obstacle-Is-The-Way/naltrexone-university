import {
  type ReactNode,
  startTransition,
  use,
  useLayoutEffect,
  useState,
} from 'react';
import { NotificationProvider } from '@/components/ui/notification-provider';

type Router = {
  lastReply: Promise<void>;
  waitFor: (reply: Promise<void>) => void;
  navigate: (showNextPage: () => void) => void;
};

let router: Router | null = null;

// A test may fake the timers, but its replies must still arrive.
const { setTimeout } = globalThis;

/**
 * Stands in for Next's router around a page under test. Next keeps a React
 * transition open until the last server action has been answered. Until then
 * React shows nothing that the page itself set in a transition, and reports the
 * page's own transitions as pending.
 */
function NextRouter({ children }: { children: ReactNode }) {
  const [reply, setReply] = useState<Promise<void> | null>(null);
  useLayoutEffect(() => {
    router = {
      lastReply: Promise.resolve(),
      waitFor: (next) => startTransition(() => setReply(next)),
      navigate: (showNextPage) =>
        startTransition(() => {
          setReply(null);
          showNextPage();
        }),
    };
    return () => {
      router = null;
    };
  }, []);
  if (reply) use(reply);
  return children;
}

/** What surrounds a signed-in page: Next's router and the notices. */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <NextRouter>
      <NotificationProvider>{children}</NotificationProvider>
    </NextRouter>
  );
}

/**
 * Sends a server action as Next does: after the one before it is answered. The
 * reply takes at least one turn of the browser, in which the page can render.
 */
export function sendAsNextDoes<TReply>(
  action: () => Promise<TReply>,
): Promise<TReply> {
  if (!router) throw new Error('Render the page under test in PageShell');

  const reply = router.lastReply
    .then(() => new Promise((resolve) => setTimeout(resolve, 0)))
    .then(action);
  router.lastReply = reply.then(
    () => undefined,
    () => undefined,
  );
  router.waitFor(router.lastReply);
  return reply;
}

/**
 * Leaves the page under test as a link does. Next stops waiting for the server
 * actions that it has sent, and shows the next page in a transition.
 */
export function navigateAsNextDoes(showNextPage: () => void): void {
  if (!router) throw new Error('Render the page under test in PageShell');
  router.navigate(showNextPage);
}
