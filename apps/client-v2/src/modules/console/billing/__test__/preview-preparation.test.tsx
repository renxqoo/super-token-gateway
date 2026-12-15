import { checkoutFor } from './checkout-controls';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccountQueryProvider } from '../../../../lib/query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import type { PaymentCapabilities, PayCurrency } from '../payment-contract';
import { PaymentTopupPanel } from '../testing/payment-query';
import { useTopupPreview } from '../use-topup-preview';
import { previewData } from '../testing';
import { capabilities } from './payment-fixtures';
import { stripeCapabilities } from './stripe-ui-fixtures';
import { readPaymentIntent, paymentIntentScope } from '../payment-intent-storage';
import { mockCheckoutTab } from './payment-tab-fixture';

const owner = { id: '42', issuer: 'https://core.example' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'https://core.example' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function displayPreview() {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: previewData(JSON.parse(typeof init?.body === 'string' ? init.body : '')),
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  let identity = { status: 'authenticated' as const, owner, revision: 0 };
  const listeners = new Set<() => void>();
  const source = {
    getIdentity: () => identity,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
  function wrapper({ children }: { children: ReactNode }) {
    return <AccountQueryProvider source={source}>{children}</AccountQueryProvider>;
  }
  const input = {
    amountUsdCents: '2000' as string | null,
    rawAmount: '20',
    amountMode: 'custom' as const,
    payCurrency: 'usdttrc20' as PayCurrency,
    stripeEnabled: true,
    nowEnabled: true,
    paused: false,
    source: { stripe: {}, nowpayments: {} },
  };
  return {
    ...renderHook(useTopupPreview, { initialProps: input, wrapper }),
    input,
    fetcher,
    changeOwner: () => {
      identity = { ...identity, owner: { ...owner, id: '99' }, revision: 1 };
      for (const notify of listeners) notify();
    },
  };
}
const request = {
  amountUsdCents: '2000',
  payCurrency: 'usdttrc20' as const,
  providers: ['nowpayments' as const],
};

test('clearing the amount while payment preparation starts never sends an empty preview request', async () => {
  const f = displayPreview();
  let operation = Promise.resolve(null) as Promise<unknown>;
  act(() => {
    operation = f.result.current.prepare(request);
    f.rerender({ ...f.input, amountUsdCents: null });
  });
  await advance(1);
  expect(f.fetcher).not.toHaveBeenCalled();
  await expect(operation).resolves.toMatchObject({ ok: false, error: { kind: 'aborted' } });
});

test('a saved preparation callback cannot read a cleared amount or a new account', async () => {
  const f = displayPreview();
  const { prepare } = f.result.current;
  f.rerender({ ...f.input, amountUsdCents: null });
  await expect(prepare(request)).resolves.toMatchObject({ ok: false, error: { kind: 'aborted' } });
  f.rerender(f.input);
  const oldOwnerPrepare = f.result.current.prepare;
  act(f.changeOwner);
  await expect(oldOwnerPrepare(request)).resolves.toMatchObject({
    ok: false,
    error: { kind: 'aborted' },
  });
  expect(f.fetcher).not.toHaveBeenCalled();
});

test.each(['currency', 'capability source'] as const)(
  'a changed %s invalidates a preparation already waiting for its quote',
  async (changed) => {
    const f = displayPreview();
    const pending = Promise.withResolvers<Response>();
    f.fetcher.mockReturnValue(pending.promise);
    let operation = Promise.resolve(null) as Promise<unknown>;
    act(() => {
      operation = f.result.current.prepare(request);
    });
    await advance(0);
    expect(f.fetcher).toHaveBeenCalledOnce();
    f.rerender({
      ...f.input,
      paused: true,
      ...(changed === 'currency'
        ? { payCurrency: 'usdcsol' as const }
        : { source: { ...f.input.source, nowpayments: {} } }),
    });
    await act(async () => {
      pending.resolve(Response.json({ ok: true, data: previewData(request) }));
      await pending.promise;
    });
    await expect(operation).resolves.toMatchObject({ ok: false, error: { kind: 'aborted' } });
  },
);

function displayPanel() {
  const create = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'business' } });
  const preview = vi
    .fn()
    .mockImplementation((input) => Promise.resolve({ ok: true, data: previewData(input) }));
  const first: AuthResult<PaymentCapabilities> = { ok: true, data: capabilities };
  const actions = { capabilities: vi.fn().mockResolvedValue(first), create };
  function content(caps = first) {
    return (
      <ConsoleTestProvider>
        <PaymentTopupPanel
          capabilities={caps}
          actions={actions}
          stripeCapabilities={{ ok: true, data: stripeCapabilities }}
          stripeActions={{ create: vi.fn() }}
          loadPreview={preview}
          scope="preparation-panel"
        />
      </ConsoleTestProvider>
    );
  }
  const view = render(content());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '25.00' } });
  fireEvent.click(checkoutFor('crypto'));
  return { ...view, content, create, preview };
}

