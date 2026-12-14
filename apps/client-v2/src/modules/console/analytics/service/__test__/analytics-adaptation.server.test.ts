import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../../service/server';
import { createAnalyticsService } from '../create-analytics-service.server';

const query = {
  from: '2026-10-01T00:30:00.000000001Z',
  to: '2026-10-02T00:45:00Z',
  page: 1,
  size: 20,
  model: 'test/model',
};
const money = { quota: '13', quota_credits: '0.0013', quota_per_usd: 1000000 };
function requestFor(trendError = false) {
  return vi.fn<ConsoleRequest>(({ path }) => {
    if (path.endsWith('/dashboard'))
      return Promise.resolve(
        trendError
          ? { ok: false, error: { kind: 'timeout' } }
          : {
              ok: true,
              data: {
                schema_version: '1',
                scope: 'personal',
                view: 'overview',
                window: {
                  start_timestamp: 1790816400,
                  end_timestamp: 1790899200,
                  interval: 'day',
                  timezone: 'UTC',
                  bounds: '[start,end)',
                  time_basis: 'native_hour_start',
                },
                quota_per_usd: '1000000',
                has_records: true,
                source: {
                  name: 'native_hourly_quota_data',
                  bucket_seconds: 3600,
                  freshness: 'delayed_no_completeness_watermark',
                  ledger: false,
                },
                summary: {
                  quota: '13',
                  quota_credits: '0.0013',
                  count: '4',
                  token_used: '9007199254740993',
                },
                series: [
                  {
                    bucket_start: 1790812800,
                    quota: '13',
                    quota_credits: '0.0013',
                    count: '4',
                    token_used: '9007199254740993',
                  },
                ],
                models: [
                  {
                    model_name: 'test/model',
                    quota: '13',
                    quota_credits: '0.0013',
                    count: '4',
                    token_used: '9007199254740993',
                  },
                ],
              },
            },
      );
    if (path.endsWith('/stat')) return Promise.resolve({ ok: true, data: money });
    if (path.endsWith('/usage')) return Promise.resolve({ ok: true, data: { items: [] } });
    return Promise.resolve({
      ok: true,
      data: {
        page: 1,
        size: 20,
        total: 9,
        items: [
          {
            ...money,
            id: 1,
            request_id: 'real-request-id',
            type: 2,
            model_name: 'test/model',
            prompt_tokens: 3,
            completion_tokens: 0,
          },
        ],
      },
    });
  });
}
test('Token totals disappear and list ordinals masquerade as request IDs without native trend adaptation', async () => {
  const request = requestFor();
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '9', chargeMicro: '13' },
      items: [{ id: '1', requestId: 'real-request-id', outputTokens: '0' }],
      trend: {
        ok: true,
        data: {
          range: { from: '2026-10-01T01:00:00.000Z', to: '2026-10-02T00:00:00.000Z' },
          tokens: '9007199254740993',
          series: [
            {
              start: '2026-10-01T00:00:00.000Z',
              tokens: '9007199254740993',
              requests: '4',
              chargeMicro: '13',
            },
          ],
          models: [
            {
              model: 'test/model',
              requests: '4',
              tokens: '9007199254740993',
              chargeMicro: '13',
            },
          ],
        },
      },
    },
  });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/dashboard',
    query: {
      view: 'overview',
      start_timestamp: '1790816400',
      end_timestamp: '1790899200',
      interval: 'day',
      timezone: 'UTC',
      model: 'test/model',
    },
  });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/logs',
    query: {
      start_timestamp: '1790814601',
      end_timestamp: '1790901899',
      type: '2',
      model_name: 'test/model',
      page: '1',
      size: '20',
    },
  });
});
test('trend failures must not erase otherwise readable consumption records', async () => {
  expect(await createAnalyticsService(requestFor(true)).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '9' },
      trend: { ok: false, error: { kind: 'timeout' } },
      items: [{ requestId: 'real-request-id' }],
    },
  });
});

test.each([
  { status: 401, kind: 'unauthenticated' },
  { status: 403, kind: 'forbidden' },
] as const)(
  'malformed HTTP $status trend denials must not leave readable consumption data',
  async ({ status, kind }) => {
    const { createConsoleRequest } = await import('../../../service/server');
    const fetcher = vi.fn<typeof fetch>((url) => {
      if (!(url instanceof URL)) throw new Error('Expected a gateway URL');
      if (url.pathname.endsWith('/dashboard'))
        return Promise.resolve(Response.json({ success: false, data: null }, { status }));
      if (url.pathname.endsWith('/logs/stat'))
        return Promise.resolve(Response.json({ data: money }));
      return Promise.resolve(
        Response.json({
          data: {
            page: 1,
            size: 20,
            total: 1,
            items: [{ ...money, id: 1, request_id: 'must-not-remain-visible' }],
          },
        }),
      );
    });
    const request = createConsoleRequest(
      { upstreamUrl: 'https://gateway.example', accessToken: 'session', timeoutMs: 1000 },
      fetcher,
    );
    expect(await createAnalyticsService(request).load(query)).toEqual({
      ok: false,
      error: { kind, httpStatus: status },
    });
  },
);
