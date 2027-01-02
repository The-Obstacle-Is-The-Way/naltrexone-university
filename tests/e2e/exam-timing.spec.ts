import { expect, type Page, type Request, type Route } from '@playwright/test';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import { selectChoiceByLabel } from './helpers/question';
import { runE2EUserStateReset } from './helpers/reset-e2e-user-state';
import { readServerActionNames } from './helpers/server-actions';
import { startSession } from './helpers/session';
import { ensureSubscribed } from './helpers/subscription';

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

const EXAM_SECONDS = 72;
const CLOCK_SKEW_MS = 20_000;
const TIMING_ACTION = 'getPracticeSessionTiming';
const DRAFT_SAVE_ACTION = 'saveExamDraftAnswer';
// Quiet time before the return: CI's bursts of reported action aborts on a
// new session ended within 600 ms (BUG-337); their causes remain unproven.
const QUIET_MS = 1_000;
const SLEPT_MS = 60_000;

/** The seconds in a countdown such as "4:59". */
function seconds(value: string | null): number {
  const match = /^(\d+):(\d{2})$/.exec(value ?? '');
  if (!match) throw new Error('Expected a minute-and-second countdown');
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Follows a page's server actions, so a test can wait until they are done. */
function followServerActions(page: Page) {
  // A server action posts to the page that calls it, with a Next-Action ID
  // that Next.js salts per build; the build's manifest names it.
  const actionNames = readServerActionNames();
  expect([...actionNames.values()]).toContain(TIMING_ACTION);
  const nameOf = (request: Request) => {
    const id = request.headers()['next-action'] ?? 'no action';
    return actionNames.get(id) ?? id;
  };
  // Every server action carries a Next-Action header. The test matches on it,
  // not on page.url(): a soft navigation updates page.url() after the new
  // page's first requests have started.
  const isServerAction = (request: Request) =>
    request.method() === 'POST' &&
    request.headers()['next-action'] !== undefined;
  const isTimingRequest = (request: Request) =>
    isServerAction(request) && nameOf(request) === TIMING_ACTION;
  const isDraftSave = (request: Request) =>
    isServerAction(request) && nameOf(request) === DRAFT_SAVE_ACTION;
  // This tracks the page's server actions in flight, when the last
  // session-page action settled, and how many timing reads settled. Server
  // actions post to the page that calls them. Only the session page's own
  // actions keep it busy: a starter-page action has been seen in flight more
  // than 5 seconds after the session page loaded (BUG-337).
  let sessionPath: string | undefined;
  const onSessionPage = (request: Request) =>
    new URL(request.url()).pathname === sessionPath;
  const inFlight = new Set<Request>();
  let lastActionSettledAt = Date.now();
  let timingReadsSettled = 0;
  let timingReadsSucceeded = 0;
  const settle = (request: Request) => {
    if (!inFlight.delete(request)) return false;
    if (onSessionPage(request)) lastActionSettledAt = Date.now();
    return true;
  };
  // An action is tracked by the first request of its redirect chain: a 307
  // from Clerk's middleware finishes the first request and starts another,
  // and the action settles only when the chain's last request does.
  const rootOf = (request: Request) => {
    let root = request;
    for (let from = root.redirectedFrom(); from; from = from.redirectedFrom())
      root = from;
    return root;
  };
  // The listeners below run unawaited; a lookup that rejects because the
  // context has closed must not surface as an unhandled rejection.
  const responseOf = (request: Request) => request.response().catch(() => null);
  const isRedirect = async (request: Request) => {
    const status = (await responseOf(request))?.status() ?? 0;
    return status >= 300 && status < 400;
  };
  /** True when the request settled a timing read. */
  const settleAction = (request: Request) => {
    const root = rootOf(request);
    if (!settle(root) || nameOf(root) !== TIMING_ACTION) return false;
    timingReadsSettled += 1;
    return true;
  };
  page.on('request', (request) => {
    const root = rootOf(request);
    if (isServerAction(root)) inFlight.add(root);
  });
  page.on('requestfinished', async (request) => {
    if (await isRedirect(request)) return;
    if (settleAction(request) && (await responseOf(request))?.ok())
      timingReadsSucceeded += 1;
  });
  page.on('requestfailed', (request) => {
    settleAction(request);
  });
  return {
    nameOf,
    isServerAction,
    isTimingRequest,
    isDraftSave,
    isRedirect,
    rootOf,
    inFlight,
    timingReadsSucceeded: () => timingReadsSucceeded,
    /** Call this once the session page is open. */
    sessionOpened() {
      sessionPath = new URL(page.url()).pathname;
      lastActionSettledAt = Date.now();
    },
    /** Waits for the read from when the exam opened, and for a quiet page. */
    async expectQuiet() {
      // On a timeout, the poll's last value names what kept the page busy.
      const pageState = () => {
        const busy = [...inFlight].filter(onSessionPage).map(nameOf);
        return timingReadsSettled > 0 &&
          busy.length === 0 &&
          Date.now() - lastActionSettledAt >= QUIET_MS
          ? 'quiet'
          : `timing reads settled: ${timingReadsSettled}; in flight: ${busy.join(', ') || 'none'}`;
      };
      await expect
        .poll(pageState, {
          message:
            'An activation timing read settles, and no server action is in flight for QUIET_MS',
        })
        .toBe('quiet');
    },
  };
}

test('a fast browser clock and a stuck request preserve the answer until server exam expiry', async ({
  page,
}) => {
  // One real question lasts 72 seconds. A long multi-step flow (the guide's
  // 180_000 tier): sign-in, the full exam, its expiry and finalization.
  test.setTimeout(180_000);
  await runE2EUserStateReset();
  await signInWithClerkPassword(page);
  await ensureSubscribed(page);
  const actions = followServerActions(page);
  // Every action that fails on the practice pages is logged by name as BUG-337
  // evidence.
  page.on('requestfailed', (request) => {
    const root = actions.rootOf(request);
    if (
      actions.isServerAction(root) &&
      new URL(root.url()).pathname.startsWith('/app/practice')
    )
      console.warn(
        `BUG-337 evidence: ${actions.nameOf(root)} failed on a practice page: ${request.failure()?.errorText}`,
      );
  });

  // Playwright's clock replaces the page's Date and performance.now. Setting
  // it before the session page loads keeps both continuous on that page, 20
  // seconds fast, as on a machine whose clock runs ahead; a change mid-page
  // would restart performance.now.
  // Playwright installs that clock at 1970 and sets its time a moment later. A
  // cookie Clerk JS rewrites in between gets a 1971 expiry, so the browser
  // deletes it and the next request is signed out. A blank page runs no Clerk JS.
  await page.goto('about:blank');
  await page.clock.setSystemTime(Date.now() + CLOCK_SKEW_MS);
  await startSession(page, 'exam', 1);
  actions.sessionOpened();
  await selectChoiceByLabel(page, 'A');

  const timer = page.getByRole('timer', { name: 'Exam time remaining' });
  const remaining = timer.locator('[aria-hidden="true"]');
  // A countdown from the browser's clock would start 20 seconds short.
  const before = seconds(await remaining.textContent());
  expect(before).toBeGreaterThan(EXAM_SECONDS - CLOCK_SKEW_MS / 1_000);

  // A return to the tab refreshes timing through the real server action and
  // must keep both the server countdown and the selection. The test signals
  // the return with visibilitychange, which the timer also handles, not a
  // window focus: on Clerk's development instance a focus also touches the
  // session, and its cookie rewrites can abort a concurrent request (BUG-333,
  // BUG-337). The return is signaled once an activation read has settled
  // and no server action has been in flight for QUIET_MS. The return's read is
  // a timing read still in flight, which the timer would reuse, or else the
  // next one, followed through any redirect to its last request's
  // requestfinished or requestfailed: a response can arrive before its
  // request is aborted. A read that finishes must succeed.
  // A single failed read, at activation or on the return, doesn't fail the
  // test: the timer keeps its last server sample. Timing reads were reported
  // aborted in 3 of 36 local runs on 2026-10-20 and 21 (BUG-337). Chromium
  // before 157, bundled until Playwright 1.65.0, reports some server-action
  // responses aborted after the page has read all of them (BUG-376), which
  // can explain those runs; a Clerk session touch can still abort a request
  // for real (BUG-333). Each failed read is logged above as evidence. A timing
  // action that never works does fail the test: the return must start a
  // timing read, and at least one timing read in the session must succeed.
  // Both reads failed in one of those runs, which also failed an unrelated
  // test. The manifest name identifies the request, so the test does not
  // read its body: this Chromium defect can discard a misreported
  // response's body ("No data found for resource"), and the controller's
  // timing tests cover the payload.
  // CI reported bursts of action aborts lasting under a second (BUG-337);
  // BUG-376 can explain them, but their causes were not captured. Keep the
  // existing readiness boundary between activation and return while upgrading
  // the browser.
  await actions.expectQuiet();
  let returnRoot = [...actions.inFlight].find(actions.isTimingRequest);
  const returnRead = new Promise<Request>((resolve) => {
    page.on('request', (request) => {
      const root = actions.rootOf(request);
      if (!returnRoot && actions.isTimingRequest(root)) returnRoot = root;
    });
    page.on('requestfinished', async (request) => {
      if (
        actions.rootOf(request) === returnRoot &&
        !(await actions.isRedirect(request))
      )
        resolve(request);
    });
    page.on('requestfailed', (request) => {
      if (actions.rootOf(request) === returnRoot) resolve(request);
    });
  });
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
  await expect
    .poll(() => returnRoot !== undefined, {
      message: 'The return starts a timing read',
    })
    .toBe(true);
  const read = await returnRead;
  if (read.failure() === null) expect((await read.response())?.ok()).toBe(true);
  await expect
    .poll(() => actions.timingReadsSucceeded(), {
      message: 'At least one timing read in the session succeeds',
    })
    .toBeGreaterThan(0);
  await expect(timer).toBeVisible();
  expect(before - seconds(await remaining.textContent())).toBeLessThan(10);
  await expect(page.getByRole('radio').first()).toBeChecked();

  // BUG-412: the next return's timing read never gets an answer. Next sends a
  // page's server actions one at a time, so the submission must not be one.
  await page.route('**/app/practice/**', async (route) => {
    if (!actions.isTimingRequest(route.request())) await route.fallback();
  });
  const stuckRead = page.waitForRequest(actions.isTimingRequest);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
  await stuckRead;

  // The summary appears only after the exam reaches the server's deadline and
  // the timer's flush finalizes it.
  await expect(
    page.getByRole('heading', { name: 'Session Summary' }),
  ).toBeVisible({ timeout: 90_000 });
  const answered = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText('Answered', { exact: true }) });
  await expect(answered).toHaveText('Answered1');
});

