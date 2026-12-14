import { WalletQueryTestProvider } from '../../../../modules/console/billing/testing/wallet-query';
import { previewData } from '../../../../modules/console/billing/testing';
import { PaymentQueryTestProvider } from '../../../../modules/console/billing/testing/payment-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../../modules/auth';
import type {
  PaymentActions,
  StripeActions,
  LoadTopupPreview,
} from '../../../../modules/console/billing';
import Billing from '../billing/page';

const { create, stripeCreate, stripeQuote, user } = vi.hoisted(() => ({
  create: vi.fn<PaymentActions['create']>(),
  stripeCreate: vi.fn<StripeActions['create']>(),
  stripeQuote: vi.fn<LoadTopupPreview>(),
  user: { id: '42', issuer: 'core-a' },
}));
vi.mock('../../../../modules/auth/server', () => ({
  readNextAuthSnapshot: () => Promise.resolve({ status: 'authenticated', session: { user } }),
}));
vi.mock('../../../../modules/auth', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useAuth: () => ({ status: 'authenticated', isLogin: true, user, revision: 0, restore: vi.fn() }),
}));
vi.mock('../../../../modules/console/account', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useConsoleAccount: () => user,
}));
vi.mock('../../../../lib/navigation', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/console/billing',
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('../../../../modules/console/billing/server', () => ({
  readWallet: (owner: unknown) =>
    Promise.resolve({
      owner,
      result: { ok: false, error: { kind: 'network' } },
      dataUpdatedAt: Date.now(),
    }),
  readTopupOrders: (owner: unknown) =>
    Promise.resolve({
      owner,
      result: { ok: true, data: { page: 1, size: 20, total: 0, items: [] } },
      dataUpdatedAt: Date.now(),
    }),
  readLedger: (owner: unknown) =>
    Promise.resolve({
      owner,
      result: { ok: true, data: { page: 1, size: 50, total: '0', items: [] } },
      dataUpdatedAt: Date.now(),
    }),
  readInvoices: () => Promise.resolve({ ok: true, data: [] }),
  readStripeCapabilities: (owner: unknown) =>
    Promise.resolve({
      owner,
      result: { ok: true, data: { enabled: true, minQuantity: 1, maxQuantity: 10000 } },
      dataUpdatedAt: Date.now(),
    }),
  readPaymentCapabilities: (owner: unknown) =>
    Promise.resolve({
      owner,
      result: {
        ok: true,
        data: {
          enabled: true,
          currency: 'usd',
          minAmountUsdCents: '100',
          maxAmountUsdCents: '1000000',
          maxPendingOrders: 50,
          pendingOrderCount: '0',
          paymentOptions: [
            { payCurrency: 'usdttrc20', asset: 'USDT', network: 'tron', label: 'TRON (TRC20)' },
          ],
          defaultPayCurrency: 'usdttrc20',
          paymentWindowSeconds: 900,
          archiveEnabled: false,
          cancellationEnabled: false,
        },
      },
      dataUpdatedAt: Date.now(),
    }),
}));
vi.mock('../../../_actions/payments', () => ({
  createStripeCheckout: (_owner: unknown, purchase: Parameters<StripeActions['create']>[0]) =>
    stripeCreate(purchase),
  createPaymentOrder: (_owner: unknown, intent: Parameters<PaymentActions['create']>[0]) =>
    create(intent),
  readPaymentOrder: vi.fn(),
  requestInvoiceAction: vi.fn(),
}));

afterEach(() => {
  sessionStorage.clear();
  for (const frame of document.querySelectorAll('iframe')) frame.remove();
});

function wrap(child: React.ReactNode) {
  return (
    <ConsoleTestProvider>
      <PaymentQueryTestProvider owner={user} reads={{ preview: stripeQuote }}>
        <WalletQueryTestProvider owner={user}>{child}</WalletQueryTestProvider>
      </PaymentQueryTestProvider>
    </ConsoleTestProvider>
  );
}

async function startPayment() {
  const cta = screen.getByRole('button', { name: /Stablecoin/i });
  await waitFor(() => expect(cta).toBeEnabled());
  fireEvent.click(cta);
  fireEvent.click(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' }));
}

test('a server render during payment creation cannot discard the backend error or unlock a second request', async () => {
  const frame = document.createElement('iframe');
  frame.srcdoc = '<html><body></body></html>';
  document.body.append(frame);
  const tab = frame.contentWindow;
  if (!tab) throw new Error('The payment fixture requires a window');
  Object.defineProperty(tab, 'opener', { value: window, writable: true, configurable: true });
  vi.spyOn(window, 'open').mockReturnValue(tab);
  vi.spyOn(tab, 'close').mockImplementation(() => {});
  const pending = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
  stripeQuote.mockImplementation((input) =>
    Promise.resolve({ ok: true, data: previewData(input) }),
  );
  create.mockReturnValue(pending.promise);
  const view = render(wrap(await Billing()));
  fireEvent.click(screen.getByRole('button', { name: '$25' }));
  await startPayment();
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  view.rerender(wrap(await Billing()));
  expect(screen.getByRole('button', { name: /Stablecoin/i })).toBeDisabled();
  expect(screen.getByRole('button', { name: /Visa/i })).toBeDisabled();
  const rejected: AuthResult<never> = {
    ok: false,
    error: { kind: 'rate-limited', httpStatus: 429, message: 'You already have 3 unpaid orders.' },
  };
  await act(async () => {
    pending.resolve(rejected);
    await pending.promise;
  });
  expect(await screen.findByText('You already have 3 unpaid orders.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Resume payment' })).toBeEnabled();
  expect(create).toHaveBeenCalledOnce();
});

test('a server render during Stripe creation preserves the lock and unknown recovery without a second non-idempotent request', async () => {
  const frame = document.createElement('iframe');
  frame.srcdoc = '<html><body></body></html>';
  document.body.append(frame);
  const tab = frame.contentWindow;
  if (!tab) throw new Error('Stripe fixture requires a window');
  Object.defineProperty(tab, 'opener', { value: window, writable: true, configurable: true });
  vi.spyOn(window, 'open').mockReturnValue(tab);
  vi.spyOn(tab, 'close').mockImplementation(() => {});
  const slow = Promise.withResolvers<Awaited<ReturnType<StripeActions['create']>>>();
  stripeQuote.mockImplementation((input) =>
    Promise.resolve({ ok: true, data: previewData(input) }),
  );
  stripeCreate.mockReturnValue(slow.promise);
  const history = vi.fn((url: RequestInfo | URL) => {
    expect(url instanceof Request ? url.url : url.toString()).toContain(
      '/api/console/billing/orders?',
    );
    return Promise.resolve(
      Response.json({ ok: true, data: { page: 1, size: 20, total: 0, items: [] } }),
    );
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(history);
  const view = render(wrap(await Billing()));
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
    target: { value: '5' },
  });
  const cta = screen.getByRole('button', { name: /Visa/i });
  await waitFor(() => expect(cta).toBeEnabled());
  fireEvent.click(cta);
  await waitFor(() => expect(stripeCreate).toHaveBeenCalledOnce());
  view.rerender(wrap(await Billing()));
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Visa/i })).toBeDisabled();
  await act(async () => {
    slow.resolve({ ok: false, error: { kind: 'timeout' } });
    await slow.promise;
  });
  await waitFor(() => expect(history).toHaveBeenCalledOnce());
  view.rerender(wrap(await Billing()));
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('5');
  await waitFor(() => expect(screen.getByRole('button', { name: /Visa/i })).toBeEnabled());
  expect(stripeCreate).toHaveBeenCalledExactlyOnceWith({
    amount: 5,
    payment_method: 'stripe',
  });
});
