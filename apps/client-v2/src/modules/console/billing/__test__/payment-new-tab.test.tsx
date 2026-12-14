import { checkoutFor } from './checkout-controls';
import type { PaymentCapabilitiesRead } from '../testing/payment-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { NowTopupHarness as TopupForm } from './topup-harness';
import type { PaymentActions } from '../payment-contract';
import { capabilities, order } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: order.userId, issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
const { push, navigate } = vi.hoisted(() => ({ push: vi.fn(), navigate: vi.fn() }));
vi.mock('../../../../lib/navigation', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRouter: () => ({ push }),
}));
beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  Object.defineProperty(window, 'opener', { value: null, writable: true, configurable: true });
  push.mockReset();
  navigate.mockReset();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(window.location, 'assign').mockImplementation(navigate);
});
function actions() {
  return {
    capabilities: vi
      .fn<PaymentCapabilitiesRead>()
      .mockResolvedValue({ ok: true, data: capabilities }),
    create: vi
      .fn<PaymentActions['create']>()
      .mockResolvedValue({ ok: true, data: { order, reused: false } }),
  };
}
function display(api = actions()) {
  return render(
    <ConsoleTestProvider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </ConsoleTestProvider>,
  );
}

async function startPayment() {
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' }));
}

test('payment opens the hosted checkout in the tab reserved during the click and keeps the submitted amount visible', async () => {
  const api = actions();
  const pending = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
  const { popup, replace, tab } = mockCheckoutTab();
  api.create.mockImplementation(() => {
    expect(popup).toHaveBeenCalledOnce();
    return pending.promise;
  });
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  expect(popup).toHaveBeenCalledWith('about:blank', '_blank');
  const loading = await waitFor(() => within(tab.document.body).getByRole('status'));
  expect(loading).toHaveAttribute('aria-label', 'Opening checkout…');
  expect(tab.document.body).not.toHaveTextContent('Opening checkout…');
  expect(loading.closest('main')?.parentElement).toHaveStyle({
    display: 'grid',
    placeItems: 'center',
  });
  await act(async () => {
    pending.resolve({ ok: true, data: { order, reused: false } });
    await pending.promise;
  });
  await waitFor(() => expect(replace).toHaveBeenCalledWith(order.checkoutUrl));
  expect(screen.getByRole('button', { name: '$20' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start another top up' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Order details' })).not.toBeInTheDocument();
  expect(navigate).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  expect(tab.opener).toBeNull();
});

test('blocked pop-ups leave the Pay button usable and never create an invoice', async () => {
  const api = actions();
  vi.spyOn(window, 'open').mockReturnValue(null);
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  expect(screen.getByRole('alert')).toHaveTextContent('payment tab could not be opened');
  await waitFor(() => expect(checkoutFor('crypto')).toBeEnabled());
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
  expect(api.create).not.toHaveBeenCalled();
});

test('a checkout tab closed during creation reports the existing order before another payment', async () => {
  const api = actions();
  const pending = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
  api.create.mockReturnValue(pending.promise);
  const { tab } = mockCheckoutTab();
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  Object.defineProperty(tab, 'closed', { value: true, configurable: true });
  await act(async () => {
    pending.resolve({ ok: true, data: { order, reused: false } });
    await pending.promise;
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('order was created');
  expect(screen.getByRole('alert')).toHaveTextContent(/check your payment orders/i);
  expect(api.create).toHaveBeenCalledOnce();
});

test('creation errors close the preopened tab and restore the original request retry', async () => {
  const api = actions();
  api.create.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  const { close, replace } = mockCheckoutTab();
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Resume payment' })).toBeEnabled());
  expect(close).toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Resume payment' })).not.toHaveAttribute(
    'aria-busy',
    'true',
  );
  expect(replace).not.toHaveBeenCalled();
});

test('unmount closes an unused tab and late creation cannot navigate it', async () => {
  const api = actions();
  const pending = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
  api.create.mockReturnValue(pending.promise);
  const { close, replace } = mockCheckoutTab();
  const view = display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  view.unmount();
  expect(close).toHaveBeenCalled();
  await act(async () => {
    pending.resolve({ ok: true, data: { order, reused: false } });
    await pending.promise;
  });
  expect(replace).not.toHaveBeenCalled();
});

test('not paid closes the return prompt and does not reopen the previous invoice', async () => {
  const api = actions();
  const { popup, replace } = mockCheckoutTab();
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  await waitFor(() => expect(replace).toHaveBeenCalledWith(order.checkoutUrl));
  expect(screen.getByRole('button', { name: '$20' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent(window, new Event('blur'));
  fireEvent(window, new Event('focus'));
  await screen.findByRole('status', { name: 'Have you completed your payment?' });
  fireEvent.click(screen.getByRole('button', { name: 'Not paid' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('status', { name: 'Have you completed your payment?' }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
  expect(popup).toHaveBeenCalledOnce();
  expect(api.create).toHaveBeenCalledOnce();
});

test('a valid order without a payment link closes the blank tab and keeps the original order waiting', async () => {
  const api = actions();
  api.create.mockResolvedValue({
    ok: true,
    data: { reused: false, order: { ...order, state: 'unknown', checkoutUrl: null } },
  });
  const { close, replace } = mockCheckoutTab();
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  await waitFor(() =>
    expect(
      screen.getByRole('status', { name: 'Result pending. Refresh later.' }),
    ).toHaveTextContent('Result pending'),
  );
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
  expect(close).toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
});

test('closing the return toast stops the spinner and ordinary focus changes cannot reopen it', async () => {
  const api = actions();
  const { replace } = mockCheckoutTab();
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  await waitFor(() => expect(replace).toHaveBeenCalledWith(order.checkoutUrl));
  expect(screen.getByRole('button', { name: '$20' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent(window, new Event('blur'));
  fireEvent(window, new Event('focus'));
  await screen.findByRole('status', { name: 'Have you completed your payment?' });
  fireEvent.mouseEnter(screen.getByRole('region'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
  await waitFor(() =>
    expect(
      screen.queryByRole('status', { name: 'Have you completed your payment?' }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  expect(
    screen.queryByRole('status', { name: 'Have you completed your payment?' }),
  ).not.toBeInTheDocument();
  expect(api.create).toHaveBeenCalledOnce();
});

test('order-limit rejections show the backend reason and stop loading without opening checkout', async () => {
  const api = actions();
  api.create.mockResolvedValue({
    ok: false,
    error: { kind: 'rate-limited', httpStatus: 429, message: 'You already have 3 unpaid orders.' },
  });
  const { close, replace } = mockCheckoutTab();
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await startPayment();
  expect(await screen.findByRole('alert')).toHaveTextContent('You already have 3 unpaid orders.');
  expect(screen.getByRole('button', { name: 'Resume payment' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Resume payment' })).not.toHaveAttribute(
    'aria-busy',
    'true',
  );
  expect(close).toHaveBeenCalledOnce();
  expect(replace).not.toHaveBeenCalled();
});

test('refreshing after an unpaid order restores only the fresh amount entry', async () => {
  const api = actions();
  const { paymentIntentScope, savePaymentIntent } = await import('../payment-intent-storage');
  savePaymentIntent(paymentIntentScope({ id: order.userId, issuer: 'core-a' }), {
    key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    amountUsdCents: '501',
    payCurrency: 'usdttrc20',
    orderId: order.id,
  });
  display(api);
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Start another top up' })).not.toBeInTheDocument();
  expect(
    screen.queryByRole('status', { name: 'Have you completed your payment?' }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Waiting for payment…' })).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});
