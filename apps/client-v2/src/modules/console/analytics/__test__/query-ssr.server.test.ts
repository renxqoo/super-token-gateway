import { expect, test, vi } from 'vitest';
import { readAnalytics } from '../server';
import { runConsoleQuery, type ConsoleRequest } from '../../service/server';

vi.mock('../../service/server', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runConsoleQuery: vi.fn(),
}));

test('analytics SSR preserves the actual date and model parameters and completed timestamp on a denial', async () => {
  const owner = { id: '42', issuer: 'https://core.example' };
  const query = {
    from: '2026-11-01T00:00:00Z',
    to: '2026-11-02T00:00:00Z',
    page: 2,
    size: 5,
    model: 'org/model',
  };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn<ConsoleRequest>().mockImplementation(() => {
    clock.mockReturnValue(2000);
    return Promise.resolve({ ok: false, error: { kind: 'forbidden' } });
  });
  vi.mocked(runConsoleQuery).mockImplementation((operation) => operation(request));
  expect(await readAnalytics(owner, query)).toEqual({
    owner,
    query,
    result: { ok: false, error: { kind: 'forbidden' } },
    dataUpdatedAt: 2000,
  });
  expect(runConsoleQuery).toHaveBeenCalledExactlyOnceWith(expect.any(Function), false, owner);
  expect(request.mock.calls.map(([input]) => input.path)).toEqual([
    '/oneaster/v1/dashboard',
    '/oneaster/v1/logs/stat',
    '/oneaster/v1/logs',
  ]);
  expect(request.mock.calls[2]?.[0].query).toMatchObject({
    page: '2',
    size: '5',
    model_name: 'org/model',
  });
});
