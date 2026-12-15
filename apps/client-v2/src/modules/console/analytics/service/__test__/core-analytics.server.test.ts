import { expect, test, vi } from 'vitest';
import type { ConsoleRequest } from '../../../service/server';
import { createAnalyticsService } from '../create-analytics-service.server';
const query = { from: '2026-10-01T00:00:00Z', to: '2026-10-08T00:00:00Z', page: 2, size: 20 };
const charge = {
  quota: '9007199254740993',
  quota_credits: '900719925474.0993',
  quota_per_usd: 1000000,
};
const record = {
  id: 7,
  model_name: 'test/model',
  created_at: 1790812800,
  quota: '1',
  quota_credits: '0.0001',
  quota_per_usd: 1000000,
};
function upstream(overrides: Record<string, unknown> = {}) {
  return vi.fn<ConsoleRequest>(({ path }) =>
    Promise.resolve({
      ok: true,
      data: (
        {
          stat: charge,
          logs: { page: 2, size: 20, total: 121, items: [{ ...record, ...overrides }] },
        } as Record<string, unknown>
      )[path.split('/').at(-1) ?? ''],
    }),
  );
}
test('full range statistic retains values above Number precision and missing tokens stay unavailable', async () => {
  const request = upstream();
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: {
        requests: '121',
        chargeMicro: '9007199254740993',
      },
      total: '121',
      items: [
        {
          id: '7',
          requestId: null,
          inputTokens: null,
          outputTokens: null,
          durationMs: null,
          chargeMicro: '1',
        },
      ],
    },
  });
  expect(request.mock.calls.map(([input]) => input.query)).toEqual([
    {
      start_timestamp: '1790812800',
      end_timestamp: '1791417600',
      view: 'overview',
      interval: 'day',
      timezone: 'UTC',
    },
    { start_timestamp: '1790812800', end_timestamp: '1791417599', type: '2' },
    {
      start_timestamp: '1790812800',
      end_timestamp: '1791417599',
      page: '2',
      size: '20',
      type: '2',
    },
  ]);
});
test('a negative output Token count hides only the affected request in the dashboard', async () => {
  const request = vi.fn<ConsoleRequest>(({ path }) =>
    Promise.resolve({
      ok: true,
      data: path.endsWith('/stat')
        ? charge
        : {
            page: 2,
            size: 20,
            total: 121,
            items: [
              { ...record, id: 12, request_id: 'argon-request', completion_tokens: -38 },
              { ...record, id: 19, completion_tokens: 377 },
              { ...record, id: 19, completion_tokens: 9 },
            ],
          },
    }),
  );
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '121', chargeMicro: '9007199254740993' },
      total: '121',
      items: [{ id: '19', outputTokens: '377' }],
    },
  });
});
test.each([
  { id: 0 },
  { id: 1.5 },
  { model_name: 1 },
  { quota: 1 },
  { quota_credits: '0.0002' },
  { quota_per_usd: 100 },
  { created_at: 'garbage' },
  { request_id: 7 },
  { request_id: 'x'.repeat(65) },
  { request_id: 'bad\nrequest' },
  { request_id: ' request ' },
  { prompt_tokens: '1.2' },
  { use_time: 1.5 },
])('a malformed request is hidden and the upstream total is preserved: %j', async (override) => {
  expect(await createAnalyticsService(upstream(override)).load(query)).toMatchObject({
    ok: true,
    data: { total: '121', items: [] },
  });
});
test.each([
  { ...query, page: 0 },
  { ...query, size: 101 },
  { ...query, from: 'bad' },
  { ...query, to: query.from },
  { ...query, page: 10001 },
])('invalid ranges never reach the gateway %j', async (input) => {
  const request = upstream();
  expect(await createAnalyticsService(request).load(input)).toEqual({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(request).not.toHaveBeenCalled();
});
test.each([{ state: 'unknown' }, { billingState: 'settled' }])(
  'unsupported legacy execution filters do not silently broaden results %j',
  async (input) => {
    const request = upstream();
    expect(await createAnalyticsService(request).load({ ...query, ...input })).toEqual({
      ok: false,
      error: { kind: 'validation' },
    });
    expect(request).not.toHaveBeenCalled();
  },
);
test('upstream failures propagate without fallback', async () => {
  const request = vi
    .fn<ConsoleRequest>()
    .mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } });
  expect(await createAnalyticsService(request).load(query)).toEqual({
    ok: false,
    error: { kind: 'unauthenticated' },
  });
});
test('signed native quota is retained exactly without a floating point conversion', async () => {
  const request = vi.fn<ConsoleRequest>(({ path }) =>
    Promise.resolve({
      ok: true,
      data: (
        {
          stat: { quota: '-1', quota_credits: '-0.0001', quota_per_usd: 1000000 },
          logs: {
            page: 2,
            size: 20,
            total: 1,
            items: [{ ...record, quota: '-1', quota_credits: '-0.0001' }],
          },
        } as Record<string, unknown>
      )[path.split('/').at(-1) ?? ''],
    }),
  );
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: { totals: { chargeMicro: '-1' }, items: [{ chargeMicro: '-1' }] },
  });
});
test('minimal native log projections retain money and count while missing timestamps and request IDs stay null', async () => {
  const request = vi.fn<ConsoleRequest>(({ path }) =>
    Promise.resolve({
      ok: true,
      data: (
        {
          stat: charge,
          logs: {
            page: 2,
            size: 20,
            total: 1,
            items: [{ id: 7, quota: '1', quota_credits: '0.0001', quota_per_usd: 1000000 }],
          },
        } as Record<string, unknown>
      )[path.split('/').at(-1) ?? ''],
    }),
  );
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '1', chargeMicro: '9007199254740993' },
      items: [{ id: '7', model: null, createdAt: null, chargeMicro: '1' }],
    },
  });
});
