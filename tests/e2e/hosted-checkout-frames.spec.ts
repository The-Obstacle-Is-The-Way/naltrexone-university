import { expect, type Page, test } from '@playwright/test';
import {
  acceptHostedCheckoutTerms,
  completeHostedCardSetup,
  completeNoCardTrialCheckout,
  fillHostedCheckoutTestCard,
  subscribeOnHostedCheckout,
} from './helpers/stripe-hosted-checkout';

// BUG-380: since 2026-11-12 Stripe's hosted Checkout renders its form inside
// an iframe, with no accessible name, and the card fields may sit in a frame
// of their own. These pages reproduce that shape, from the failed runs' page
// snapshots, and the older frameless page, so the hosted lane's helpers are
// checked without Stripe. Every request is answered here; none leaves.
const CHECKOUT_URL = 'https://checkout.stripe.com/c/pay/cs_test_fixture';
const FORM_URL = 'https://checkout.stripe.com/fixture/form';
const CARD_URL = 'https://js.stripe.com/fixture/card';
const EMAIL = 'learner@example.com';

const SAVE_AND_TERMS = `
  <input type="checkbox" id="save" checked>
  <label for="save">Save my information with Link for faster checkout</label>
  <input type="checkbox" id="terms">
  <label for="terms">I agree to the Terms of Service and Privacy Policy</label>`;

// The labels of the page before 2026-11-12.
const CARD_FIELDS = `
  <label for="number">Card number</label><input id="number">
  <label for="expiry">Expiration</label><input id="expiry">
  <label for="cvc">CVC</label><input id="cvc">
  <label for="name">Cardholder name</label><input id="name">
  <label for="zip">ZIP</label><input id="zip">`;

// The labels of the 2026-11 form, from a failed run's page snapshot.
const FRAMED_CARD_FIELDS = `
  <label for="number">Card number</label><input id="number">
  <label for="expiry">Expiration (MM/YY)</label><input id="expiry">
  <label for="cvc">Security code</label><input id="cvc">
  <label for="name">Name on card</label><input id="name">
  <label for="zip">ZIP code</label><input id="zip">
  <script>
    // Stripe empties the expiry when its whole value arrives at once, as
    // fill() sends it, and keeps what is typed a character at a time.
    const expiry = document.getElementById('expiry');
    expiry.addEventListener('input', (event) => {
      if (event.data && event.data.length > 1) expiry.value = '';
    });
  </script>`;

// The 2026-11 form: Email, a Card button that opens the card frame, the
// save-information and terms boxes, and the submit button, all in a frame.
function iframeForm(input: { email: 'field' | 'text'; submit: string }) {
  const email =
    input.email === 'field'
      ? '<label for="email">Email</label><input id="email" type="email">'
      : `<p>${EMAIL}</p>`;
  return `<!doctype html><html><body>
    ${email}
    <button type="button" id="card">Card</button>
    <div id="card-area"></div>
    ${SAVE_AND_TERMS}
    <button type="button" id="submit">${input.submit}</button>
    <script>
      // Stripe ticks its boxes a moment after the click, as React re-renders,
      // so a check that reads the state at once sees no change.
      for (const box of document.querySelectorAll('input[type=checkbox]')) {
        box.addEventListener('click', (event) => {
          // A click has already toggled the box when this runs; cancelling
          // it puts the old state back until the timer applies the new one.
          const next = box.checked;
          event.preventDefault();
          setTimeout(() => {
            box.checked = next;
          }, 50);
        });
      }
      document.getElementById('card').addEventListener('click', () => {
        document.getElementById('card-area').innerHTML =
          '<iframe title="Secure card payment input frame" src="${CARD_URL}"></iframe>';
      });
      document.getElementById('submit').addEventListener('click', () => {
        document.body.dataset.submitted = 'yes';
      });
    </script>
  </body></html>`;
}

function page(body: string) {
  return `<!doctype html><html><body>${body}</body></html>`;
}

async function serve(
  browserPage: Page,
  documents: { checkout: string; form?: string },
): Promise<void> {
  await browserPage.route(
    /^https:\/\/(checkout|js)\.stripe\.com\//,
    (route) => {
      const url = route.request().url();
      const body =
        url === CHECKOUT_URL
          ? documents.checkout
          : url === FORM_URL && documents.form
            ? documents.form
            : url === CARD_URL
              ? page(FRAMED_CARD_FIELDS)
              : null;
      return body === null
        ? route.fulfill({ status: 404, body: '' })
        : route.fulfill({ contentType: 'text/html', body });
    },
  );
  await browserPage.goto(CHECKOUT_URL);
}

