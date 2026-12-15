import { fireEvent, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { PaymentTopupPanel } from '../testing/payment-query';
import { useConsoleAccount } from '../../account';
import { stripeAttemptScope } from '../stripe-attempt-storage';
import { capabilities } from './payment-fixtures';
import { stripeActions, stripeCapabilities } from './stripe-ui-fixtures';

const noCreate = () => Promise.resolve({ ok: false as const, error: { kind: 'network' as const } });
const defaultStripe = stripeActions();
const defaultNow = {
  capabilities: () => Promise.resolve({ ok: true as const, data: capabilities }),
  create: noCreate,
};
type PanelProps = ComponentProps<typeof PaymentTopupPanel>;

export function NowTopupHarness({
  initial,
  actions,
}: {
  initial: PanelProps['capabilities'];
  actions: PanelProps['actions'];
}) {
  return (
    <PaymentTopupPanel
      capabilities={initial}
      actions={actions}
      stripeCapabilities={{ ok: true, data: stripeCapabilities }}
      stripeActions={defaultStripe}
      loadPreview={defaultStripe.preview}
      scope={stripeAttemptScope(useConsoleAccount())}
    />
  );
}
export function StripeTopupHarness({
  initial,
  actions,
  scope,
}: {
  initial: PanelProps['stripeCapabilities'];
  actions: PanelProps['stripeActions'] & { preview: PanelProps['loadPreview'] };
  scope: string;
}) {
  return (
    <PaymentTopupPanel
      capabilities={{ ok: true, data: capabilities }}
      actions={defaultNow}
      stripeCapabilities={initial}
      stripeActions={actions}
      loadPreview={actions.preview}
      scope={scope}
    />
  );
}
export function chooseStripeDraft() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
    target: { value: '5' },
  });
}

export function retryNow() {
  fireEvent.click(screen.getByRole('button', { name: 'Resume payment' }));
}
