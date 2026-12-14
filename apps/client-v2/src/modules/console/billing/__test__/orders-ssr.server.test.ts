import { expect, test, vi } from 'vitest';
import { readPaymentOrder, readTopupOrders } from '../server';
import { runConsoleQuery, type ConsoleRequest } from '../../service/server';
import { rawOrder } from './payment-fixtures';

vi.mock('../../service/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runConsoleQuery: vi.fn(),
}));
const owner = { id: rawOrder.user_id, issuer: 'https://core.example' };

test('NOW SSR directly reads the real service and stamps the completed owner/result without a local HTTP hop', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn<ConsoleRequest>().mockImplementation(() => {
    clock.mockReturnValue(2000);
    return Promise.resolve({ ok: true, data: rawOrder });
  });
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  expect(await readPaymentOrder(owner, rawOrder.id)).toMatchObject({
    owner,
    result: { ok: true, data: { id: rawOrder.id, userId: owner.id, feeMode: 'deduct' } },
    dataUpdatedAt: 2000,
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: `/oneaster/v1/billing/nowpayments/orders/${rawOrder.id}`,
  });
  expect(runConsoleQuery).toHaveBeenCalledWith(expect.any(Function), false, owner);
});
test('unified SSR directly reads the native history endpoint with exact pagination and no fabricated rows', async () => {
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValue({ ok: true, data: { page: 2, page_size: 20, total: 20, items: [] } });
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  const value = await readTopupOrders(owner, { page: 2, size: 20 });
  expect(value).toMatchObject({
    owner,
    result: { ok: true, data: { page: 2, size: 20, total: 20, items: [] } },
  });
  expect(value.dataUpdatedAt).toBeGreaterThan(0);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/api/user/topup/self',
    query: { p: '2', page_size: '20' },
  });
  expect(runConsoleQuery).toHaveBeenCalledWith(expect.any(Function), false, owner);
});
test('NOW SSR rejects a valid order owned by another user', async () => {
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValue({ ok: true, data: { ...rawOrder, user_id: '43' } });
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  expect(await readPaymentOrder(owner, rawOrder.id)).toMatchObject({
    owner,
    result: { ok: false, error: { kind: 'session-changed' } },
  });
});
