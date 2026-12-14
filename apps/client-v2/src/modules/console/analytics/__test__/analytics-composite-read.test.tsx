import { act, renderHook, waitFor } from '@testing-library/react';
import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { AccountQueryProvider, accountQueryKey, useAccountQueryScope } from '../../../../lib/query';
import type { AuthError } from '../../../auth';
import { ConsoleRecoveryProvider } from '../../account';
import {
  consoleReadFailure,
  createConsoleRequest,
  type ConsoleRequest,
} from '../../service/server';
import { createAnalyticsService } from '../server';
import { useAnalyticsQuery } from '../query';
import type { CoreAnalyticsData } from '../core-analytics-contract';

const owner = { id: '42', issuer: 'https://core.example' };
const query = { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z', page: 1, size: 20 };
const previous: CoreAnalyticsData = {
  query,
  total: '1',
  totals: { requests: '1', chargeMicro: '17' },
  trend: { ok: false, error: { kind: 'timeout' } },
  items: [
    {
      id: '1',
      requestId: 'old-request',
      model: 'org/model',
      chargeMicro: '17',
      inputTokens: '2',
      outputTokens: '3',
      durationMs: 120,
      createdAt: '2026-11-01T00:01:00Z',
    },
  ],
};
const values: Record<string, unknown> = {
  stat: { quota: '7', quota_credits: '0.0007', quota_per_usd: 1000000 },
  logs: {
    page: 1,
    size: 20,
    total: 2,
    items: [
      {
        id: 2,
        request_id: 'fresh-request',
        quota: '7',
        quota_credits: '0.0007',
        quota_per_usd: 1000000,
      },
    ],
  },
  trends: {
    schema_version: '1',
    scope: 'personal',
    view: 'overview',
    window: {
      start_timestamp: 1793491200,
      end_timestamp: 1793577600,
      interval: 'day',
      timezone: 'UTC',
      bounds: '[start,end)',
      time_basis: 'native_hour_start',
    },
    quota_per_usd: '1000000',
    has_records: false,
    source: {
      name: 'native_hourly_quota_data',
      bucket_seconds: 3600,
      freshness: 'delayed_no_completeness_watermark',
      ledger: false,
    },
    summary: null,
    series: [],
    models: [],
  },
};
type Failures = Partial<
  Record<'stat' | 'logs' | 'trends', { status: number; code?: string; invalid?: boolean }>
>;

function fixture(failures: Failures) {
  const upstream = vi.fn<typeof fetch>((input) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const endpoint = url.pathname.split('/').at(-1);
    const branch = endpoint === 'stat' || endpoint === 'logs' ? endpoint : 'trends';
    const failure = failures[branch];
    if (failure?.invalid) return Promise.resolve(Response.json({ data: null }));
    const response = failure
      ? Response.json(
          { error: { code: failure.code ?? `${branch}_failure`, message: 'Read failed' } },
          { status: failure.status },
        )
      : Response.json({ data: values[branch] });
    return Promise.resolve(response);
  });
  const request = createConsoleRequest(
    { accessToken: 'fixture-token', upstreamUrl: owner.issuer, timeoutMs: 1000 },
    upstream,
  );
  const fetcher = vi.fn<typeof fetch>(async () => {
    const result = await createAnalyticsService(request).load(query);
    return result.ok ? Response.json(result) : consoleReadFailure(result.error);
  });
  vi.stubGlobal('fetch', fetcher);
  let current: ReturnType<typeof useAccountQueryScope> | undefined;
  const recovery = Promise.withResolvers<void>();
  const recover = vi.fn(() => recovery.promise);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  function Capture() {
    const scope = useAccountQueryScope();
    useLayoutEffect(() => {
      current = scope;
    }, [scope]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <Capture />
        <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
      </AccountQueryProvider>
    );
  }
  const seed = {
    owner,
    query,
    result: { ok: true as const, data: previous },
    dataUpdatedAt: Date.now(),
  };
  const view = renderHook(() => useAnalyticsQuery(query, seed), { wrapper: Provider });
  const scope = () => {
    if (!current) throw new Error('Missing scope');
    return current;
  };
  const otherKey = accountQueryKey(scope().epoch, ['unrelated-private-resource']);
  scope().client.setQueryData(otherKey, { authorized: true });
  return { view, scope, fetcher, upstream, recover, otherKey };
}

