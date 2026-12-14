import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { failureMessage, useMediaRequest } from '../media-request';
import { operations } from '../contract';

const identity = { id: '42', issuer: 'https://core.example' };
const model = { id: 'nano-banana-pro', name: 'Nano', slug: 'nano-banana-pro', locale: 'en' };
const options = { operation: operations.image, fields: { resolution: '1K', aspectRatio: '1:1' } };
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:result', revokeObjectURL: vi.fn() }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test('only verified wallet denial offers recharge, while provider and Key errors do not', () => {
  expect(failureMessage(402)).toBe('unavailable');
  expect(failureMessage(403, 'balance')).toBe('balance');
  expect(failureMessage(403, 'keyQuota')).toBe('denied');
  expect(failureMessage(503, 'unavailable')).toBe('unavailable');
});

test('explicit supplier rejection keeps its original query and never resubmits generation', async () => {
  let posts = 0;
  const fetcher = vi.fn((url, init) => {
    if (init.method === 'POST') {
      posts++;
      return Promise.resolve(
        Response.json(
          { ok: false },
          {
            status: 503,
            headers: {
              'X-OneAster-Playground-Error': 'unavailable',
              'X-OneAster-Request-ID': 'supplier_rejection',
            },
          },
        ),
      );
    }
    if (String(url).includes('result=1'))
      return Promise.resolve(
        Response.json(
          { ok: false },
          {
            status: 503,
            headers: { 'X-OneAster-Playground-Error': 'unavailable' },
          },
        ),
      );
    return Promise.resolve(
      Response.json({
        request_id: 'supplier_rejection',
        status: 'failed',
        result_available: true,
        billing_state: 'unknown',
        charge_quota: null,
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const { result } = renderHook(() => useMediaRequest('image', model));
  await act(() => result.current.run(identity, 'Blue bird', options));
  expect(result.current.error).toBe('unavailable');
  expect(result.current.hasRecovery).toBe(true);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('request='))).toHaveLength(0);
  await act(() => result.current.resume(identity));
  expect(result.current.error).toBe('unavailable');
  expect(posts).toBe(1);
  expect(
    fetcher.mock.calls.filter(([url]) => String(url).includes('request=supplier_rejection')),
  ).toHaveLength(2);
});
