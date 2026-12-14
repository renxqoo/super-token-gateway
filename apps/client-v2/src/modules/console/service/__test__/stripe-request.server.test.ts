import { afterEach, expect, test, vi } from 'vitest';
import { createConsoleRequest } from '../create-console-request.server';
import type { ConsoleRequestInput } from '../console-contract';

const access = {
  accessToken: 'private-session',
  upstreamUrl: 'https://api.example/prefix',
  timeoutMs: 100,
  origin: 'https://oneaster.ai',
};
afterEach(() => vi.useRealTimers());

test.each([
  { path: '/api/user/topup/info', method: 'GET' },
  { path: '/api/user/stripe/pay', method: 'POST' },
  { path: '/admin/v1/system-settings', method: 'GET' },
  { path: '/api/v1/billing/../admin', method: 'GET' },
])('non-console path whitelist rejects %j before fetch', async (value) => {
  const fetcher = vi.fn<typeof fetch>();
  const input: ConsoleRequestInput = { path: '/api/v1/billing/payment-capabilities' };
  Object.assign(input, value);
  expect(await createConsoleRequest(access, fetcher)(input)).toEqual({
    ok: false,
    error: { kind: 'forbidden' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('billing checkout POST forwards Origin and Authorization to /api/v1 path', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ checkout_url: 'https://checkout.stripe.com/c/pay/1' }));
  expect(
    await createConsoleRequest(
      access,
      fetcher,
    )({
      path: '/api/v1/billing-accounts/ba-1/point-orders/ord-1/checkout',
      method: 'POST',
      body: { provider: 'stripe', method: 'card' },
    }),
  ).toEqual({ ok: true, data: { checkout_url: 'https://checkout.stripe.com/c/pay/1' } });
  const [[url, options]] = fetcher.mock.calls;
  expect(url instanceof URL ? url.href : null).toBe(
    'https://api.example/prefix/api/v1/billing-accounts/ba-1/point-orders/ord-1/checkout',
  );
  expect(options).toMatchObject({
    method: 'POST',
    cache: 'no-store',
    redirect: 'manual',
    headers: { Authorization: 'Bearer private-session', Origin: 'https://oneaster.ai' },
  });
});

test('HTTP 302 redirect fails closed during checkout', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(null, {
      status: 302,
      headers: { location: 'https://checkout.stripe.com/c/pay/session' },
    }),
  );
  expect(
    await createConsoleRequest(
      access,
      fetcher,
    )({ path: '/api/v1/billing-accounts/ba-1/point-orders/ord-1/checkout', method: 'POST' }),
  ).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('response body that stalls is cancelled within request deadline', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{'));
    },
    cancel,
  });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  const pending = createConsoleRequest(
    access,
    fetcher,
  )({ path: '/api/v1/billing/payment-capabilities' });
  await vi.advanceTimersByTimeAsync(100);
  expect(await pending).toEqual({ ok: false, error: { kind: 'timeout' } });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
