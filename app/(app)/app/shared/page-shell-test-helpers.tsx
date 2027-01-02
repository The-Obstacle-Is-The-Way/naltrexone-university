import {
  type ReactNode,
  startTransition,
  use,
  useLayoutEffect,
  useState,
} from 'react';
import { NotificationProvider } from '@/components/ui/notification-provider';

type Router = {
  /** Ends when Next may send another server action. */
  lastTurn: Promise<void>;
  /** Ends the turn of the action that is being answered, if there is one. */
  endTurn?: () => void;
  waitFor: (turn: Promise<void>) => void;
  navigate: (showNextPage: () => void) => void;
};

let router: Router | null = null;

/**
 * A reply takes at least one turn of the browser. The page can render in it.
 * A message starts that turn: a test may fake the timers, and the browser makes
 * nested timers wait 4 ms each.
 */
export function nextTurn(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  return new Promise((resume) => {
    port1.onmessage = () => {
      port1.close();
      resume();
    };
    port2.postMessage(null);
  });
}

/**
 * Stands in for Next's router around a page under test. Next keeps a React
 * transition open until the last server action has been answered. Until then
 * React shows nothing that the page itself set in a transition, and reports the
 * page's own transitions as pending.
 */
function NextRouter({ children }: { children: ReactNode }) {
  const [turn, setTurn] = useState<Promise<void> | null>(null);
  useLayoutEffect(() => {
    router = {
      lastTurn: Promise.resolve(),
      waitFor: (next) => startTransition(() => setTurn(next)),
      navigate: (showNextPage) =>
        startTransition(() => {
          setTurn(null);
          showNextPage();
        }),
    };
    return () => {
      router = null;
    };
  }, []);
  if (turn) use(turn);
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

/** Sends a server action as Next does: after the one before it is answered. */
export function sendAsNextDoes<TReply>(
  action: () => Promise<TReply>,
): Promise<TReply> {
  if (!router) throw new Error('Render the page under test in PageShell');

  const next = router;
  const { promise: turn, resolve } = Promise.withResolvers<void>();
  const endTurn = () => resolve();
  const reply = next.lastTurn
    .then(() => {
      next.endTurn = endTurn;
      return nextTurn();
    })
    .then(action);
  reply.then(endTurn, endTurn);
  next.lastTurn = turn;
  next.waitFor(turn);
  return reply;
}

/**
 * Leaves the page under test as a link does. Next shows the next page in a
 * transition, and no longer waits for the server action that is being answered:
 * the requests of the next page can overtake it.
 */
export function navigateAsNextDoes(showNextPage: () => void): void {
  if (!router) throw new Error('Render the page under test in PageShell');
  router.endTurn?.();
  router.navigate(showNextPage);
}
