import { act, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AccountQueryProvider } from '../../../../lib/query';
import { useTopupPreview } from '../use-topup-preview';
import { previewData } from '../testing';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const owner = { id: '42', issuer: 'https://core.example' };
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}

test('a second disabled subscriber cannot cancel another subscriber preparing the same quote', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  const input = {
    amountUsdCents: '1000',
    rawAmount: '10',
    amountMode: 'preset' as const,
    payCurrency: 'usdttrc20' as const,
    source: { stripe: {}, nowpayments: {} },
    paused: true,
    stripeEnabled: true,
    nowEnabled: false,
  };
  let preview!: ReturnType<typeof useTopupPreview>;
  function First() {
    const current = useTopupPreview(input);
    useLayoutEffect(() => {
      preview = current;
    });
    return null;
  }
  function Second() {
    useTopupPreview(input);
    return null;
  }
  function content(second: boolean) {
    return (
      <AccountQueryProvider source={source}>
        <First />
        {second && <Second />}
      </AccountQueryProvider>
    );
  }
  const view = render(content(false));
  const request = {
    amountUsdCents: '1000',
    payCurrency: 'usdttrc20' as const,
    providers: ['stripe' as const],
  };
  let operation: ReturnType<typeof preview.prepare> | undefined;
  act(() => {
    operation = preview.prepare(request);
  });
  await settle();
  const signal = fetcher.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  view.rerender(content(true));
  expect(signal?.aborted).toBe(false);
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: previewData(request) }));
    await pending.promise;
  });
  await expect(operation).resolves.toMatchObject({ ok: true });
});
