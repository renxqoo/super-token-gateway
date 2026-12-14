import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMediaRequest } from '../media-request';
import { operations } from '../contract';
import { useGenerationConfirmation } from '../generation-confirmation';
import { createPlaygroundQueryHarness } from '../testing/query-provider';
import { accountQueryKey } from '../../../lib/query';
import { usePlaygroundHistory, usePlaygroundGeneration } from '../history-query';
import { historyQueryKey } from '../history-query-state';
import { useAnalyticsQuery } from '../../console/analytics/query';
import { analyticsQueryKey } from '../../console/analytics/cache';
import { useWalletQuery } from '../../console/billing/query';
import { walletQueryKey } from '../../console/billing/cache';
import {
  renderWithPlaygroundQuery,
  playgroundQueryOwner as owner,
} from '../testing/query-provider';

const model = { id: 'nano-banana-pro', name: 'Nano', slug: 'nano-banana-pro', locale: 'en' };
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());
function Subject() {
  const request = useMediaRequest('image', model, { owner });
  const wallet = useWalletQuery();
  const settled = request.items.length > 0 ? 'complete' : 'idle';
  return (
    <>
      <output>{wallet.data?.balanceMicro}</output>
      <output data-testid="execution">
        {request.error ?? (request.pending ? 'pending' : settled)}
      </output>
      <button onClick={() => void request.run(owner, 'prompt', { operation: operations.image })}>
        Generate
      </button>
    </>
  );
}

test('failed generation does not refresh the shared wallet or send a discarded wallet request', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation((input, init) =>
      Promise.resolve(
        init?.method === 'POST'
          ? new Response(null, { status: 500 })
          : Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '25000' } }),
      ),
    );
  vi.stubGlobal('fetch', fetcher);
  renderWithPlaygroundQuery(<Subject />);
  await screen.findByText('25000');
  act(() => screen.getByRole('button').click());
  await waitFor(() =>
    expect(['failed', 'uncertain']).toContain(screen.getByTestId('execution').textContent),
  );
  expect(fetcher.mock.calls.filter(([, init]) => init?.method !== 'POST')).toHaveLength(1);
});

function outputResponse(complete = true) {
  return Response.json(
    { items: [{ type: 'image', mime_type: 'image/png', data: btoa('image') }] },
    { headers: { 'X-OneAster-Recovery-Complete': String(complete) } },
  );
}

test.each(['failed', 'partial', 'malformed'] as const)(
  '%s media never refreshes a live wallet or issues a discarded read',
  async (state) => {
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() }),
    );
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      if (init?.method !== 'POST')
        return Promise.resolve(
          Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '25000' } }),
        );
      if (state === 'failed') return Promise.resolve(new Response(null, { status: 502 }));
      return Promise.resolve(
        state === 'partial' ? outputResponse(false) : Response.json({ items: [] }),
      );
    });
    vi.stubGlobal('fetch', fetcher);
    renderWithPlaygroundQuery(<Subject />);
    await screen.findByText('25000');
    act(() => screen.getByRole('button').click());
    await waitFor(() =>
      expect(['failed', 'uncertain']).toContain(screen.getByTestId('execution').textContent),
    );
    expect(
      fetcher.mock.calls.filter(([url]) =>
        requestPath(url).includes('/api/console/billing/wallet'),
      ),
    ).toHaveLength(1);
    expect(fetcher.mock.calls.some(([url]) => requestPath(url).includes('wallet=1'))).toBe(false);
  },
);

test('confirmed media completion refreshes both live wallet consumers through one shared read', async () => {
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() }),
  );
  let balances = 0;
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) =>
    Promise.resolve(
      init?.method === 'POST'
        ? outputResponse()
        : Response.json({
            ok: true,
            data: { userId: owner.id, balanceMicro: ++balances === 1 ? '25000' : '24000' },
          }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  renderWithPlaygroundQuery(
    <>
      <Subject />
      <Second />
    </>,
  );
  await screen.findByText('25000', { selector: 'output:not([data-testid])' });
  act(() => screen.getByRole('button').click());
  await screen.findByText('24000', { selector: 'output:not([data-testid])' });
  expect(screen.getByTestId('second')).toHaveTextContent('24000');
  expect(balances).toBe(2);
});

