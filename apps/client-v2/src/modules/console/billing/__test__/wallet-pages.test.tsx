import { LedgerQueryTestProvider, ledgerSnapshot } from '../testing/ledger-query';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { ConsoleTestToaster } from '../../../../i18n/testing/console-provider';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AuthResult } from '../../../auth';
import { messages as consoleMessages } from '../../messages';
import { en as auth } from '../../../auth/messages';
import en from '../messages/en.json';
import de from '../messages/de.json';
import ar from '../messages/ar.json';
import { WalletPage } from '../wallet-page';
import { LedgerPage } from '../ledger-page';
import type { WalletBalance, WalletLedgerEntry, WalletLedgerPage } from '../wallet-contract';

const wallet: WalletBalance = {
  userId: '42',
  balanceMicro: '10001',
};
const entry: WalletLedgerEntry = {
  id: '8123',
  requestId: '7ca9d880-040f-41e1-9f9e-e1edb7179954',
  event: 'settle',
  balanceDeltaMicro: '-1',
  reservedDeltaMicro: '-10000',
  reference: 'Exact settlement reference',
  createdAt: '2026-10-23T00:00:00+08:00',
};
const firstPage: WalletLedgerPage = { page: 1, size: 20, total: '21', items: [entry] };

beforeEach(() => vi.stubEnv('TZ', 'Asia/Shanghai'));
afterEach(() => vi.unstubAllEnvs());

function Provider({
  children,
  locale = 'en',
}: {
  children: ReactNode;
  locale?: 'en' | 'de' | 'ar';
}) {
  const billing = { en, de, ar }[locale];
  return (
    <NextIntlClientProvider
      locale={locale}
      timeZone="UTC"
      messages={{
        billing,
        auth,
        console: {
          ...consoleMessages[locale],
          resource: { credits: { en: 'credits', de: 'Credits', ar: 'ائتمانات' }[locale] },
        },
      }}
    >
      <ConsoleTestToaster>{children}</ConsoleTestToaster>
    </NextIntlClientProvider>
  );
}

test('live wallet displays four decimals without a dead account ledger link', () => {
  const load = vi.fn();
  render(
    <Provider>
      <WalletQueryTestProvider
        owner={{ id: wallet.userId, issuer: 'https://core.example' }}
        read={load}
      >
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByRole('heading', { name: 'Wallet' })).toBeVisible();
  const balance = screen.getByRole('group', { name: 'Balance' });
  expect(
    within(balance).queryByRole('link', { name: 'View account ledger' }),
  ).not.toBeInTheDocument();
  expect(within(balance).getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect(screen.queryByText('Available credits')).not.toBeInTheDocument();
  expect(screen.getByText('Balance').parentElement).toHaveTextContent('1.0001 credits');
  expect(screen.queryByText('Reserved credits')).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /pay|top up|confirm/i })).not.toBeInTheDocument();
  expect(load).not.toHaveBeenCalled();
});

