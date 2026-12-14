import { expect, test } from 'vitest';
import { callAuthAction } from '../call-auth-action';

test('server actions return their discriminated result inside a transition', async () => {
  expect(await callAuthAction(() => Promise.resolve({ ok: true, data: null }))).toEqual({
    ok: true,
    data: null,
  });
});

test('transport rejection never exposes the internal exception message', async () => {
  expect(await callAuthAction(() => Promise.reject(new Error('private host and token')))).toEqual({
    ok: false,
    error: { kind: 'network' },
  });
});
