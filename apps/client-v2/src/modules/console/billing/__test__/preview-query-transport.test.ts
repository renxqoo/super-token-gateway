import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readProviderPreview, parseProviderPreview, previewQueryKey } from '../preview-query';
import { previewData } from '../testing';

const owner = { id: '42', issuer: 'https://core.example' };
const input = { amountUsdCents: '2000', payCurrency: 'usdttrc20' as const };
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test.each(['top-level', 'nested'] as const)(
  '%s temporary preview failure returns without automatically repeating the request',
  async (location) => {
    const failure = { ok: false, error: { kind: 'network' } };
    const result =
      location === 'top-level'
        ? failure
        : { ok: true, data: { ...input, methods: { stripe: failure } } };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json(result)));
    vi.stubGlobal('fetch', fetcher);
    const operation = readProviderPreview(owner, input, {
      provider: 'stripe',
      signal: new AbortController().signal,
    });
    const rejected = expect(operation).rejects.toMatchObject({ kind: 'network' });
    await rejected;
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15000);
    expect(fetcher).toHaveBeenCalledOnce();
  },
);
test('a channel business failure is thrown without recursive handling of another channel or retry', async () => {
  const data = previewData(input);
  data.methods.nowpayments = {
    ok: false,
    error: { kind: 'business', upstreamCode: 'invalid_amount' },
  };
  expect(parseProviderPreview(data, 'stripe', input)).toMatchObject({ provider: 'stripe' });
  expect(() => parseProviderPreview(data, 'nowpayments', input)).toThrow();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, data }));
  vi.stubGlobal('fetch', fetcher);
  await expect(
    readProviderPreview(owner, input, {
      provider: 'nowpayments',
      signal: new AbortController().signal,
    }),
  ).rejects.toMatchObject({ kind: 'business', upstreamCode: 'invalid_amount' });
  expect(fetcher).toHaveBeenCalledOnce();
});
test('Stripe query identity is independent of network while NOWPayments remains network-specific', () => {
  const other = { ...input, payCurrency: 'usdcsol' as const };
  expect(previewQueryKey(owner, 'stripe', input)).toEqual(previewQueryKey(owner, 'stripe', other));
  expect(previewQueryKey(owner, 'nowpayments', input)).not.toEqual(
    previewQueryKey(owner, 'nowpayments', other),
  );
  expect(previewQueryKey({ ...owner, id: '43' }, 'stripe', input)).not.toEqual(
    previewQueryKey(owner, 'stripe', input),
  );
});

test.each([
  ['2000', `${'9'.repeat(101)}.0000`],
  ['2000', '900719925474.0992'],
  ['49', '1.0000'],
  ['100000000', '1.0000'],
])(
  'a Stripe quote outside the checkout limits for %s cents and %s credits cannot reach the payment button',
  async (amountUsdCents, expectedCredits) => {
    const request = { ...input, amountUsdCents };
    const data = previewData(request);
    const { stripe } = data.methods;
    if (!stripe?.ok) throw new Error('Missing Stripe fixture');
    stripe.data.checkoutRequest.amount = 1;
    stripe.data.expectedCredits = expectedCredits;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, data })),
    );
    await expect(
      readProviderPreview(owner, request, {
        provider: 'stripe',
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  },
);
