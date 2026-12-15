import { OrderQueryTestProvider } from '../testing/order-query';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { expect, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import type { StripeCapabilities } from '../stripe-contract';
import { BillingPage, paymentSnapshot } from '../testing/payment-query';

import { capabilities, wallet } from './payment-fixtures';
import { stripeActions, stripeCapabilities, stripePage } from './stripe-ui-fixtures';

export const owner = { id: '42', issuer: 'core-a' };
export function display(
  api = stripeActions(),
  initial: AuthResult<StripeCapabilities> = { ok: true, data: stripeCapabilities },
) {
  const now = {
    capabilities: vi.fn().mockResolvedValue({ ok: true, data: capabilities }),
    create: vi.fn(),
  };
  const accountWallet = { ...wallet, userId: owner.id, balanceMicro: '2500000' };
  const loadWallet = vi.fn().mockResolvedValue({ ok: true, data: accountWallet });
  const content = (next = initial) => (
    <ConsoleTestProvider>
      <WalletQueryTestProvider owner={owner} read={loadWallet}>
        <OrderQueryTestProvider owner={owner} load={api.list}>
          <BillingPage
            wallet={walletSnapshot({ ok: true, data: { ...wallet, userId: owner.id } })}
            orders={paymentSnapshot({ ok: true, data: stripePage }, owner)}
            capabilities={{ ok: true, data: capabilities }}
            actions={now}
            stripeCapabilities={next}
            stripeActions={api}
            loadPreview={api.preview}
          />
        </OrderQueryTestProvider>
      </WalletQueryTestProvider>
    </ConsoleTestProvider>
  );
  return { ...render(content()), content, api, now, loadWallet };
}
export function checkoutButton() {
  return screen.getByRole('button', { name: /Visa/i });
}
export function quantity(value = '5') {
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), { target: { value } });
}
export function readyCheckout() {
  return waitFor(() => expect(checkoutButton()).toBeEnabled());
}