const IFRAME_CHECKOUT = page(
  `<header>Addiction Boards</header><iframe src="${FORM_URL}"></iframe>`,
);

function frame(browserPage: Page, url: string) {
  const found = browserPage.frame({ url });
  if (!found) throw new Error(`No frame at ${url}`);
  return found;
}

test.describe('hosted Checkout helpers across frames', () => {
  test('starts a no-card trial from a form inside an iframe', async ({
    page: browserPage,
  }) => {
    await serve(browserPage, {
      checkout: IFRAME_CHECKOUT,
      form: iframeForm({ email: 'field', submit: 'Start trial' }),
    });

    await completeNoCardTrialCheckout(browserPage);

    const form = frame(browserPage, FORM_URL);
    await expect(form.locator('#terms')).toBeChecked();
    await expect(form.locator('body')).toHaveAttribute('data-submitted', 'yes');
  });

  test('fills the card in a frame nested in the form frame and declines saving information', async ({
    page: browserPage,
  }) => {
    await serve(browserPage, {
      checkout: IFRAME_CHECKOUT,
      form: iframeForm({ email: 'field', submit: 'Subscribe' }),
    });

    await fillHostedCheckoutTestCard(browserPage);

    const card = frame(browserPage, CARD_URL);
    await expect(card.locator('#number')).toHaveValue('4242424242424242');
    // Typed as digits, which Stripe formats as it goes.
    await expect(card.locator('#expiry')).toHaveValue('1230');
    await expect(card.locator('#cvc')).toHaveValue('123');
    await expect(card.locator('#name')).toHaveValue('E2E Test User');
    await expect(card.locator('#zip')).toHaveValue('10001');
    await expect(
      frame(browserPage, FORM_URL).locator('#save'),
    ).not.toBeChecked();
  });

  test('pays from a form inside an iframe', async ({ page: browserPage }) => {
    await serve(browserPage, {
      checkout: IFRAME_CHECKOUT,
      form: iframeForm({ email: 'field', submit: 'Subscribe' }),
    });
    await fillHostedCheckoutTestCard(browserPage);
    await acceptHostedCheckoutTerms(browserPage);

    await subscribeOnHostedCheckout(browserPage);

    await expect(frame(browserPage, FORM_URL).locator('body')).toHaveAttribute(
      'data-submitted',
      'yes',
    );
  });

  test('saves a card where the form shows the prefilled email as text', async ({
    page: browserPage,
  }) => {
    await serve(browserPage, {
      checkout: IFRAME_CHECKOUT,
      form: iframeForm({ email: 'text', submit: 'Save' }),
    });

    const result = await completeHostedCardSetup(browserPage, EMAIL);

    expect(result).toEqual({ emailTyped: false, emailShown: EMAIL });
    const form = frame(browserPage, FORM_URL);
    await expect(form.locator('#terms')).toBeChecked();
    await expect(form.locator('body')).toHaveAttribute('data-submitted', 'yes');
  });

  test('types the email into an empty field inside the form frame', async ({
    page: browserPage,
  }) => {
    await serve(browserPage, {
      checkout: IFRAME_CHECKOUT,
      form: iframeForm({ email: 'field', submit: 'Save' }),
    });

    const result = await completeHostedCardSetup(browserPage, EMAIL);

    expect(result).toEqual({ emailTyped: true, emailShown: '' });
    await expect(frame(browserPage, FORM_URL).locator('#email')).toHaveValue(
      EMAIL,
    );
  });

  // The page before 2026-11-12: no frames, and a Card radio to expand.
  test('still works on a page with no frames', async ({
    page: browserPage,
  }) => {
    await serve(browserPage, {
      checkout: page(`
        <input type="radio" name="method" id="card"><label for="card">Card</label>
        ${CARD_FIELDS}
        ${SAVE_AND_TERMS}`),
    });

    await fillHostedCheckoutTestCard(browserPage);
    await acceptHostedCheckoutTerms(browserPage);

    await expect(browserPage.locator('#number')).toHaveValue(
      '4242424242424242',
    );
    await expect(browserPage.locator('#save')).not.toBeChecked();
    await expect(browserPage.locator('#terms')).toBeChecked();
  });

  test('fails loudly when a control matches in two frames', async ({
    page: browserPage,
  }) => {
    await serve(browserPage, {
      checkout: page(`${SAVE_AND_TERMS}<iframe src="${FORM_URL}"></iframe>`),
      form: page(SAVE_AND_TERMS),
    });

    await expect(acceptHostedCheckoutTerms(browserPage)).rejects.toThrow(
      /multiple frames/,
    );
  });
});
