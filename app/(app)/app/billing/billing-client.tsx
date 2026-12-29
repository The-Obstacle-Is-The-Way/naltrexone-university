'use client';

import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';

export function ManageBillingButton({ intent }: { intent?: 'cancel' }) {
  const { pending } = useFormStatus();
  const cancel = intent === 'cancel';
  const label = cancel ? 'Cancel subscription' : 'Manage in Stripe';
  const pendingLabel = cancel ? 'Opening review...' : 'Processing...';
  return (
    <Button
      type="submit"
      variant={cancel ? 'outline' : 'default'}
      disabled={pending}
      className="w-full rounded-full sm:w-auto"
    >
      {pending ? pendingLabel : label}
    </Button>
  );
}