// BUG-407. The browser tests cover the cases. This checks that a clock read
// which finds no network fails in the real app too, so the page can ask again.
test('the exam clock corrects itself after a sleep, once the network is back', async ({
  page,
}) => {
  // A signed-in flow with a seeded subscription (the guide's 120_000 tier).
  test.setTimeout(120_000);
  await runE2EUserStateReset();
  await signInWithClerkPassword(page);
  await ensureSubscribed(page);
  const actions = followServerActions(page);
  await startSession(page, 'exam', 5);
  actions.sessionOpened();
  // The clock also asks for the time as the exam opens. An answer that arrives
  // after the sleep would correct it at once.
  await actions.expectQuiet();
  const remaining = page
    .getByRole('timer', { name: 'Exam time remaining' })
    .locator('[aria-hidden="true"]');
  const shown = async () => seconds(await remaining.textContent());
  const before = await shown();

  // Only the clock reads lose the network, so Clerk's requests cannot decide
  // the result. Like a sleep, this leaves performance.now behind.
  let lostReads = 0;
  const loseClockReads = (route: Route) => {
    if (!actions.isTimingRequest(route.request())) return route.fallback();
    lostReads += 1;
    return route.abort('internetdisconnected');
  };
  await page.route('**/app/practice/**', loseClockReads);
  await page.evaluate((sleptMs) => {
    const now = performance.now.bind(performance);
    performance.now = () => now() - sleptMs;
  }, SLEPT_MS);
  await expect.poll(shown).toBeGreaterThan(before);

  // The page asks at most every 5 seconds, so two lost reads take about 10.
  await expect.poll(() => lostReads, { timeout: 20_000 }).toBeGreaterThan(1);
  await page.unroute('**/app/practice/**', loseClockReads);
  // The next try, up to 5 seconds later, succeeds.
  await expect.poll(shown, { timeout: 15_000 }).toBeLessThan(before);
});

