import { expect, it, vi } from 'vitest';
import { createAnalyticsService } from '../service/create-analytics-service.server';
const query = { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z', page: 1, size: 20 };
it('uses full native log count and stat instead of page totals or fabricated balances', async () => {
  const request = vi.fn(({ path }) =>
    Promise.resolve({
      ok: true as const,
      data: (
        {
          stat: { quota: '12345', quota_credits: '1.2345', quota_per_usd: 1000000 },
          logs: {
            page: 1,
            size: 20,
            total: 42,
            items: [
              {
                id: 9,
                created_at: 1793491200,
                model_name: 'gpt',
                type: 2,
                quota: '12345',
                quota_credits: '1.2345',
                quota_per_usd: 1000000,
                prompt_tokens: 3,
                completion_tokens: 4,
                use_time: 2,
              },
            ],
          },
        } as Record<string, unknown>
      )[path.split('/').at(-1) ?? ''],
    }),
  );
  const result = await createAnalyticsService(request).load(query);
  expect(result).toMatchObject({
    ok: true,
    data: {
      total: '42',
      totals: { requests: '42', chargeMicro: '12345' },
      items: [
        {
          id: '9',

          chargeMicro: '12345',

          durationMs: 2000,
        },
      ],
    },
  });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/dashboard',
    query: {
      view: 'overview',
      start_timestamp: '1793491200',
      end_timestamp: '1793577600',
      interval: 'day',
      timezone: 'UTC',
    },
  });
});