afterEach(() => vi.unstubAllGlobals());

test.each([
  { stat: 503, logs: 403, trends: 503, status: 403 },
  { stat: 503, logs: 404, trends: 503, status: 404 },
  { stat: 503, logs: 200, trends: 403, status: 403 },
  { stat: 200, logs: 503, trends: 403, status: 403 },
])(
  'analytics stat$stat logs$logs trend$trends cannot expose old totals after resource $status',
  async ({ stat, logs, trends, status }) => {
    const failures: Failures = Object.fromEntries(
      Object.entries({ stat, logs, trends })
        .filter(([, value]) => value !== 200)
        .map(([branch, value]) => [branch, { status: value }]),
    );
    const f = fixture(failures);
    expect(f.view.result.current.data).toEqual(previous);
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.error?.httpStatus).toBe(status));
    expect(f.view.result.current.data).toBeUndefined();
    expect(f.scope().enabled).toBe(true);
    expect(f.scope().epoch).toBe(0);
    expect(f.scope().client.getQueryData(f.otherKey)).toEqual({ authorized: true });
    expect(f.recover).not.toHaveBeenCalled();
    await act(() => f.scope().client.invalidateQueries());
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(f.upstream).toHaveBeenCalledTimes(3);
    delete failures.stat;
    delete failures.logs;
    delete failures.trends;
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.data?.totals?.chargeMicro).toBe('7'));
    expect(f.view.result.current.data?.items[0].requestId).toBe('fresh-request');
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.scope().client.getQueryData(f.otherKey)).toEqual({ authorized: true });
  },
);

test.each([
  { stat: 503, logs: 401, trends: 503 },
  { stat: 503, logs: 200, trends: 401 },
  { stat: 200, logs: 503, trends: 401 },
  { stat: 403, logs: 401, trends: 503 },
  { stat: 404, logs: 401, trends: 503 },
  { stat: 403, logs: 200, trends: 401 },
  { stat: 200, logs: 404, trends: 401 },
  { stat: 401, logs: 200, trends: 403 },
])(
  'analytics stat$stat logs$logs trend$trends must recover identity instead of only rejecting the resource',
  async ({ stat, logs, trends }) => {
    const f = fixture(
      Object.fromEntries(
        Object.entries({ stat, logs, trends })
          .filter(([, value]) => value !== 200)
          .map(([branch, value]) => [branch, { status: value }]),
      ),
    );
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.recover).toHaveBeenCalledOnce());
    expect(f.recover).toHaveBeenCalledWith(expect.objectContaining({ kind: 'unauthenticated' }));
    expect(f.view.result.current.data).toBeUndefined();
    expect(f.scope().enabled).toBe(false);
    expect(f.scope().client.getQueryData(f.otherKey)).toBeUndefined();
    await act(() => f.scope().client.invalidateQueries());
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(f.upstream).toHaveBeenCalledTimes(3);
  },
);

test.each([
  { status: 404, kind: 'business' },
  { status: 503, kind: 'network' },
  { status: 200, invalid: true, kind: 'invalid-response' },
])(
  'analytics trend $kind remains local and delivers fresh real totals and rows',
  async (failure) => {
    const f = fixture({ trends: failure });
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.data?.totals?.chargeMicro).toBe('7'));
    expect(f.view.result.current.data).toMatchObject({
      totals: { requests: '2', chargeMicro: '7' },
      items: [{ requestId: 'fresh-request', chargeMicro: '7' }],
      trend: { ok: false, error: { kind: failure.kind } },
    });
    expect(f.view.result.current.error).toBeNull();
    expect(f.scope().enabled).toBe(true);
    expect(f.recover).not.toHaveBeenCalled();
    expect(f.fetcher).toHaveBeenCalledOnce();
  },
);

