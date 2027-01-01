import { beforeEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { NotificationProvider } from '@/components/ui/notification-provider';
import {
  createTrialPaymentConsent,
  TRIAL_PAYMENT_DISCLOSURE_VERSION,
} from '@/lib/pricing-data';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { TrialPaymentConsentDialog } from './trial-payment-consent-dialog';

// What the dialog asks of Next's router, in order.
const { routerCalls } = vi.hoisted(() => ({ routerCalls: [] as string[] }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (href: string) => routerCalls.push(`push ${href}`),
    refresh: () => routerCalls.push('refresh'),
  }),
}));

beforeEach(() => {
  routerCalls.length = 0;
});

const MOVE_TO_BILLING = 'push /app/billing?error=trial_payment_method_failed';

const TRIAL_ENDS_AT = new Date('2027-01-02T14:07:31.000Z');

// The terms as the layout builds them on the server.
function termsFor(plan: 'monthly' | 'annual', trialEndsAt = TRIAL_ENDS_AT) {
  return {
    plan,
    consent: createTrialPaymentConsent(plan, trialEndsAt),
    disclosureVersion: TRIAL_PAYMENT_DISCLOSURE_VERSION,
    trialEndsAt: trialEndsAt.toISOString(),
  };
}

// DEBT-414 F03b: the trial add-card offer uses the same consent dialog as
// checkout, with its own separate renewal opt-in.
test.each(['monthly', 'annual'] as const)(
  'shows the %s add-card terms and opt-in before Stripe',
  async (plan) => {
    const terms = termsFor(plan);
    const screen = await render(
      <TrialPaymentConsentDialog
        shownTo="user-1"
        terms={terms}
        createTrialPaymentMethodActionFn={vi.fn(async () => undefined)}
      />,
    );

    await screen
      .getByRole('button', { name: 'Add a card to keep access' })
      .click();

    const dialog = screen.getByRole('dialog');
    await expect.element(dialog).toBeVisible();
    for (const { value } of terms.consent.rows) {
      await expect
        .element(dialog.getByText(value, { exact: true }))
        .toBeVisible();
    }
    await expect
      .element(
        dialog.getByRole('checkbox', {
          name: terms.consent.optIn,
        }),
      )
      .not.toBeChecked();
  },
);

test('does not open Stripe until the renewal opt-in is checked, then posts the displayed terms', async () => {
  const submit = vi.fn(async (_formData: FormData) => undefined);
  const screen = await render(
    <TrialPaymentConsentDialog
      shownTo="user-1"
      terms={termsFor('monthly')}
      createTrialPaymentMethodActionFn={submit}
    />,
  );
  await screen
    .getByRole('button', { name: 'Add a card to keep access' })
    .click();
  const dialog = screen.getByRole('dialog');
  const optIn = dialog.getByRole('checkbox');

  await dialog.getByRole('button', { name: 'Add a card', exact: true }).click();

  expect((optIn.element() as HTMLInputElement).validity.valueMissing).toBe(
    true,
  );
  expect(submit).not.toHaveBeenCalled();
  await optIn.click();
  await dialog.getByRole('button', { name: 'Add a card', exact: true }).click();
  await expect.poll(() => submit.mock.calls.length).toBe(1);
  const posted = submit.mock.calls[0]?.[0];
  expect(posted?.get('shownTo')).toBe('user-1');
  expect(posted?.get('plan')).toBe('monthly');
  expect(posted?.get('renewalOptIn')).toBe('yes');
  expect(posted?.get('disclosureVersion')).toBe(
    TRIAL_PAYMENT_DISCLOSURE_VERSION,
  );
  // DEBT-414 F19b: the server compares this with the trial's current end.
  expect(posted?.get('trialEndsAt')).toBe('2027-01-02T14:07:31.000Z');
  expect(posted?.get('idempotencyKey')).toMatch(/^[0-9a-f-]{36}$/);
});

// A redirect from the action would build every signed-in page again, and drop
// what the learner had not saved there. So the dialog moves to Billing itself.
// The refresh comes after the move. Asked for by the action, it raced the move
// on a page from an older release, and the message in Billing could be lost.
test('closes, opens Billing and asks for the current banner when the server refuses the card', async () => {
  const screen = await render(
    <TrialPaymentConsentDialog
      shownTo="user-1"
      terms={termsFor('monthly')}
      createTrialPaymentMethodActionFn={async () => ({ refused: true })}
    />,
  );
  await screen
    .getByRole('button', { name: 'Add a card to keep access' })
    .click();
  const dialog = screen.getByRole('dialog');
  await dialog.getByRole('checkbox').click();

  await dialog.getByRole('button', { name: 'Add a card', exact: true }).click();

  await expect.element(dialog).not.toBeInTheDocument();
  expect(routerCalls).toEqual([MOVE_TO_BILLING, 'refresh']);
});

