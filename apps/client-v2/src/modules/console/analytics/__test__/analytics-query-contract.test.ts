import { expect, test } from 'vitest';
import { parseAnalyticsData } from '../analytics-query-contract';
import { defaultAnalyticsQuery, parseAnalyticsParameters } from '../core-analytics-query';

const query = {
  from: '2026-11-01T00:00:00Z',
  to: '2026-11-02T00:00:00Z',
  page: 1,
  size: 20,
};

const basePayload = {
  query,
  totals: { requests: '1', chargeMicro: '10' },
  total: '1',
  items: [
    {
      id: '1',
      requestId: 'req-1',
      model: 'gpt-4o',
      chargeMicro: '10',
      inputTokens: '4',
      outputTokens: '6',
      durationMs: 100,
      createdAt: '2026-11-01T01:00:00Z',
    },
  ],
  trend: {
    ok: true,
    data: {
      range: { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' },
      tokens: '10',
      series: [
        {
          start: '2026-11-01T00:00:00.000Z',
          tokens: '10',
          requests: '1',
          chargeMicro: '10',
        },
      ],
      models: [
        {
          model: 'gpt-4o',
          requests: '1',
          tokens: '10',
          chargeMicro: '10',
        },
      ],
    },
  },
};

test('parseAnalyticsData preserves bucket requests/chargeMicro and trend models when present and allows legacy omission', () => {
  expect(parseAnalyticsData(basePayload, query)).toEqual(basePayload);
  const legacyPayload = {
    ...basePayload,
    trend: {
      ok: true,
      data: {
        range: basePayload.trend.data.range,
        tokens: '10',
        series: [{ start: '2026-11-01T00:00:00.000Z', tokens: '10' }],
      },
    },
  };
  expect(parseAnalyticsData(legacyPayload, query)).toEqual(legacyPayload);
});

test.each([
  {
    name: 'invalid bucket requests',
    mutate: (payload: typeof basePayload) => ({
      ...payload,
      trend: {
        ok: true,
        data: {
          ...payload.trend.data,
          series: [{ ...payload.trend.data.series[0], requests: '-1' }],
        },
      },
    }),
  },
  {
    name: 'invalid bucket chargeMicro',
    mutate: (payload: typeof basePayload) => ({
      ...payload,
      trend: {
        ok: true,
        data: {
          ...payload.trend.data,
          series: [{ ...payload.trend.data.series[0], chargeMicro: '1.5' }],
        },
      },
    }),
  },
  {
    name: 'duplicate model summaries',
    mutate: (payload: typeof basePayload) => ({
      ...payload,
      trend: {
        ok: true,
        data: {
          ...payload.trend.data,
          models: [payload.trend.data.models[0], payload.trend.data.models[0]],
        },
      },
    }),
  },
  {
    name: 'empty model name',
    mutate: (payload: typeof basePayload) => ({
      ...payload,
      trend: {
        ok: true,
        data: {
          ...payload.trend.data,
          models: [{ ...payload.trend.data.models[0], model: '' }],
        },
      },
    }),
  },
  {
    name: 'non-array models',
    mutate: (payload: typeof basePayload) => ({
      ...payload,
      trend: {
        ok: true,
        data: {
          ...payload.trend.data,
          models: 'invalid',
        },
      },
    }),
  },
])('parseAnalyticsData rejects $name', ({ mutate }) => {
  expect(() => parseAnalyticsData(mutate(basePayload), query)).toThrow();
});

test('defaultAnalyticsQuery and parseAnalyticsParameters validate query inputs and defaults', () => {
  const now = Date.parse('2026-11-23T00:00:00.000Z');
  expect(defaultAnalyticsQuery(now)).toEqual({
    from: '2026-11-16T00:00:00.000Z',
    to: '2026-11-23T00:00:00.000Z',
    page: 1,
    size: 20,
  });

  const valid = new URLSearchParams({
    from: '2026-11-16T00:00:00.000Z',
    to: '2026-11-23T00:00:00.000Z',
    page: '2',
    size: '50',
    model: 'gpt-4o',
  });
  expect(parseAnalyticsParameters(valid)).toEqual({
    from: '2026-11-16T00:00:00.000Z',
    to: '2026-11-23T00:00:00.000Z',
    page: 2,
    size: 50,
    model: 'gpt-4o',
  });

  expect(parseAnalyticsParameters(new URLSearchParams({ page: '0' }))).toBeNull();
  expect(parseAnalyticsParameters(new URLSearchParams({ unknown: '1' }))).toBeNull();
  expect(
    parseAnalyticsParameters(
      new URLSearchParams([
        ['page', '1'],
        ['page', '2'],
      ]),
    ),
  ).toBeNull();
});
