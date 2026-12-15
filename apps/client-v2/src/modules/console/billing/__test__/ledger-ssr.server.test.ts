import { expect, test, vi } from 'vitest';
import { readLedger } from '../server';
import { runConsoleQuery, type ConsoleRequest } from '../../service/server';

vi.mock('../../service/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runConsoleQuery: vi.fn(),
}));

test('ledger SSR authenticates the owner but preserves forbidden without reading an unsupported upstream ledger', async () => {
  const owner = { id: '42', issuer: 'https://core.example' };
  vi.spyOn(Date, 'now').mockReturnValue(2000);
  const request = vi.fn<ConsoleRequest>();
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  expect(await readLedger(owner, { page: 1, size: 20 })).toEqual({
    owner,
    result: { ok: false, error: { kind: 'forbidden' } },
    dataUpdatedAt: 2000,
  });
  expect(runConsoleQuery).toHaveBeenCalledExactlyOnceWith(expect.any(Function), false, owner);
  expect(request).not.toHaveBeenCalled();
});