const target = {
  identity: owner,
  locale: model.locale,
  modelSlug: model.slug,
  expectedModelId: model.id,
  kind: 'image' as const,
};
const input = { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z', page: 1, size: 20 };
function analytics(query = input) {
  return {
    query,
    total: '0',
    totals: { requests: '0', chargeMicro: '0' },
    items: [],
    trend: { ok: true, data: { range: null, tokens: null, series: [] } },
  };
}

test('confirmation cancels uncached history, detail, wallet and all active analytics parameters before post-event reads', async () => {
  const pending = Promise.withResolvers<Response>();
  let confirmed = false;
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    if (!confirmed) {
      if (init?.signal) signals.push(init.signal);
      return pending.promise;
    }
    const path = requestPath(url);
    if (path.includes('/wallet'))
      return Promise.resolve(
        Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '24000' } }),
      );
    if (path.includes('/analytics')) {
      const page = Number(new URL(path, 'https://oneaster.example').searchParams.get('page'));
      return Promise.resolve(Response.json({ ok: true, data: analytics({ ...input, page }) }));
    }
    if (path.includes('/saved')) return Promise.resolve(Response.json(detail()));
    return Promise.resolve(Response.json({ items: [], next_cursor: null }));
  });
  vi.stubGlobal('fetch', fetcher);
  const f = createPlaygroundQueryHarness();
  const view = renderHook(
    () => ({
      confirm: useGenerationConfirmation(model, 'image'),
      history: usePlaygroundHistory(target),
      detail: usePlaygroundGeneration(target, 'saved'),
      wallet: useWalletQuery(),
      one: useAnalyticsQuery(input),
      two: useAnalyticsQuery({ ...input, page: 2 }),
    }),
    { wrapper: f.Provider },
  );
  expect(fetcher).toHaveBeenCalledTimes(5);
  const unrelated = accountQueryKey(f.scope().epoch, ['account', owner.issuer, owner.id, 'keys']);
  f.scope().client.setQueryData(unrelated, 'retained');
  confirmed = true;
  act(() => void view.result.current.confirm(owner));
  await waitFor(() => expect(view.result.current.wallet.data?.balanceMicro).toBe('24000'));
  await waitFor(() => expect(view.result.current.detail.data?.id).toBe('saved'));
  await waitFor(() => expect(view.result.current.one.data?.query.page).toBe(1));
  await waitFor(() => expect(view.result.current.two.data?.query.page).toBe(2));
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(10);
  expect(f.scope().client.getQueryState(unrelated)?.isInvalidated).toBe(false);
  pending.resolve(Response.json({ invalid: 'late' }));
  await act(async () => {
    await pending.promise;
  });
  expect(view.result.current.wallet.data?.balanceMicro).toBe('24000');
});
function detail() {
  return {
    id: 'saved',
    request_id: 'saved',
    model: model.id,
    kind: 'image',
    source: 'playground',
    operation: 'image.generate',
    status: 'succeeded',
    created_at: 1,
    updated_at: 1,
    task_id: null,
    prompt_excerpt: 'New',
    input_available: false,
    artifacts: [],
    failure: null,
    input: null,
  };
}

test('inactive confirmed resources become stale without HTTP and late completion cannot invalidate another issuer or epoch', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const f = createPlaygroundQueryHarness();
  const view = renderHook(() => useGenerationConfirmation(model, 'image'), { wrapper: f.Provider });
  const original = f.scope();
  const keys = [walletQueryKey(owner), analyticsQueryKey(owner), historyQueryKey(target)].map(
    (key) => accountQueryKey(original.epoch, key),
  );
  for (const key of keys) original.client.setQueryData(key, { retained: true });
  await act(async () => {
    view.result.current(owner);
    await Promise.resolve();
  });
  expect(keys.every((key) => original.client.getQueryState(key)?.isInvalidated)).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  const late = view.result.current;
  act(() =>
    f.identity({
      status: 'authenticated',
      owner: { ...owner, issuer: 'https://other.example' },
      revision: 1,
    }),
  );
  const next = f.scope();
  const nextKey = accountQueryKey(
    next.epoch,
    walletQueryKey({ ...owner, issuer: 'https://other.example' }),
  );
  next.client.setQueryData(nextKey, { retained: true });
  await act(async () => {
    late(owner);
    await Promise.resolve();
  });
  expect(next.client.getQueryState(nextKey)?.isInvalidated).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
});

function Second() {
  const wallet = useWalletQuery();
  return <output data-testid="second">{wallet.data?.balanceMicro}</output>;
}

function requestPath(request: RequestInfo | URL) {
  return request instanceof Request ? request.url : String(request);
}