test.each([
  { failures: { trends: { status: 404 }, stat: { status: 503 } }, status: 503, branch: 'stat' },
  { failures: { trends: { status: 404 }, logs: { status: 503 } }, status: 503, branch: 'logs' },
  {
    failures: { trends: { status: 403, code: 'origin_denied' } },
    status: 403,
    branch: 'origin_denied',
  },
  {
    failures: { trends: { status: 403, code: 'origin_denied' }, stat: { status: 503 } },
    status: 503,
    branch: 'stat',
  },
  {
    failures: { stat: { status: 403, code: 'origin_denied' }, logs: { status: 503 } },
    status: 403,
    branch: 'origin_denied',
  },
  {
    failures: { trends: { status: 503 }, stat: { status: 429 }, logs: { status: 503 } },
    status: 429,
    branch: 'stat',
  },
])(
  'analytics local trend404 and origin errors preserve old DTO and primary error order: $branch/$status',
  async ({ failures, status, branch }) => {
    const f = fixture(failures);
    await act(() => f.view.result.current.refresh());
    await waitFor(() => expect(f.view.result.current.error?.httpStatus).toBe(status));
    expect(f.view.result.current.error?.upstreamCode).toBe(
      branch === 'origin_denied' ? branch : `${branch}_failure`,
    );
    expect(f.view.result.current.data).toEqual(previous);
    expect(f.scope().enabled).toBe(true);
    expect(f.scope().epoch).toBe(0);
    expect(f.scope().client.getQueryData(f.otherKey)).toEqual({ authorized: true });
    expect(f.recover).not.toHaveBeenCalled();
  },
);

test('a log failure keeps the new overview and removes the previous records', async () => {
  const f = fixture({ logs: { status: 503 } });
  await act(() => f.view.result.current.refresh());
  await waitFor(() =>
    expect(f.view.result.current.data).toMatchObject({
      totals: null,
      items: [],
      recordsError: { httpStatus: 503 },
      trend: { ok: true, data: { totals: null } },
    }),
  );
  expect(f.view.result.current.error).toBeNull();
});

test.each([
  [{ kind: 'forbidden' }, { kind: 'network' }, { kind: 'session-changed' }],
  [{ kind: 'business', httpStatus: 404 }, { kind: 'session-changed' }, { kind: 'network' }],
] satisfies [AuthError, AuthError, AuthError][])(
  'analytics session change takes precedence over simultaneous primary resource refusal: %j / %j / %j',
  async (stat, logs, trends) => {
    const errors: Record<string, AuthError> = { stat, logs, dashboard: trends };
    const request = vi.fn<ConsoleRequest>(({ path }) =>
      Promise.resolve({ ok: false, error: errors[path.split('/').at(-1) ?? ''] }),
    );
    expect(await createAnalyticsService(request).load(query)).toEqual({
      ok: false,
      error: { kind: 'session-changed' },
    });
  },
);

test('analytics trend timeout keeps real primary totals and rows without fabricated trend data', async () => {
  const request = vi.fn<ConsoleRequest>(({ path }) =>
    Promise.resolve(
      path.endsWith('/dashboard')
        ? { ok: false, error: { kind: 'timeout' } }
        : { ok: true, data: values[path.split('/').at(-1) ?? ''] },
    ),
  );
  expect(await createAnalyticsService(request).load(query)).toMatchObject({
    ok: true,
    data: {
      totals: { requests: '2', chargeMicro: '7' },
      items: [{ requestId: 'fresh-request', chargeMicro: '7' }],
      trend: { ok: false, error: { kind: 'timeout' } },
    },
  });
});