/** Holds back the page's requests that match, until the returned function runs. */
async function holdRequests(
  page: Page,
  isHeld: (request: Request) => boolean,
): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/app/practice/**', async (route) => {
    if (isHeld(route.request())) await released;
    await route.fallback();
  });
  return release;
}

// BUG-417. The browser tests cover the cases, with PageShell in the place of
// Next's router. The two tests below check in the real app what those cases
// rest on: Next sends a server action only after the one before it has been
// answered. A link does not wait for one, and ends that order.
test('a slow clock read holds up the next request of an exam, not its choices', async ({
  page,
}) => {
  // A signed-in flow with a seeded subscription (the guide's 120_000 tier).
  test.setTimeout(120_000);
  await runE2EUserStateReset();
  await signInWithClerkPassword(page);
  await ensureSubscribed(page);
  const actions = followServerActions(page);
  const order: string[] = [];
  page.on('request', (request) => {
    if (actions.isDraftSave(request)) order.push('the answer is sent');
  });
  const answerClockRead = await holdRequests(page, actions.isTimingRequest);
  const clockRead = page.waitForRequest(actions.isTimingRequest);
  await startSession(page, 'exam', 5);
  await clockRead;

  await expect(page.getByRole('radio').first()).toBeEnabled();
  await selectChoiceByLabel(page, 'A');
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await expect(next).toBeDisabled();
  // A request that did not wait would have left by the next frame.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  order.push('the clock read is answered');
  answerClockRead();

  await expect(page.getByText(/^Question 2 of 5/)).toBeVisible();
  expect(order).toEqual(['the clock read is answered', 'the answer is sent']);
});

test('a slow save does not keep the learner in an exam', async ({ page }) => {
  // A signed-in flow with a seeded subscription (the guide's 120_000 tier).
  test.setTimeout(120_000);
  await runE2EUserStateReset();
  await signInWithClerkPassword(page);
  await ensureSubscribed(page);
  const actions = followServerActions(page);
  const answerSave = await holdRequests(page, actions.isDraftSave);
  await startSession(page, 'exam', 5);
  await selectChoiceByLabel(page, 'A');
  const save = page.waitForRequest(actions.isDraftSave);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await save;

  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();

  await expect(page).toHaveURL('/app/dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  const overtakesTheSave = page.waitForRequest(
    (request) =>
      actions.isServerAction(request) && !actions.isDraftSave(request),
  );
  await page.getByRole('link', { name: 'Practice', exact: true }).click();
  await expect(page).toHaveURL('/app/practice');
  await overtakesTheSave;
  answerSave();
});