test.each(['not yet read', 'already ready'] as const)(
  'a disabled capability delivered at confirmation prevents NOW creation when the quote is %s',
  async (quote) => {
    const tab = mockCheckoutTab();
    const f = displayPanel();
    if (quote === 'already ready') {
      await advance(300);
      await advance(1);
      expect(
        f.preview.mock.calls.filter(([input]) => input.providers?.includes('nowpayments')),
      ).toHaveLength(1);
    }
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
      f.rerender(f.content({ ok: true, data: { ...capabilities, enabled: false } }));
    });
    await advance(1);
    expect(f.create).not.toHaveBeenCalled();
    expect(tab.close).toHaveBeenCalled();
  },
);

test('withdrawing the clicked network cancels its pending quote and prevents a late checkout', async () => {
  const tab = mockCheckoutTab();
  const f = displayPanel();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.preview>>>();
  f.preview.mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: 'USDC · Solana' }));
  await advance(1);
  const input = { ...request, payCurrency: 'usdcsol' as const, amountUsdCents: '2500' };
  expect(f.preview).toHaveBeenCalledExactlyOnceWith(input);
  const transport = vi
    .mocked(fetch)
    .mock.calls.find(
      ([, init]) =>
        typeof init?.body === 'string' && JSON.parse(init.body).payCurrency === input.payCurrency,
    );
  const signal = transport?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  f.rerender(
    f.content({
      ok: true,
      data: {
        ...capabilities,
        paymentOptions: capabilities.paymentOptions.filter(
          (option) => option.payCurrency !== input.payCurrency,
        ),
      },
    }),
  );
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    pending.resolve({ ok: true, data: previewData(input) });
    await pending.promise;
  });
  await advance(1);
  expect(tab.close).toHaveBeenCalledOnce();
  expect(f.create).not.toHaveBeenCalled();
  expect(readPaymentIntent(paymentIntentScope(owner))).toBeNull();
});

test('normal payment preparation may pause automatic quotes and still create exactly the confirmed intent', async () => {
  mockCheckoutTab();
  const f = displayPanel();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.preview>>>();
  f.preview.mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await advance(1);
  expect(f.preview).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox')).toBeDisabled();
  await act(async () => {
    pending.resolve({ ok: true, data: previewData({ ...request, amountUsdCents: '2500' }) });
    await pending.promise;
  });
  await advance(1);
  expect(f.create).toHaveBeenCalledExactlyOnceWith({
    key: expect.any(String),
    amountUsdCents: '2500',
    payCurrency: 'usdttrc20',
    feeMode: 'deduct',
  });
});

test('closing the NOW tab during quote preparation never creates or saves an intent and leaves an explicit retry', async () => {
  const popup = mockCheckoutTab();
  const f = displayPanel();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.preview>>>();
  f.preview.mockReturnValue(pending.promise);
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await advance(1);
  expect(f.preview).toHaveBeenCalledOnce();
  Object.defineProperty(popup.tab, 'closed', { value: true, configurable: true });
  await act(async () => {
    pending.resolve({ ok: true, data: previewData({ ...request, amountUsdCents: '2500' }) });
    await pending.promise;
  });
  await advance(1);
  expect(f.create).not.toHaveBeenCalled();
  expect(readPaymentIntent(paymentIntentScope(owner))).toBeNull();
  expect(popup.replace).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
});

test('NOW cancelled quote preparation is silent and does not persist an execution intent', async () => {
  const popup = mockCheckoutTab();
  const f = displayPanel();
  f.preview.mockResolvedValue({ ok: false, error: { kind: 'aborted' } });
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await advance(1);
  expect(f.create).not.toHaveBeenCalled();
  expect(popup.close).toHaveBeenCalledOnce();
  expect(readPaymentIntent(paymentIntentScope(owner))).toBeNull();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
});
