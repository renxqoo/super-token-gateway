import { checkoutFor } from './checkout-controls';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccountQueryProvider, QueryFocusBridge } from '../../../../lib/query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentTopupPanel } from '../payment-topup-panel';
import { hasStripeAttempt, stripeAttemptScope } from '../stripe-attempt-storage';
import { previewData } from '../testing';
import { capabilities } from './payment-fixtures';
import {
  cardPurchase,
  stripeCapabilities,
  stripeCheckout,
  createdCheckout,
} from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

const owner = { id: '42', issuer: 'https://core.example' };
const scope = stripeAttemptScope(owner);
vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'https://core.example' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

function display(fetcher: typeof fetch) {
  vi.stubGlobal('fetch', fetcher);
  const create = vi.fn().mockResolvedValue({ ok: true, data: createdCheckout(20) });
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  render(
    <ConsoleTestProvider>
      <AccountQueryProvider source={source}>
        <QueryFocusBridge />
        <PaymentTopupPanel
          capabilities={{
            owner,
            result: { ok: true, data: { ...capabilities, enabled: false } },
            dataUpdatedAt: Date.now(),
          }}
          stripeCapabilities={{
            owner,
            result: { ok: true, data: stripeCapabilities },
            dataUpdatedAt: Date.now() - 299000,
          }}
          actions={{ create: vi.fn() }}
          stripeActions={{ create }}
          scope={scope}
        />
      </AccountQueryProvider>
    </ConsoleTestProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '20.00' } });
  fireEvent.click(checkoutFor('card'));
  return { create };
}
async function advance(ms = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function quoteResponse(wechat = false) {
  return Response.json({
    ok: true,
    data: previewData({
      amountUsdCents: '2000',
      payCurrency: 'usdttrc20',
      ...(wechat && { wechat: true }),
    }),
  });
}

test('expired capability focus refresh discards an outstanding quote and waits for a confirmed new payment', async () => {
  const popup = mockCheckoutTab();
  const quote = Promise.withResolvers<Response>();
  const capability = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation((url, init) =>
      (url instanceof Request ? url.url : url.toString()).endsWith('/stripe/capabilities')
        ? capability.promise
        : Promise.resolve(
            quoteResponse(typeof init?.body === 'string' && JSON.parse(init.body).wechat === true),
          ),
    );
  fetcher.mockReturnValueOnce(quote.promise).mockReturnValueOnce(quote.promise);
  const { create } = display(fetcher);
  await advance(350);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0][0]).toBe('/api/console/billing/preview');
  const previewSignals = fetcher.mock.calls.map(([, init]) => init?.signal);
  await advance(1000);
  fireEvent.focus(window);
  await advance();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[2][0]).toBe('/api/console/billing/stripe/capabilities');
  expect(previewSignals.map((signal) => signal?.aborted)).toEqual([true, true]);
  expect(create).not.toHaveBeenCalled();
  expect(hasStripeAttempt(scope)).toBe(false);
  expect(popup.popup).not.toHaveBeenCalled();
  expect(popup.replace).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('textbox')).toBeEnabled();
  await act(async () => {
    capability.resolve(Response.json({ ok: true, data: stripeCapabilities }));
    await capability.promise;
  });
  await advance(350);
  await advance();
  expect(create).not.toHaveBeenCalled();
  const retry = mockCheckoutTab();
  const submit = checkoutFor('card');
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  fireEvent.click(submit);
  await advance();
  expect(create).toHaveBeenCalledExactlyOnceWith(cardPurchase(20));
  expect(retry.replace).toHaveBeenCalledExactlyOnceWith(stripeCheckout);
  expect(hasStripeAttempt(scope)).toBe(true);
  await act(async () => {
    quote.resolve(quoteResponse());
    await quote.promise;
  });
  await advance();
  expect(popup.replace).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test.each([
  ['network', 'Unable to connect. Check your connection and try again.'],
  ['invalid-response', 'The service returned an unexpected response. Please try again.'],
  ['business', 'Purchase was rejected'],
] as const)(
  'Stripe preview reports a %s failure without creating or saving an attempt',
  async (kind, message) => {
    const popup = mockCheckoutTab();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ok: false, error: { kind, message } })),
      );
    const { create } = display(fetcher);
    await advance(350);
    await advance();
    expect(screen.getByText(message)).toBeVisible();
    expect(checkoutFor('card')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
    expect(hasStripeAttempt(scope)).toBe(false);
    expect(popup.popup).not.toHaveBeenCalled();
    expect(popup.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toBeEnabled();
  },
);
