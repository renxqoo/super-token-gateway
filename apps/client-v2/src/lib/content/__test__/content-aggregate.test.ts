import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readPublicEnvelope } from '../server';
import { configureContentTransport } from '../../testing/configure-content-transport';
configureContentTransport();
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://content.oneaster.test');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function response(revision: string, data: Record<string, unknown>) {
  return Response.json(
    { contractVersion: 'oneaster-public.v3', locale: 'en', revision, data },
    { headers: { ETag: `"${revision}"` } },
  );
}
test('an aggregate body has one revision and requires only its public request', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      response('a'.repeat(64), { model: { title: 'A' }, related: [{ title: 'B' }] }),
    );
  vi.stubGlobal('fetch', fetcher);
  const result = await readPublicEnvelope('/v1/public/models/model-a', { locale: 'en' });
  expect(result).toMatchObject({
    revision: 'a'.repeat(64),
    data: { model: { title: 'A' }, related: [{ title: 'B' }] },
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(
    new URL(
      fetcher.mock.calls[0][0] instanceof Request
        ? fetcher.mock.calls[0][0].url
        : fetcher.mock.calls[0][0],
    ).href,
  ).toBe('https://content.oneaster.test/v1/public/models/model-a?locale=en');
});
test('independent requests may observe a newer committed aggregate without frozen publication state', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response('a'.repeat(64), { title: 'A' }))
    .mockResolvedValueOnce(response('b'.repeat(64), { title: 'B' }));
  vi.stubGlobal('fetch', fetcher);
  expect((await readPublicEnvelope('/v1/public/home', { locale: 'en' })).revision).toBe(
    'a'.repeat(64),
  );
  expect((await readPublicEnvelope('/v1/public/home', { locale: 'en' })).revision).toBe(
    'b'.repeat(64),
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});
test('a response with no body cannot be reused from an unowned ETag cache', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 304, headers: { ETag: '"old"' } })),
  );
  await expect(readPublicEnvelope('/v1/public/home', { locale: 'en' })).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});
