import { expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { PageShell, sendAsNextDoes } from '../page-shell-test-helpers';
import {
  type RunInForeground,
  useForegroundRequests,
} from './use-foreground-requests';

async function openPage() {
  let run: RunInForeground | undefined;
  function Page() {
    const { isPending, runInForeground } = useForegroundRequests();
    run = runInForeground;
    return <p>{isPending ? 'Busy' : 'Free'}</p>;
  }
  const screen = await render(<Page />, { wrapper: PageShell });
  if (!run) throw new Error('The page did not render');
  return {
    runInForeground: run,
    busy: screen.getByText('Busy'),
    free: screen.getByText('Free'),
  };
}

it('is pending until the last of its requests has ended', async () => {
  const { runInForeground, busy, free } = await openPage();
  await expect.element(free).toBeVisible();
  const first = createDeferred<string>();
  const second = createDeferred<string>();

  const results = [first, second].map(({ promise }) =>
    runInForeground(() => promise),
  );
  await expect.element(busy).toBeVisible();
  second.resolve('two');
  await expect(results[1]).resolves.toBe('two');
  await expect.element(busy).toBeVisible();

  first.resolve('one');
  await expect.element(free).toBeVisible();
});

it('is no longer pending after a request that failed', async () => {
  const { runInForeground, free } = await openPage();

  await expect(
    runInForeground(() => Promise.reject(new Error('No reply'))),
  ).rejects.toThrow('No reply');

  await expect.element(free).toBeVisible();
});

it('does not wait for a server action that runs in the background', async () => {
  const { runInForeground, free } = await openPage();

  await runInForeground(async () => {
    void sendAsNextDoes(() => new Promise(() => undefined));
  });

  await expect.element(free).toBeVisible();
});
