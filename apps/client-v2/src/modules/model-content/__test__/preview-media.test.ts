import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { configureContentTransport } from '../../../lib/testing/configure-content-transport';
import { readPreviewMedia } from '../preview-media.server';
configureContentTransport();
const binding = '00000000-0000-4000-8000-000000000301';
const grant = 'private-media-grant-'.padEnd(64, 'g');
function request(method = 'GET') {
  return new Request(`https://app.test/api/content-preview/media/${binding}`, { method });
}
function upstream(body: BodyInit | null = 'image', status = 200, contentType = 'image/png') {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': contentType,
      'Content-Length': '5',
      ETag: '"media"',
      'Accept-Ranges': 'bytes',
    },
  });
}
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.test');
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(upstream()));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
test('private media forwards only a validated binding, Bearer and supported conditional request headers', async () => {
  const incoming = request();
  incoming.headers.set('Range', 'bytes=1-4');
  incoming.headers.set('If-Range', '"media"');
  incoming.headers.set('Cookie', 'secret=value');
  const response = await readPreviewMedia(incoming, binding, grant);
  expect(await response.text()).toBe('image');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('etag')).toBe('"media"');
  const [[url, options]] = vi.mocked(fetch).mock.calls;
  expect(new URL(url instanceof Request ? url.url : url).href).toBe(
    `https://cms.test/v1/preview/media/${binding}`,
  );
  const headers = new Headers(options?.headers);
  expect(headers.get('Authorization')).toBe(`Bearer ${grant}`);
  expect(headers.get('Range')).toBe('bytes=1-4');
  expect(headers.get('Cookie')).toBeNull();
  expect(options).toMatchObject({
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'manual',
    referrerPolicy: 'no-referrer',
  });
});
test.each([
  ['HEAD', 200],
  ['GET', 304],
  ['GET', 416],
] as const)('%s media status %s has no body and cancels the source', async (method, status) => {
  const cancel = vi.fn();
  const source =
    status === 304 ? upstream(null, status) : upstream(new ReadableStream({ cancel }), status);
  vi.mocked(fetch).mockResolvedValue(source);
  const response = await readPreviewMedia(request(method), binding, grant);
  expect(response.status).toBe(status);
  expect(await response.text()).toBe('');
  if (status !== 304) expect(cancel).toHaveBeenCalledTimes(1);
});
test.each([401, 403, 404, 500, 302])(
  'upstream %s is private failure instead of a redirect or body',
  async (status) => {
    vi.mocked(fetch).mockResolvedValue(upstream('private', status));
    const response = await readPreviewMedia(request(), binding, grant);
    expect(response.status).toBe(status >= 500 || status === 302 ? 503 : status);
    expect(await response.text()).not.toContain('private');
  },
);
test.each(['image/svg+xml', 'text/html', 'application/json', 'image/x-icon'])(
  'active or unregistered media MIME %s cannot be served from the application origin',
  async (mime) => {
    vi.mocked(fetch).mockResolvedValue(upstream('<script>private</script>', 200, mime));
    const response = await readPreviewMedia(request(), binding, grant);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('<script>');
  },
);
test.each(['../private', 'not-a-uuid'])(
  'untrusted media binding %s never reaches CMS',
  async (id) => {
    expect((await readPreviewMedia(request(), id, grant)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  },
);
test('an invalid grant never reaches CMS', async () => {
  expect((await readPreviewMedia(request(), binding, 'short')).status).toBe(401);
  expect(fetch).not.toHaveBeenCalled();
});
test('downstream cancellation releases the upstream stream and deadline', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  vi.mocked(fetch).mockResolvedValue(upstream(new ReadableStream({ cancel })));
  const response = await readPreviewMedia(request(), binding, grant);
  await response.body?.cancel();
  await Promise.resolve();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
test('a stalled private stream cannot live beyond the shared total deadline', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  vi.mocked(fetch).mockResolvedValue(upstream(new ReadableStream({ cancel })));
  const response = await readPreviewMedia(request(), binding, grant);
  const reading = expect(response.text()).rejects.toThrow('Preview media unavailable');
  await vi.advanceTimersByTimeAsync(20000);
  await reading;
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