// The server answers a repeated key with the reply it stored.
test('sends a new request key after a refusal', async () => {
  const submit = vi.fn(async (_formData: FormData) => ({
    refused: true as const,
  }));
  const screen = await render(
    <TrialPaymentConsentDialog
      shownTo="user-1"
      terms={termsFor('monthly')}
      createTrialPaymentMethodActionFn={submit}
    />,
  );
  const dialog = screen.getByRole('dialog');

  for (const tries of [1, 2]) {
    await screen
      .getByRole('button', { name: 'Add a card to keep access' })
      .click();
    await dialog.getByRole('checkbox').click();
    await dialog
      .getByRole('button', { name: 'Add a card', exact: true })
      .click();
    await expect.poll(() => submit.mock.calls.length).toBe(tries);
    await expect.element(dialog).not.toBeInTheDocument();
  }

  const keys = submit.mock.calls.map(([posted]) =>
    posted.get('idempotencyKey'),
  );
  expect(new Set(keys).size).toBe(2);
});

test('opens Billing even if the current banner no longer offers a card', async () => {
  const reply = createDeferred<{ refused: true }>();
  const screen = await render(
    <TrialPaymentConsentDialog
      shownTo="user-1"
      terms={termsFor('monthly')}
      createTrialPaymentMethodActionFn={() => reply.promise}
    />,
  );
  await screen
    .getByRole('button', { name: 'Add a card to keep access' })
    .click();
  const dialog = screen.getByRole('dialog');
  await dialog.getByRole('checkbox').click();
  await dialog.getByRole('button', { name: 'Add a card', exact: true }).click();

  await screen.rerender(null);
  await expect.element(dialog).not.toBeInTheDocument();
  reply.resolve({ refused: true });

  await expect.poll(() => routerCalls).toEqual([MOVE_TO_BILLING, 'refresh']);
});

test('leaves a learner who closed the dialog where they are, and says the card was not added', async () => {
  const reply = createDeferred<{ refused: true }>();
  const screen = await render(
    <NotificationProvider>
      <TrialPaymentConsentDialog
        shownTo="user-1"
        terms={termsFor('monthly')}
        createTrialPaymentMethodActionFn={() => reply.promise}
      />
    </NotificationProvider>,
  );
  await screen
    .getByRole('button', { name: 'Add a card to keep access' })
    .click();
  const dialog = screen.getByRole('dialog');
  await dialog.getByRole('checkbox').click();
  await dialog.getByRole('button', { name: 'Add a card', exact: true }).click();

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  reply.resolve({ refused: true });

  await expect
    .element(screen.getByRole('alert'))
    .toHaveTextContent("We couldn't start adding your card.");
  expect(routerCalls).toEqual(['refresh']);
});

// The second press may be on its way to Stripe.
test('a refusal of an earlier press leaves a later one alone', async () => {
  const first = createDeferred<{ refused: true }>();
  const second = createDeferred<undefined>();
  const replies = [first.promise, second.promise];
  const submit = vi.fn(() => replies[submit.mock.calls.length - 1]);
  const screen = await render(
    <NotificationProvider>
      <TrialPaymentConsentDialog
        shownTo="user-1"
        terms={termsFor('monthly')}
        createTrialPaymentMethodActionFn={async () => submit()}
      />
    </NotificationProvider>,
  );
  const dialog = screen.getByRole('dialog');
  const press = async () => {
    await screen
      .getByRole('button', { name: 'Add a card to keep access' })
      .click();
    await dialog.getByRole('checkbox').click();
    await dialog
      .getByRole('button', { name: 'Add a card', exact: true })
      .click();
  };
  await press();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await press();
  await expect.poll(() => submit.mock.calls.length).toBe(2);

  first.resolve({ refused: true });

  await expect.poll(() => routerCalls).toEqual(['refresh']);
  await expect.element(dialog).toBeVisible();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

// DEBT-414 F19b: an opt-in accepts one exact text, so it never carries over
// to terms with another trial end.
test.each([
  ['end', termsFor('monthly', new Date('2027-01-05T14:07:31.000Z'))],
  ['plan', termsFor('annual')],
] as const)(
  'asks for the renewal opt-in again when the %s changes under an open dialog',
  async (_field, nextTerms) => {
    const dialogFor = (terms: ReturnType<typeof termsFor>) => (
      <TrialPaymentConsentDialog
        shownTo="user-1"
        terms={terms}
        createTrialPaymentMethodActionFn={vi.fn(async () => undefined)}
      />
    );
    const screen = await render(dialogFor(termsFor('monthly')));
    await screen
      .getByRole('button', { name: 'Add a card to keep access' })
      .click();
    const optIn = screen.getByRole('dialog').getByRole('checkbox');
    await optIn.click();
    await expect.element(optIn).toBeChecked();

    await screen.rerender(dialogFor(nextTerms));

    await expect.element(optIn).not.toBeChecked();
  },
);
