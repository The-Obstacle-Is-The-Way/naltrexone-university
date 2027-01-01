import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  createTrialPaymentConsent,
  TRIAL_PAYMENT_DISCLOSURE_VERSION,
} from '@/lib/pricing-data';
import { TrialPaymentConsentDialog } from './trial-payment-consent-dialog';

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