test('wallet failures show retry without an invented balance or payment capability', async () => {
  const load = vi.fn(() => Promise.resolve({ ok: true as const, data: wallet }));
  render(
    <Provider>
      <WalletQueryTestProvider
        owner={{ id: wallet.userId, issuer: 'https://core.example' }}
        read={load}
      >
        <WalletPage
          initial={walletSnapshot(
            { ok: false, error: { kind: 'timeout' } },
            { id: wallet.userId, issuer: 'https://core.example' },
          )}
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('The request timed out');
  expect(screen.queryByText('Balance')).not.toBeInTheDocument();
  expect(screen.queryByText('Online payments are disabled')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Balance')).toBeVisible();
  expect(load).toHaveBeenCalledOnce();
});

test('refresh replaces the wallet with the authoritative micro-credit balance', async () => {
  const next = Promise.withResolvers<AuthResult<WalletBalance>>();
  const load = vi.fn(() => next.promise);
  render(
    <Provider>
      <WalletQueryTestProvider
        owner={{ id: wallet.userId, issuer: 'https://core.example' }}
        read={load}
      >
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByText('Balance').parentElement).toHaveTextContent('1.0001 credits');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(load).toHaveBeenCalledOnce();
  await act(() => {
    next.resolve({ ok: true, data: { ...wallet, balanceMicro: '1234567' } });
    return next.promise;
  });
  await waitFor(() =>
    expect(screen.getByText('Balance').parentElement).toHaveTextContent('123.4567 credits'),
  );
});

test('ledger displays real accounting evidence and signed micro changes without order controls', () => {
  render(
    <Provider>
      <LedgerQueryTestProvider read={vi.fn()}>
        <LedgerPage initial={ledgerSnapshot({ ok: true, data: firstPage })} />
      </LedgerQueryTestProvider>
    </Provider>,
  );
  const table = screen.getByRole('table', { name: 'Account ledger' });
  expect(table).toHaveTextContent('Exact settlement reference');
  expect(table).toHaveTextContent('-0.0001 credits');
  expect(table).toHaveTextContent('-1.0000 credits');
  expect(table).toHaveTextContent('Settlement');
  expect(table).toHaveTextContent('7ca9d880-040f-41e1-9f9e-e1edb7179954');
  expect(table.querySelector('time')).toHaveTextContent('10/23/2026 00:00:00');
  expect(table.querySelector('time')?.title).toContain('GMT+08:00');
  expect(table).not.toHaveTextContent('GMT+8');
  expect(
    screen.queryByRole('button', { name: /receipt|invoice|download|order/i }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
});

test('ledger pagination requests one exact server page and disables navigation while loading', async () => {
  const next = Promise.withResolvers<AuthResult<WalletLedgerPage>>();
  const load = vi.fn(() => next.promise);
  render(
    <Provider>
      <LedgerQueryTestProvider read={load}>
        <LedgerPage initial={ledgerSnapshot({ ok: true, data: firstPage })} />
      </LedgerQueryTestProvider>
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(load).toHaveBeenCalledExactlyOnceWith({ page: 2, size: 20 });
  expect(screen.getByRole('status', { name: 'Loading account data…' })).toBeVisible();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  await act(() => {
    next.resolve({
      ok: true,
      data: {
        page: 2,
        size: 20,
        total: '21',
        items: [
          {
            ...entry,
            id: '8001',
            requestId: null,
            event: 'credit',
            balanceDeltaMicro: '10000',
            reservedDeltaMicro: '0',
            reference: 'Invitation allocation',
          },
        ],
      },
    });
    return next.promise;
  });
  const table = await screen.findByRole('table');
  expect(table).toHaveTextContent('8001');
  expect(table).not.toHaveTextContent('8123');
  expect(table).toHaveTextContent('Credit');
  expect(within(table).getByRole('cell', { name: '-' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
});

test('failed page loads retry the requested server page and never become empty demo history', async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: { kind: 'rate-limited', retryAfterSeconds: 60 } })
    .mockResolvedValueOnce({ ok: true, data: { page: 2, size: 20, total: '1', items: [] } });
  render(
    <Provider>
      <LedgerQueryTestProvider read={load}>
        <LedgerPage initial={ledgerSnapshot({ ok: true, data: firstPage })} />
      </LedgerQueryTestProvider>
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  expect(screen.queryByText('No ledger entries')).not.toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('cell', { name: 'No ledger entries' })).toBeVisible();
  expect(load.mock.calls).toEqual([[{ page: 2, size: 20 }], [{ page: 2, size: 20 }]]);
  expect(screen.queryByRole('button', { name: 'Previous page' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
});

test('initial ledger failure retries its first server page without fabricated entries', async () => {
  const load = vi.fn().mockResolvedValue({
    ok: true,
    data: { page: 1, size: 20, total: '0', items: [] },
  });
  render(
    <Provider>
      <LedgerQueryTestProvider read={load}>
        <LedgerPage initial={ledgerSnapshot({ ok: false, error: { kind: 'network' } })} />
      </LedgerQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to connect');
  expect(screen.queryByText('No ledger entries')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('cell', { name: 'No ledger entries' })).toBeVisible();
  expect(load).toHaveBeenCalledExactlyOnceWith({ page: 1, size: 20 });
  expect(screen.queryByRole('button', { name: 'Previous page' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
});

test('live wallet language changes format fractional credits without modifying their value', () => {
  const view = render(
    <Provider>
      <WalletQueryTestProvider
        owner={{ id: wallet.userId, issuer: 'https://core.example' }}
        read={vi.fn()}
      >
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByText('Balance').parentElement).toHaveTextContent('1.0001 credits');
  view.rerender(
    <Provider locale="de">
      <WalletQueryTestProvider
        owner={{ id: wallet.userId, issuer: 'https://core.example' }}
        read={vi.fn()}
      >
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByText('Kontostand').parentElement).toHaveTextContent('1,0001 Credits');
  expect(screen.getByRole('heading', { name: 'Guthaben' })).toBeVisible();
});

test('Arabic ledger retains bidirectional isolation for signed amounts and request identifiers', () => {
  render(
    <Provider locale="ar">
      <LedgerQueryTestProvider read={vi.fn()}>
        <LedgerPage initial={ledgerSnapshot({ ok: true, data: firstPage })} />
      </LedgerQueryTestProvider>
    </Provider>,
  );
  const table = screen.getByRole('table');
  expect(within(table).getByText(entry.requestId ?? '').tagName).toBe('BDI');
  expect(within(table).getByText(/-0\.0001/).tagName).toBe('BDI');
  expect(screen.getByRole('heading', { name: 'سجل الحساب' })).toBeVisible();
});
