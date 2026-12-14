import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { WalletOverview } from '../wallet-overview';

test('dashboard balance has recharge and history actions instead of occupying an otherwise empty wallet row', async () => {
  const load = vi
    .fn()
    .mockResolvedValue({ ok: true, data: { userId: '42', balanceMicro: '1234567' } });
  render(
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={load} owner={{ id: '42', issuer: 'https://core.example' }}>
        <WalletOverview
          initial={walletSnapshot(
            { ok: true, data: { userId: '42', balanceMicro: '1' } },
            { id: '42', issuer: 'https://core.example' },
          )}
        />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  expect(screen.getByText('Balance').parentElement).toHaveTextContent('0.0001 Credits');
  expect(screen.getByRole('link', { name: 'Add credits' })).toHaveAttribute(
    'href',
    '/console/billing',
  );
  expect(screen.getByRole('link', { name: 'Payment history' })).toHaveAttribute(
    'href',
    '/console/billing?tab=orders',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() =>
    expect(screen.getByText('Balance').parentElement).toHaveTextContent('123.4567 Credits'),
  );
  expect(load).toHaveBeenCalledOnce();
});
