import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../../service/server';
import { createAnalyticsService } from '../create-analytics-service.server';
import { exportRequests } from '../export-requests.server';

const query = { from: '2026-10-01T00:00:00Z', to: '2026-10-02T00:00:00Z', page: 1, size: 20 };
const money = { quota: '1', quota_credits: '0.0001', quota_per_usd: 1000000 };
const consume = { ...money, id: 2, type: 2, model_name: 'wanted' };

test('request consumption scope is sent upstream before pagination so account activity never becomes request charges', async () => {
  const request = vi.fn<ConsoleRequest>((input) => {
    if (input.path.endsWith('/dashboard'))
      return Promise.resolve({ ok: false, error: { kind: 'network' } });
    if (input.path.endsWith('/stat')) return Promise.resolve({ ok: true, data: money });
    const items =
      input.query?.type === '2'
        ? [consume]
        : [{ ...money, id: 1, type: 1 }, consume, { ...money, id: 3, type: 7 }];
    return Promise.resolve({ ok: true, data: { page: 1, size: 20, total: items.length, items } });
  });
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: { total: '1', items: [{ id: '2', chargeMicro: '1' }] },
  });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/logs',
    query: {
      type: '2',
      start_timestamp: '1790812800',
      end_timestamp: '1790899199',
      page: '1',
      size: '20',
    },
  });
});

test.each([1, 3, 4, 5, 6, 7])(
  'a returned non-consumption type %s never appears as a usage charge',
  async (type) => {
    const request = vi.fn<ConsoleRequest>((input) =>
      Promise.resolve({
        ok: true,
        data: input.path.endsWith('/stat')
          ? money
          : {
              items: [{ ...consume, type }],
              page: 1,
              size: 20,
              total: 1,
            },
      }),
    );
    expect(await createAnalyticsService(request).load(query)).toMatchObject({
      ok: true,
      data: { items: [] },
    });
  },
);

test('CSV applies the same upstream consumption scope without pagination', async () => {
  const fetcher = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response('\ufeffnative_log_id\r\n2\r\n', {
        headers: {
          'content-type': 'text/csv',
          'content-disposition': 'attachment; filename="oneaster-logs.csv"',
          'x-oneaster-export-rows': '1',
        },
      }),
    ),
  );
  expect(
    (
      await exportRequests(
        {
          upstreamUrl: 'https://api.example/gateway-test',
          accessToken: 'session',
          timeoutMs: 1000,
        },
        query,
        fetcher,
      )
    ).ok,
  ).toBe(true);
  const url = fetcher.mock.calls[0]?.[0];
  expect(url instanceof URL ? url.searchParams.get('type') : null).toBe('2');
  expect(url instanceof URL ? url.searchParams.has('page') : true).toBe(false);
});
