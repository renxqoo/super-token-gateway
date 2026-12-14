import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { accountQueryKey } from '../../../lib/query';
import { useWalletQuery } from '../../console/billing/query';
import { useGenerationConfirmation } from '../generation-confirmation';
import { usePlaygroundHistory } from '../history-query';
import { historyQueryKey } from '../history-query-state';
import { useMediaRequest } from '../media-request';
import { operations } from '../contract';
import {
  createPlaygroundQueryHarness,
  playgroundQueryOwner as owner,
} from '../testing/query-provider';
const model = { id: 'nano-banana-pro', name: 'Nano', slug: 'nano-banana-pro', locale: 'en' };
const target = {
  identity: owner,
  locale: model.locale,
  modelSlug: model.slug,
  expectedModelId: model.id,
  kind: 'image' as const,
};
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());
function outputResponse() {
  return Response.json(
    { items: [{ type: 'image', mime_type: 'image/png', data: btoa('image') }] },
    { headers: { 'X-OneAster-Recovery-Complete': 'true' } },
  );
}
test('confirmed Core model refreshes active locale and slug aliases while inactive aliases only become stale', async () => {
  const pending = Promise.withResolvers<Response>();
  let confirmed = false;
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
    if (!confirmed) {
      if (init?.signal) signals.push(init.signal);
      return pending.promise;
    }
    return Promise.resolve(Response.json({ items: [], next_cursor: null }));
  });
  vi.stubGlobal('fetch', fetcher);
  const f = createPlaygroundQueryHarness();
  const alias = { ...target, locale: 'fr', modelSlug: 'published-alias' };
  const view = renderHook(
    () => ({
      confirm: useGenerationConfirmation(model, 'image'),
      one: usePlaygroundHistory(target),
      two: usePlaygroundHistory(alias),
    }),
    { wrapper: f.Provider },
  );
  const scope = f.scope();
  const inactive = accountQueryKey(
    scope.epoch,
    historyQueryKey({ ...target, locale: 'de', modelSlug: 'inactive-alias' }),
  );
  const unrelated = [
    { ...target, expectedModelId: 'different-model' },
    { ...target, kind: 'video' as const },
    { ...target, identity: { ...owner, id: '43' } },
    { ...target, identity: { ...owner, issuer: 'https://other.example' } },
  ].map((value) => accountQueryKey(scope.epoch, historyQueryKey(value)));
  for (const key of [inactive, ...unrelated]) scope.client.setQueryData(key, { retained: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
  confirmed = true;
  act(() => void view.result.current.confirm(owner));
  await waitFor(() => expect(signals.every((signal) => signal.aborted)).toBe(true));
  await waitFor(() => expect(view.result.current.one.snapshot.phase).toBe('ready'));
  await waitFor(() => expect(view.result.current.two.snapshot.phase).toBe('ready'));
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(scope.client.getQueryState(inactive)?.isInvalidated).toBe(true);
  expect(unrelated.every((key) => scope.client.getQueryState(key)?.isInvalidated === false)).toBe(
    true,
  );
  pending.resolve(Response.json({ invalid: 'late' }));
});

test('a new generation after same-owner epoch recovery captures its new scope rather than the mount epoch', async () => {
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() }),
  );
  let walletReads = 0;
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
    if (init?.method === 'POST') return Promise.resolve(outputResponse());
    walletReads++;
    return Promise.resolve(
      Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '25000' } }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const f = createPlaygroundQueryHarness();
  const view = renderHook(
    () => ({ wallet: useWalletQuery(), media: useMediaRequest('image', model, { owner }) }),
    { wrapper: f.Provider },
  );
  await waitFor(() => expect(view.result.current.wallet.data?.balanceMicro).toBe('25000'));
  act(() => {
    const confirm = f.scope().rejectIdentity();
    confirm();
  });
  await waitFor(() => expect(walletReads).toBe(2));
  await waitFor(() => expect(view.result.current.wallet.isFetching).toBe(false));
  await act(() =>
    view.result.current.media.run(owner, 'New original intent', { operation: operations.image }),
  );
  await waitFor(() => expect(walletReads).toBe(3));
  expect(view.result.current.media.items).toHaveLength(1);
});

test('an old pending generation cannot refresh the recovered epoch while the following new intent can', async () => {
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() }),
  );
  const pending = Promise.withResolvers<Response>();
  let walletReads = 0;
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      if (init?.method === 'POST')
        return ++posts === 1 ? pending.promise : Promise.resolve(outputResponse());
      walletReads++;
      return Promise.resolve(
        Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '25000' } }),
      );
    }),
  );
  const f = createPlaygroundQueryHarness();
  const view = renderHook(
    () => ({ wallet: useWalletQuery(), media: useMediaRequest('image', model, { owner }) }),
    { wrapper: f.Provider },
  );
  await waitFor(() => expect(view.result.current.wallet.data?.balanceMicro).toBe('25000'));
  let generating: Promise<void> | undefined;
  act(() => {
    generating = view.result.current.media.run(owner, 'Old original intent', {
      operation: operations.image,
    });
  });
  await waitFor(() => expect(posts).toBe(1));
  act(() => {
    const confirm = f.scope().rejectIdentity();
    confirm();
  });
  await waitFor(() => expect(walletReads).toBe(2));
  await waitFor(() => expect(view.result.current.wallet.isFetching).toBe(false));
  await act(async () => {
    pending.resolve(outputResponse());
    await generating;
  });
  expect(walletReads).toBe(2);
  await act(() =>
    view.result.current.media.run(owner, 'New original intent', { operation: operations.image }),
  );
  await waitFor(() => expect(walletReads).toBe(3));
  expect(posts).toBe(2);
});

test('text confirmation changes account usage and wallet freshness without invalidating media history of the same Core model', async () => {
  const { walletQueryKey } = await import('../../console/billing/cache');
  const { analyticsQueryKey } = await import('../../console/analytics/cache');
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const f = createPlaygroundQueryHarness();
  const view = renderHook(() => useGenerationConfirmation(model), { wrapper: f.Provider });
  const scope = f.scope();
  const media = [target, { ...target, kind: 'video' as const }].map((value) =>
    accountQueryKey(scope.epoch, historyQueryKey(value)),
  );
  const account = [walletQueryKey(owner), analyticsQueryKey(owner)].map((value) =>
    accountQueryKey(scope.epoch, value),
  );
  for (const key of [...media, ...account]) scope.client.setQueryData(key, { retained: true });
  await act(async () => {
    view.result.current(owner);
    await Promise.resolve();
  });
  expect(account.every((key) => scope.client.getQueryState(key)?.isInvalidated)).toBe(true);
  expect(media.every((key) => scope.client.getQueryState(key)?.isInvalidated === false)).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});
