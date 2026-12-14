import { expect, test } from 'vitest';
import { createAuthRequest } from '../create-auth-request.server';
import { environment, now, queueFetch, response } from '../../testing/auth-fixtures.server';

test('authentication request forwards the current page language to Core', async () => {
  const fetcher = queueFetch(response());
  await createAuthRequest(
    {
      upstreamUrl: environment.ONEASTER_API_ORIGIN,
      timeoutMs: 10_000,
      clientIp: '203.0.113.7',
      locale: 'ar',
    },
    fetcher,
    () => now,
  )({ endpoint: 'status' });
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept-language')).toBe('ar');
});
