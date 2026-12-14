import { expect, test, vi } from 'vitest';
import { createCore } from '../service/core.server';
import { access } from './gateway-fixture';

test('Playground forwards the current page language to Core', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ success: true, data: {} }));
  const core = createCore({ ...access, locale: 'ar' }, new AbortController().signal, { fetcher });
  const response = await core.request('/oneaster/v1/model-catalog');
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept-language')).toBe('ar');
  await response.body?.cancel();
});
