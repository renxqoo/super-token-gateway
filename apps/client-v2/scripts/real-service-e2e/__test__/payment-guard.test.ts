import type { Route } from '@playwright/test';
import { expect, it, vi } from 'vitest';
import { preventRealPayments } from '../../../e2e/real/browser-diagnostics';

function guard() {
  type Context = Parameters<typeof preventRealPayments>[0];
  const route = vi.fn<Context['route']>().mockResolvedValue(null);
  const unroute = vi.fn<Context['unroute']>().mockResolvedValue(null);
  const addInitScript = vi.fn<Context['addInitScript']>().mockResolvedValue(null);
  const context = { route, unroute, addInitScript };
  return { context, route, unroute };
}
function request(method: string, url: string) {
  return {
    request: () => ({ method: () => method, url: () => url }),
    abort: vi.fn<Route['abort']>().mockResolvedValue(),
    continue: vi.fn<Route['continue']>().mockResolvedValue(),
  };
}
it.each([
  ['https://app.example/en/console/billing', 'POST'],
  ['https://core.example/oneaster/v1/billing/nowpayments/orders', 'POST'],
  ['https://core.example/api/user/stripe/pay', 'POST'],
  ['https://core.example/core/v1/billing/nowpayments/orders', 'POST'],
  ['https://core.example/core/v1/billing/stripe-test/orders', 'POST'],
  ['https://nowpayments.io/payment/?iid=123', 'GET'],
  ['https://checkout.stripe.com/c/pay/123', 'GET'],
])('payment safety guard rejects %s %s before sending it', async (address, method) => {
  const { context, route, unroute } = guard();
  const diagnostics: string[] = [];
  const remove = await preventRealPayments(context, diagnostics);
  const [[match, handler]] = route.mock.calls;
  expect(match(new URL(address))).toBe(true);
  const intercepted = request(method, address);
  await handler(intercepted);
  expect(intercepted.abort).toHaveBeenCalledExactlyOnceWith('blockedbyclient');
  expect(intercepted.continue).not.toHaveBeenCalled();
  expect(diagnostics).toEqual([
    'A real payment or checkout attempt was blocked before reaching its destination',
  ]);
  await remove();
  expect(unroute).toHaveBeenCalledExactlyOnceWith(match, handler);
});
it.each([
  'https://core.example/core/v1/billing/nowpayments/orders',
  'https://app.example/en/console/billing',
])('payment safety guard preserves GET reads for %s', async (address) => {
  const { context, route } = guard();
  const diagnostics: string[] = [];
  await preventRealPayments(context, diagnostics);
  const [[match, handler]] = route.mock.calls;
  expect(match(new URL(address))).toBe(true);
  const intercepted = request('GET', address);
  await handler(intercepted);
  expect(intercepted.continue).toHaveBeenCalledOnce();
  expect(intercepted.abort).not.toHaveBeenCalled();
  expect(diagnostics).toEqual([]);
});
it('payment safety guard leaves login and opaque preview lifecycle routes available', async () => {
  const { context, route } = guard();
  await preventRealPayments(context, []);
  const [[match]] = route.mock.calls;
  for (const path of [
    '/api/console/billing/preview',
    '/en/console/recharges',
    '/en/login',
    '/core/v1/auth/login',
    '/core/v1/auth/logout',
    '/api/content-preview',
    '/api/content-preview/exit',
  ])
    expect(match(new URL(path, 'https://app.example'))).toBe(false);
});

it('the payment form is blocked before React can submit', async () => {
  const { context } = guard();
  await preventRealPayments(context, []);
  const [[install]] = context.addInitScript.mock.calls;
  window.location.href = 'https://app.example/en/console/billing';
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  const submit = vi.fn();
  const added = vi.spyOn(window, 'addEventListener');
  install();
  document.addEventListener('submit', submit);
  try {
    const form = document.createElement('form');
    document.body.append(form);
    const event = new Event('submit', { bubbles: true, cancelable: true });
    expect(form.dispatchEvent(event)).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      'A real payment form submission was blocked before reaching the application',
    );
    form.remove();
  } finally {
    document.removeEventListener('submit', submit);
    consoleError.mockRestore();
    for (const [name, listener, options] of added.mock.calls)
      window.removeEventListener(name, listener, options);
    added.mockRestore();
    window.location.href = 'http://localhost:3000';
  }
});
