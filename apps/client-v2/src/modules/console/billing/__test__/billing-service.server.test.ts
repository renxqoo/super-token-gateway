import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../service/server';
import { createBillingService } from '../server';
const wallet = {
  balance_credits: '1.0001',
  currency: 'CREDITS',
  credits_per_usd: 100,
  quota_per_usd: 1000000,
};
function requestFor(balance: unknown = wallet, account: unknown = { id: '9007199254740993' }) {
  return vi.fn<ConsoleRequest>(({ path }) =>
    Promise.resolve({
      ok: true,
      data: ({ account, wallet: balance } as Record<string, unknown>)[path.split('/').at(-1) ?? ''],
    }),
  );
}
test('wallet preserves identity strings and exact native balance without invented reserves', async () => {
  const request = requestFor();
  expect(await createBillingService(request).wallet()).toEqual({
    ok: true,
    data: {
      userId: '9007199254740993',
      balanceMicro: '10001',
    },
  });
  expect(request.mock.calls.map(([input]) => input.path).toSorted()).toEqual([
    '/oneaster/v1/account',
    '/oneaster/v1/wallet',
  ]);
});
test.each([
  null,
  { ...wallet, balance_credits: 1 },
  { ...wallet, balance_credits: '01.0001' },
  { ...wallet, balance_credits: '1.001' },
  { ...wallet, balance_credits: '-1.0000' },
  { ...wallet, currency: 'USD' },
  { ...wallet, credits_per_usd: 1 },
  { ...wallet, quota_per_usd: 100 },
])('wallet rejects malformed accounting evidence %j', async (value) => {
  expect(await createBillingService(requestFor(value)).wallet()).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});
test.each([null, { id: '0' }, { id: '01' }, { id: 1.5 }])(
  'wallet rejects invalid native identity %j',
  async (identity) => {
    expect((await createBillingService(requestFor(wallet, identity)).wallet()).ok).toBe(false);
  },
);
test('old ledger has no equivalent live accounting and does not fetch or fabricate entries', async () => {
  const request = vi.fn<ConsoleRequest>();
  expect(await createBillingService(request).ledger({ page: 1, size: 20 })).toEqual({
    ok: false,
    error: { kind: 'forbidden' },
  });
  expect(request).not.toHaveBeenCalled();
});
test.each([
  null,
  undefined,
  [],
  'page=1',
  1,
  {},
  { page: 0, size: 20 },
  { page: 1000001, size: 20 },
  { page: 1, size: 101 },
  { page: 1.5, size: 20 },
])(
  'an untrusted ledger argument resolves to a validation result without an upstream request: %j',
  async (input) => {
    const request = vi.fn<ConsoleRequest>();
    await expect(createBillingService(request).ledger(input)).resolves.toEqual({
      ok: false,
      error: { kind: 'validation' },
    });
    expect(request).not.toHaveBeenCalled();
  },
);
