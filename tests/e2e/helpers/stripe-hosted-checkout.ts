import { expect, type FrameLocator, type Page } from '@playwright/test';

/**
 * Drives Stripe-owned Checkout markup for the observational hosted smoke only.
 * Required PR E2E must stop at the checkout.stripe.com origin boundary.
 */

// BUG-380: since 2026-11-12 Stripe renders Checkout's form inside an iframe,
// and its card fields may sit in a frame of their own. A frame locator with
// no selector searches the page and every frame below it, so each control is
// found wherever Stripe puts it, and a control that matches in more than one
// frame fails loudly instead of being guessed.
function checkoutForm(page: Page): FrameLocator {
  return page.frameLocator();
}
export async function completeNoCardTrialCheckout(page: Page): Promise<void> {
  await expect(page).toHaveURL(/checkout\.stripe\.com/, { timeout: 30_000 });
  await acceptHostedCheckoutTerms(page);

  const startTrialButton = checkoutForm(page)
    .getByRole('button', {
      name: /start (free )?trial|subscribe|continue/i,
    })
    .first();
  await expect(startTrialButton).toBeVisible({ timeout: 30_000 });
  await startTrialButton.click();
}

// DEBT-414 F03b: the trial add-card offer's setup-mode Checkout saves a card
// without charging it. BUG-308: the Session prefills the learner's email, so
// the helper types it only if Stripe left the field empty, and reports the
// address the page visibly showed.
export async function completeHostedCardSetup(
  page: Page,
  email: string,
): Promise<{ emailTyped: boolean; emailShown: string | null }> {
  await expect(page).toHaveURL(/checkout\.stripe\.com/, { timeout: 30_000 });
  await fillHostedCheckoutTestCard(page);
  // Stripe shows a prefilled email as text, or else as an editable field. The
  // helper reports the address the page visibly shows, types it only into an
  // empty field, and reports null when neither shows it (#1186 review).
  const form = checkoutForm(page);
  const emailField = form.getByRole('textbox', { name: 'Email' });
  let emailShown: string | null = null;
  if (await emailField.isVisible()) {
    emailShown = await emailField.inputValue();
  } else if (await form.getByText(email, { exact: true }).first().isVisible()) {
    emailShown = email;
  }
  const emailTyped = emailShown === '';
  if (emailTyped) {
    await emailField.fill(email);
  }
  await acceptHostedCheckoutTerms(page);

  const saveButton = form
    .getByRole('button', { name: /^(save|set up|confirm|continue)\b/i })
    .first();
  await expect(saveButton).toBeVisible({ timeout: 30_000 });
  await saveButton.click();
  return { emailTyped, emailShown };
}

// Pays the paid Checkout form once its card and terms are filled.
export async function subscribeOnHostedCheckout(page: Page): Promise<void> {
  await checkoutForm(page)
    .getByRole('button', { name: 'Subscribe', exact: true })
    .click();
}

export async function fillHostedCheckoutTestCard(page: Page): Promise<void> {
  const form = checkoutForm(page);
  const cardPaymentMethod = form.getByRole('radio', {
    name: 'Card',
    exact: true,
  });
  // BUG-380: the 2026-11 form lists Card as a button.
  const cardButton = form.getByRole('button', { name: 'Card', exact: true });
  // Checkout markup from 2026-09-29 lists methods with a "Pay with card"
  // button that is not itself visible.
  const payWithCard = form.getByRole('button', {
    name: 'Pay with card',
    exact: true,
  });
  const cardNumber = form.getByLabel(/card number/i);
  await expect
    .poll(
      async () =>
        (await cardPaymentMethod.isVisible()) ||
        (await cardButton.isVisible()) ||
        (await payWithCard.count()) > 0 ||
        (await cardNumber.isVisible()),
      { timeout: 30_000 },
    )
    .toBe(true);
  if (await cardPaymentMethod.isVisible()) {
    // Older Checkout markup requires expanding Card; its cover intercepts clicks.
    await cardPaymentMethod.check({ force: true });
    await expect(cardPaymentMethod).toBeChecked();
  } else if (!(await cardNumber.isVisible())) {
    if (await cardButton.isVisible()) {
      await cardButton.click();
    } else if ((await payWithCard.count()) > 0) {
      // The button sits outside the viewport, like a screen-reader control,
      // so dispatch its click rather than pointing at it.
      await payWithCard.first().dispatchEvent('click');
    }
  }
  await expect(cardNumber).toBeVisible({ timeout: 30_000 });
  await declineSavingInformation(page);
  await cardNumber.fill('4242424242424242');
  // BUG-380: the 2026-11 form formats the expiry as it is typed, and empties
  // it when the whole value is set at once, so both are typed as digits. It
  // also names the CVC field "Security code".
  // Each is cleared first, since typing adds to what a field holds.
  const expiry = form.getByLabel(/expiration/i);
  await expiry.clear();
  await expiry.pressSequentially('1230');
  const cvc = form.getByRole('textbox', {
    name: /\bCVC(?:\/CVV)?$|^security code$/i,
  });
  await cvc.clear();
  await cvc.pressSequentially('123');

  const cardholderName = form.getByLabel(/cardholder name|name on card/i);
  if (await cardholderName.isVisible()) {
    await cardholderName.fill('E2E Test User');
  }

  const postalCode = form.getByLabel(/zip|postal code/i);
  if (await postalCode.isVisible()) {
    await postalCode.fill('10001');
  }
  // Stripe can show the box only once a card is entered.
  await declineSavingInformation(page);
}

// A ticked save-information box makes Stripe require a phone number, and
// typing one would sign the shared E2E email up for Link. BUG-340: Stripe
// renamed it from "Save my information for faster checkout" to "Save my
// information with Link for faster checkout" on 2026-10-12.
async function declineSavingInformation(page: Page): Promise<void> {
  const saveInformation = checkoutForm(page).getByRole('checkbox', {
    name: /^save my information (?:with link )?for faster checkout$/i,
  });
  if (
    (await saveInformation.isVisible()) &&
    (await saveInformation.isChecked())
  ) {
    // Stripe changes a box's state a moment after the click (BUG-380).
    await saveInformation.click();
    await expect(saveInformation).not.toBeChecked();
  }
}

export async function acceptHostedCheckoutTerms(page: Page): Promise<void> {
  const termsCheckbox = checkoutForm(page).getByRole('checkbox', {
    name: /I agree to .*Terms of Service and Privacy Policy/i,
  });
  await expect(termsCheckbox).toBeVisible({ timeout: 30_000 });
  // BUG-380: Stripe ticks the box a moment after the click, so check(),
  // which reads the state at once, reports no change; click, then wait.
  if (!(await termsCheckbox.isChecked())) {
    await termsCheckbox.click();
  }
  await expect(termsCheckbox).toBeChecked();
}
