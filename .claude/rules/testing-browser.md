---
paths:
  - "**/*.browser.spec.tsx"
---

# Browser Mode Testing (vitest-browser-react)

## When to use Browser Mode

Use `*.browser.spec.tsx` for:
- Hooks with async state transitions (`useEffect`, `useState` after `await`)
- Interactive UI testing (clicks, forms, user events)
- Any test that needs real DOM behavior (not jsdom simulation)

Run with: `pnpm test:browser`

## Pattern

```tsx
import { render } from 'vitest-browser-react';
import { expect, test } from 'vitest';

test('hook updates state correctly', async () => {
  function HookConsumer() {
    const output = useMyHook(props);
    return <div data-testid="status">{output.status}</div>;
  }

  const screen = await render(<HookConsumer />);
  await expect.element(screen.getByTestId('status')).toHaveTextContent('done');
});
```

## Key differences from jsdom tests

- Runs in **real Chromium** via Playwright (not jsdom)
- `expect.element()` has **built-in retry-ability**: prefer it for a locator. `expect.poll()` is right for a value no locator reaches, such as a spy's call count
- `unmount()` returns a Promise: await it, like `render()` and `rerender()`, so React's cleanup finishes and an unmount error fails this test
- `toHaveTextContent` matches the whole text exactly (Vitest 5). For a partial or RegExp match, including `.not`, use `toMatchTextContent`
- No `// @vitest-environment jsdom` directive needed
- Config: `vitest.browser.config.mts`

## The server behind a page

A server action cannot run in a browser. `vitest.browser.setup.ts` therefore replaces the action modules that the signed-in pages call (`vi.mock(path, { spy: true })`), and each test says what answers them.

**What a page sends, and what it does with the answer: use the in-memory server.** It runs the real controllers and use cases, wired as in production, over the maintained fakes. So it refuses a request for the server's own reasons.

```tsx
const server = createInMemoryServer({ user, questions: [question] });
connectPageTo(server);
const screen = await render(<QuestionPageClient slug={question.slug} />, {
  wrapper: PageShell,
});
// Use the page as a learner does, then check what is stored.
await expect(server.attempts.countByUserId(user.id)).resolves.toBe(1);
```

- Both helpers are in `app/(app)/app/shared/`: `in-memory-server-test-helpers.ts` and `page-shell-test-helpers.tsx`.
- `PageShell` stands in for Next's router. Server actions are answered one at a time, and never in the same turn of the browser. (The submission of an exam at zero is no server action, and waits for none.) That is when a page shows that it waits, and when its requests can hold each other up. To leave the page as a link does, use `navigateAsNextDoes`. From then on Next no longer waits for the request on its way, so a later one can overtake it.
- `server.hold('getBookmarkQuestionIds')` keeps this request on its way until you call the function it returns. `server.holdReply(...)` lets the server do the request at once, and keeps only the reply on its way: then the reply knows nothing of what happens meanwhile. What is still on its way when the test ends is done then, so its refusal fails the test too.
- A request that the server refuses fails the test. If the test is about a refusal, take it: `expect(server.takeRefusals()).toEqual([{ request: 'submitAnswer', code: 'NOT_FOUND' }])`. To wait for one first, poll `server.refusals`, which takes nothing.
- This server never refuses for too many requests, nor for a lapsed subscription unless the test seeds one, never undoes the first half of a change whose second half fails, and ignores the learner's status filter (Unanswered, Incorrect, Bookmarked) in every list and count.
- `app/(app)/app/learner-paths.browser.spec.tsx` carries each action of these modules, and the submission of an exam at zero, to this server. A new one needs a path there. A path proves that the server takes the request, not that the page understands the reply.
- `app/payment-forms.browser.spec.tsx` does the same for the forms that subscribe, add a card or open billing. There, look at what reaches the payment provider: `server.payments`. It gives each form its action itself, so that a page gives its form the right one is for the page's own test.

**The practice session page has a table.** `practice-session-stages-exam.browser.spec.tsx` and `practice-session-stages-tutor.browser.spec.tsx`, in the page's folder, say what the page shows after each event in each of its stages, and after each late reply. A new stage, or another request that can end a session, gets its place there.

**A reply that the test makes up** is for an error, or an order of replies, that this server cannot give: `vi.mocked(action).mockResolvedValueOnce(...)`. It accepts any request and comes at once, so it cannot show that a request works.

After every test, `tests/shared/refused-page-requests.ts` passes each request that went through a replaced action module to the server's own input check, and fails the test if the server would refuse one. It sees neither a request function that a test hands to a hook itself, nor a form, nor what a use case refuses, such as feedback that names a session its answer is not part of.

## Time

While a click or `expect.element` waits, Vitest moves a faked clock along. On a busy computer that can be more than a second. So after one, don't go on by a number of seconds: go to a time on the clock, such as the deadline, with `advanceClockTo` (`tests/test-helpers/`). Give a countdown that a click must beat at least 5 seconds.

## Stability tips

- Keep hook inputs/callback refs stable (avoid recreating objects/functions on every render)
- Unstable references cause React effects to re-trigger indefinitely
- Use `useMemo`/`useCallback` in test wrapper components if needed

## Existing browser specs

Find them with `git ls-files '*.browser.spec.tsx'`, and copy the nearest one.
