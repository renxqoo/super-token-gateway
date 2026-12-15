import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelQuotes } from '../../../server';
import { readQuoteResponse } from '../quote-response.server';

beforeEach(() => vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example.test'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test('valid JSON bytes without Content-Type cannot be accepted as an authoritative quote response', async () => {
  const upstream = new Response(new TextEncoder().encode('{"success":true,"data":[]}'));
  expect(upstream.headers.has('content-type')).toBe(false);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(upstream));
  expect(await getPublicModelQuotes()).toEqual({
    status: 'unavailable',
    reason: 'invalid-response',
  });
  expect(upstream.body?.locked).toBe(false);
});
test('a successful HTTP response with JSON metadata and no body stays unavailable', async () => {
  const upstream = new Response(null, { headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(upstream));
  expect(await getPublicModelQuotes()).toEqual({
    status: 'unavailable',
    reason: 'invalid-response',
  });
  expect(upstream.body).toBeNull();
});
test('a response reader started with an aborted signal discards queued bytes and releases its stream', async () => {
  let cancelled = false;
  const upstream = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"success":true,"data":[]}'));
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  const controller = new AbortController();
  controller.abort();
  await expect(readQuoteResponse(upstream, controller.signal)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
  expect(cancelled).toBe(true);
  expect(upstream.body?.locked).toBe(false);
});
