import { expect, test, vi } from 'vitest';
import { readKeys } from '../server';
import { runConsoleQuery, type ConsoleRequest } from '../../service/server';

vi.mock('../../service/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runConsoleQuery: vi.fn(),
}));

test('key SSR reads the owned service directly and stamps completion time without a browser request', async () => {
  const owner = { id: '42', issuer: 'https://core.example' };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn<ConsoleRequest>().mockImplementation(() => {
    clock.mockReturnValue(2000);
    return Promise.resolve({ ok: true, data: { items: [], total: 0, page: 1, size: 20 } });
  });
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  expect(await readKeys(owner)).toEqual({
    owner,
    result: { ok: true, data: { items: [], total: '0', page: 1, size: 20 } },
    dataUpdatedAt: 2000,
  });
  expect(runConsoleQuery).toHaveBeenCalledExactlyOnceWith(expect.any(Function), false, owner);
  expect(request).toHaveBeenCalledExactlyOnceWith({
    path: '/oneaster/v1/keys',
    query: { page: '1', size: '20' },
  });
});
