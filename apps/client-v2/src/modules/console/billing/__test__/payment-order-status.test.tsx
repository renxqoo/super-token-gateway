import type { PaymentOrderRead } from '../testing/order-query';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentOrderPage } from '../testing/order-query';
import { order, wallet } from './payment-fixtures';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '9007199254740993', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));

test('an ended payment window removes checkout without expiring the order state', () => {
  const expired = {
    ...order,
    paymentWindowExpired: true,
    expiresAt: '2020-01-01T00:00:00Z',
  };
  render(
    <ConsoleTestProvider initialLocale="zh">
      <WalletQueryTestProvider read={vi.fn()}>
        <PaymentOrderPage
          id={expired.id}
          initial={{ ok: true, data: expired }}
          read={vi.fn<PaymentOrderRead>().mockResolvedValue({ ok: true, data: expired })}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}
        />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByRole('link', { name: '前往付款' })).not.toBeInTheDocument();
  expect(screen.queryByText('已过期')).not.toBeInTheDocument();
});
