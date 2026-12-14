import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readRealPaymentCapabilities } from '../../../e2e/real/billing-readonly';

const { account } = vi.hoisted(() => ({
  account: { username: 'readonly-test-account', password: 'private-test-password' },
}));
vi.mock('../config', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  readRealAccount: () => account,
}));
const token = `oas_${'x'.repeat(43)}`;
const capabilities = {
  enabled: false,
  currency: 'usd',
  micro_per_usd_cent: '10000',
  min_amount_usd_cents: '500',
  max_amount_usd_cents: '100000',
};
let calls: { url: URL; init: RequestInit }[];
let capabilityResponse: () => Response;
let logoutResponse: () => Response;
beforeEach(() => {
  calls = [];
  capabilityResponse = () => Response.json({ success: true, data: capabilities });
  logoutResponse = () => Response.json({ success: true, data: null });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL, init: RequestInit) => {
      calls.push({ url, init });
      if (url.pathname === '/core/v1/auth/login')
        return Promise.resolve(
          Response.json({
            success: true,
            data: { access_token: token, expires_at: new Date(Date.now() + 60000).toISOString() },
          }),
        );
      if (url.pathname === '/core/v1/auth/logout') return Promise.resolve(logoutResponse());
      return Promise.resolve(capabilityResponse());
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
it('provider capability false is read from its authenticated endpoint without creating an order', async () => {
  expect(await readRealPaymentCapabilities('https://core.example')).toEqual({
    enabled: false,
    minAmountUsdCents: '500',
    maxAmountUsdCents: '100000',
  });
  expect(calls.map(({ url, init }) => [init.method, url.pathname])).toEqual([
    ['POST', '/core/v1/auth/login'],
    ['GET', '/core/v1/billing/nowpayments'],
    ['POST', '/core/v1/auth/logout'],
  ]);
  const { body } = calls[0].init;
  if (typeof body !== 'string') throw new Error('Expected a JSON credential request');
  expect(JSON.parse(body)).toEqual(account);
  expect(new Headers(calls[1].init.headers).get('Authorization')).toBe(`Bearer ${token}`);
  expect(new Headers(calls[2].init.headers).get('Authorization')).toBe(`Bearer ${token}`);
});
it('an enabled provider is not replaced by the generic status flag or a disabled fallback', async () => {
  capabilityResponse = () =>
    Response.json({ success: true, data: { ...capabilities, enabled: true } });
  expect((await readRealPaymentCapabilities('https://core.example')).enabled).toBe(true);
});
it.each([
  { success: false, data: capabilities },
  { success: true, data: { ...capabilities, enabled: 'false' } },
  { success: true, data: { ...capabilities, micro_per_usd_cent: '1000' } },
  { success: true, data: { ...capabilities, currency: 'CREDITS' } },
  { success: true, data: { ...capabilities, min_amount_usd_cents: '0' } },
  { success: true, data: { ...capabilities, max_amount_usd_cents: '499' } },
])(
  'malformed provider capabilities fail instead of being reported as disabled: %j',
  async (body) => {
    capabilityResponse = () => Response.json(body);
    await expect(readRealPaymentCapabilities('https://core.example')).rejects.toThrow();
    expect(calls.at(-1)?.url.pathname).toBe('/core/v1/auth/logout');
  },
);
it.each([401, 403, 500, 503])(
  'HTTP %i capabilities fail and still close the temporary session',
  async (status) => {
    capabilityResponse = () => Response.json({ success: false }, { status });
    await expect(readRealPaymentCapabilities('https://core.example')).rejects.toThrow();
    expect(calls.at(-1)?.url.pathname).toBe('/core/v1/auth/logout');
  },
);
it('capability network failure does not become disabled and still closes the session', async () => {
  capabilityResponse = () => {
    throw new Error('offline');
  };
  await expect(readRealPaymentCapabilities('https://core.example')).rejects.toThrow();
  expect(calls.at(-1)?.url.pathname).toBe('/core/v1/auth/logout');
});
it('session revocation failure is visible instead of hiding an unfinished lifecycle', async () => {
  logoutResponse = () => Response.json({ success: false }, { status: 503 });
  await expect(readRealPaymentCapabilities('https://core.example')).rejects.toThrow();
});
