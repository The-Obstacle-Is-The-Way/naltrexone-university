import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ManageBillingButton } from './billing-client';

describe('ManageBillingButton (browser)', () => {
  it('reaches cancellation by keyboard and disables only that form while opening review', async () => {
    const portalRedirect = createDeferred<void>();
    const screen = await render(
      <>
        <form>
          <ManageBillingButton />
        </form>
        <form
          action={async () => {
            await portalRedirect.promise;
          }}
        >
          <ManageBillingButton intent="cancel" />
        </form>
      </>,
    );
    const manage = screen.getByRole('button', { name: 'Manage in Stripe' });
    const cancel = screen.getByRole('button', { name: 'Cancel subscription' });
    expect(cancel.elements()).toHaveLength(1);
    manage.element().focus();
    await userEvent.tab();
    await expect.element(cancel).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    try {
      await expect
        .element(screen.getByRole('button', { name: 'Opening review...' }))
        .toBeDisabled();
      await expect.element(manage).toBeEnabled();
    } finally {
      portalRedirect.resolve();
    }
    await expect.element(cancel).toBeEnabled();
  });

  it('shows a disabled processing state while its form action is pending', async () => {
    const portalRedirect = createDeferred<void>();
    const screen = await render(
      <form
        action={async () => {
          await portalRedirect.promise;
        }}
      >
        <ManageBillingButton />
      </form>,
    );

    await screen.getByRole('button', { name: 'Manage in Stripe' }).click();

    await expect
      .element(screen.getByRole('button', { name: 'Processing...' }))
      .toBeDisabled();

    portalRedirect.resolve();

    await expect
      .element(screen.getByRole('button', { name: 'Manage in Stripe' }))
      .toBeEnabled();
  });
});
