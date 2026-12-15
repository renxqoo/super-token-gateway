import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../../service/server';
import { createAnalyticsService } from '../create-analytics-service.server';

const query = { from: '2026-10-01T12:00:00Z', to: '2026-10-04T00:00:00Z', page: 2, size: 20 };
const money = { quota: '33', quota_credits: '0.0033', quota_per_usd: 1000000 };
function trend() {
  return {
    start_timestamp: 1790856000,
    end_timestamp: 1791072000,
    interval: 'day',
    timezone: 'UTC',
    quota_per_usd: 1000000,
    source: {
      name: 'native_hourly_quota_data',
      bucket_seconds: 3600,
      freshness: 'delayed_no_completeness_watermark',
      ledger: false,
    },
    summary: { ...money, count: '6', token_used: '34' },
    series: [
      {
        bucket_start: 1790812800,
        quota: '22',
        quota_credits: '0.0022',
        count: '5',
        token_used: '30',
      },
      {
        bucket_start: 1790899200,
        quota: '11',
        quota_credits: '0.0011',
        count: '1',
        token_used: '4',
      },
    ],
    models: [{ model_name: 'wanted', ...money, count: '6', token_used: '34' }],
  };
}
function overviewFixture(value: unknown) {
  if (value === null || typeof value !== 'object') return value;
  const { start_timestamp, end_timestamp, interval, timezone, quota_per_usd, ...result } =
    Object.fromEntries(Object.entries(value));
  return {
    ...result,
    schema_version: '1',
    scope: 'personal',
    view: 'overview',
    window: {
      start_timestamp,
      end_timestamp,
      interval,
      timezone,
      bounds: '[start,end)',
      time_basis: 'native_hour_start',
    },
    quota_per_usd: String(quota_per_usd),
    has_records: result.summary !== null,
  };
}
function requestFor(value: unknown = trend(), total = 9) {
  return vi.fn<ConsoleRequest>(({ path }) => {
    if (path.endsWith('/dashboard'))
      return Promise.resolve({ ok: true, data: overviewFixture(value) });
    if (path.endsWith('/stat')) return Promise.resolve({ ok: true, data: money });
    return Promise.resolve({ ok: true, data: { page: 2, size: 20, total, items: [] } });
  });
}
test('Token curves use native daily totals without filling absent days or losing the full log count', async () => {
  expect(await createAnalyticsService(requestFor()).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '9', chargeMicro: '33' },
      trend: {
        ok: true,
        data: {
          tokens: '34',
          series: [
            { start: '2026-10-01T00:00:00.000Z', tokens: '30', requests: '5', chargeMicro: '22' },
            { start: '2026-10-02T00:00:00.000Z', tokens: '4', requests: '1', chargeMicro: '11' },
          ],
          models: [{ model: 'wanted', requests: '6', tokens: '34', chargeMicro: '33' }],
        },
      },
    },
  });
});
test('trend models are sorted descending by quota while preserving integrity checks', async () => {
  const multi = {
    ...trend(),
    summary: {
      quota: '40',
      quota_credits: '0.0040',
      quota_per_usd: 1000000,
      count: '9',
      token_used: '90',
    },
    series: [
      {
        bucket_start: 1790812800,
        quota: '40',
        quota_credits: '0.0040',
        count: '9',
        token_used: '90',
      },
    ],
    models: [
      {
        model_name: 'low-model',
        quota: '5',
        quota_credits: '0.0005',
        count: '2',
        token_used: '10',
      },
      { model_name: 'tie-a', quota: '10', quota_credits: '0.0010', count: '3', token_used: '30' },
      {
        model_name: 'top-model',
        quota: '15',
        quota_credits: '0.0015',
        count: '1',
        token_used: '20',
      },
      { model_name: 'tie-b', quota: '10', quota_credits: '0.0010', count: '3', token_used: '30' },
    ],
  };
  expect(await createAnalyticsService(requestFor(multi)).load(query)).toMatchObject({
    ok: true,
    data: {
      trend: {
        ok: true,
        data: {
          models: [
            { model: 'top-model', chargeMicro: '15', requests: '1', tokens: '20' },
            { model: 'tie-a', chargeMicro: '10', requests: '3', tokens: '30' },
            { model: 'tie-b', chargeMicro: '10', requests: '3', tokens: '30' },
            { model: 'low-model', chargeMicro: '5', requests: '2', tokens: '10' },
          ],
        },
      },
    },
  });
});
test('empty Token aggregation never claims zero consumption records', async () => {
  expect(
    await createAnalyticsService(
      requestFor({ ...trend(), summary: null, series: [], models: [] }, 10),
    ).load(query),
  ).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '10' },
      trend: { ok: true, data: { tokens: null, series: [], models: [] } },
    },
  });
});
test('real zero Token aggregation is retained as a point rather than becoming missing data', async () => {
  const zero = { quota: '0', quota_credits: '0.0000', count: '0', token_used: '0' };
  expect(
    await createAnalyticsService(
      requestFor({
        ...trend(),
        summary: zero,
        series: [{ bucket_start: 1790812800, ...zero }],
        models: [{ model_name: 'wanted', ...zero }],
      }),
    ).load(query),
  ).toMatchObject({
    ok: true,
    data: { trend: { ok: true, data: { tokens: '0', series: [{ tokens: '0' }] } } },
  });
});
test.each([
  null,
  { ...trend(), start_timestamp: 1790859600 },
  { ...trend(), end_timestamp: 1791068400 },
  { ...trend(), interval: 'hour' },
  { ...trend(), timezone: 'Asia/Shanghai' },
  { ...trend(), quota_per_usd: 100 },
  { ...trend(), source: { ...trend().source, ledger: true } },
  { ...trend(), series: null },
  { ...trend(), models: null },
  { ...trend(), summary: { ...trend().summary, count: 6 } },
  { ...trend(), summary: { ...trend().summary, token_used: '-1' } },
  { ...trend(), summary: { ...trend().summary, quota_credits: '0.0034' } },
  { ...trend(), summary: null },
  { ...trend(), series: [] },
  { ...trend(), models: [] },
  { ...trend(), series: [null] },
  { ...trend(), series: [{ ...trend().series[0], bucket_start: -1 }] },
  { ...trend(), series: [{ ...trend().series[0], bucket_start: 1790812801 }] },
  { ...trend(), series: [{ ...trend().series[0], bucket_start: 1790726400 }] },
  { ...trend(), series: [{ ...trend().series[0], bucket_start: 1791072000 }] },
  { ...trend(), series: [trend().series[0], trend().series[0]] },
  { ...trend(), series: [{ ...trend().series[0], token_used: '35' }, trend().series[1]] },
  { ...trend(), models: [null] },
  { ...trend(), models: [{ ...trend().models[0], model_name: '' }] },
  { ...trend(), models: [trend().models[0], trend().models[0]] },
  { ...trend(), models: [{ ...trend().models[0], token_used: 'garbage' }] },
  { ...trend(), models: [{ ...trend().models[0], count: '7' }] },
])(
  'malformed or inconsistent Token aggregation remains an explicit error while logs stay readable %#',
  async (value) => {
    expect(await createAnalyticsService(requestFor(value)).load(query)).toMatchObject({
      ok: true,
      data: {
        totals: { requests: '9' },
        trend: { ok: false, error: { kind: 'invalid-response' } },
      },
    });
  },
);
test('model scope reaches both native trend and log APIs under their distinct parameter names', async () => {
  const request = requestFor();
  expect(await createAnalyticsService(request).load({ ...query, model: 'wanted' })).toMatchObject({
    ok: true,
    data: { trend: { ok: true, data: { tokens: '34' } } },
  });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/dashboard',
    query: {
      view: 'overview',
      start_timestamp: '1790856000',
      end_timestamp: '1791072000',
      interval: 'day',
      timezone: 'UTC',
      model: 'wanted',
    },
  });
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/logs/stat',
    query: {
      start_timestamp: '1790856000',
      end_timestamp: '1791071999',
      model_name: 'wanted',
      type: '2',
    },
  });
  expect(
    await createAnalyticsService(requestFor()).load({ ...query, model: 'other' }),
  ).toMatchObject({
    ok: true,
    data: { trend: { ok: false, error: { kind: 'invalid-response' } } },
  });
});
test('ranges without a complete UTC hour show empty aggregation without issuing an invalid trend query', async () => {
  const request = requestFor();
  expect(
    await createAnalyticsService(request).load({
      ...query,
      from: '2026-10-01T12:05:00Z',
      to: '2026-10-01T12:55:00Z',
    }),
  ).toMatchObject({
    ok: true,
    data: { trend: { ok: true, data: { range: null, tokens: null, series: [], models: [] } } },
  });
  expect(request.mock.calls.map(([input]) => input.path)).toEqual([
    '/oneaster/v1/logs/stat',
    '/oneaster/v1/logs',
  ]);
});
test.each(['unauthenticated', 'session-changed', 'forbidden'] as const)(
  'trend %s denies the entire resource rather than leaving unauthorized log data visible',
  async (kind) => {
    const request = vi.fn<ConsoleRequest>(({ path }) =>
      Promise.resolve(
        path.endsWith('/dashboard')
          ? { ok: false, error: { kind } }
          : {
              ok: true,
              data: path.endsWith('/stat') ? money : { page: 2, size: 20, total: 9, items: [] },
            },
      ),
    );
    expect(await createAnalyticsService(request).load(query)).toEqual({
      ok: false,
      error: { kind },
    });
  },
);
