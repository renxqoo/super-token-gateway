import { configureContentTransport } from '../../testing/configure-content-transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from 'next/navigation';
import { ContentReadError, readContentOrigin } from '../server';

import { readContentResponse } from '../content-http.server';

configureContentTransport();

const originalFetch = globalThis.fetch;

async function readContentJson(
  path: string,
  query: Record<string, string | number | boolean> = {},
) {
  return (await readContentResponse(path, query)).value;
}

beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://content.oneaster.test');
});

afterEach(() => {
  vi.stubGlobal('fetch', originalFetch);
  vi.unstubAllEnvs();
});

function respond(body: string | ReadableStream<Uint8Array>, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  return new Response(body, { ...init, headers });
}

describe('public content transport', () => {
  it('default interface request still sends the current page language', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(respond('{}'));
    vi.stubGlobal('fetch', fetcher);
    await readContentResponse('/v1/public/interface', {}, { locale: 'ar' });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept-language')).toBe('ar');
  });
  it('announcement reads use the bounded anonymous CMS transport', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(respond('{"announcements":[],"nextChangeAt":null}'));
    vi.stubGlobal('fetch', fetcher);
    await expect(readContentJson('/v1/public/announcements', { locale: 'ar' })).resolves.toEqual({
      announcements: [],
      nextChangeAt: null,
    });
    expect(fetcher).toHaveBeenCalledWith(
      expect.objectContaining({
        href: 'https://content.oneaster.test/v1/public/announcements?locale=ar',
      }),
      expect.objectContaining({ credentials: 'omit', cache: 'no-store' }),
    );
  });
  it('reads the fixed anonymous resource with encoded query and no credential forwarding', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(respond('{"docs":[]}'));
    vi.stubGlobal('fetch', fetcher);
    expect(
      await readContentJson('/v1/public/models', { locale: 'zh', page: 2, featured: true }),
    ).toEqual({ docs: [] });
    const [[url, options]] = fetcher.mock.calls;
    expect(new URL(url instanceof Request ? url.url : url).href).toBe(
      'https://content.oneaster.test/v1/public/models?locale=zh&page=2&featured=true',
    );
    expect(options).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      redirect: 'manual',
      credentials: 'omit',
    });
    expect(new Headers(options?.headers).get('accept')).toBe('application/json');
    expect(new Headers(options?.headers).get('accept-language')).toBe('zh');
    expect(new Headers(options?.headers).has('authorization')).toBe(false);
    expect(new Headers(options?.headers).has('cookie')).toBe(false);
    expect(options?.signal?.aborted).toBe(true);
  });

  it('distinguishes the explicit local source from invalid configuration', async () => {
    delete process.env.ONEASTER_CONTENT_ORIGIN;
    expect(readContentOrigin()).toBeNull();
    await expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'configuration',
    });
    vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'http://127.0.0.1:4192');
    expect(readContentOrigin()).toBe('http://127.0.0.1:4192');
  });

  it.each([
    '',
    'http://content.oneaster.test',
    'https://user:secret@content.oneaster.test',
    'https://content.oneaster.test/api',
    'https://content.oneaster.test?key=private',
    'https://content.oneaster.test/#preview',
  ])('rejects invalid content origin %s before requesting', async (origin) => {
    vi.stubEnv('ONEASTER_CONTENT_ORIGIN', origin);
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    await expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    '/api/admin',
    '/api/content/models',
    '/v1/public/snapshot',
    '/v1/public/models/example/preview',
    '//other.test/v1/public/models',
    '/v1/public/models/../languages',
    '/v1/public/models/%2e%2e',
    '/v1/public/interface?draft=true',
  ])('rejects untrusted resource path %s', async (path) => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    await expect(readContentJson(path)).rejects.toMatchObject({ reason: 'configuration' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'not-found'],
    [409, 'rejected'],
    [400, 'rejected'],
    [401, 'rejected'],
    [429, 'rejected'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [302, 'invalid-response'],
    [204, 'invalid-response'],
    [304, 'invalid-response'],
  ] as const)('keeps status %s distinct from deleted or empty content', async (status, reason) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status }));
    vi.stubGlobal('fetch', fetcher);
    await expect(readContentJson('/v1/public/models/example-model')).rejects.toMatchObject({
      reason,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not expose the origin or internal upstream exception', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockRejectedValue(new Error('private database credentials')),
    );
    await expect(readContentJson('/v1/public/interface')).rejects.toEqual(
      new ContentReadError('unavailable'),
    );
  });

  it('regression: a brief network failure does not break a published interface read', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('temporary connection reset'))
      .mockResolvedValueOnce(respond('{"locale":"en"}'));
    vi.stubGlobal('fetch', fetcher);
    await expect(readContentJson('/v1/public/interface', { locale: 'en' })).resolves.toEqual({
      locale: 'en',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('regression: a dropped response body can be read from a fresh anonymous GET', async () => {
    const interrupted = respond(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error('connection reset during body read'));
        },
      }),
    );
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(interrupted)
      .mockResolvedValueOnce(respond('{"locale":"en"}'));
    vi.stubGlobal('fetch', fetcher);
    await expect(readContentJson('/v1/public/interface', { locale: 'en' })).resolves.toEqual({
      locale: 'en',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps a failed revocation POST single attempt', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('connection reset'));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      readContentResponse('/v1/preview/revoke', {}, { grant: 'valid-grant', method: 'POST' }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps both GET attempts inside one total deadline', async () => {
    vi.useFakeTimers();
    let aborted = false;
    function markAborted() {
      aborted = true;
    }
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockImplementationOnce((_url, options) => stalledResponse(options, markAborted));
    vi.stubGlobal('fetch', fetcher);
    const task = expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'unavailable',
    });
    await vi.advanceTimersByTimeAsync(5000);
    await task;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['<html>gateway</html>', { 'content-type': 'text/html' }],
    ['{broken', { 'content-type': 'application/json' }],
    ['{}', { 'content-length': '2097153' }],
    ['{}', { 'content-length': 'unbounded' }],
  ])('rejects malformed or advertised oversized response', async (body, headers) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(respond(body, { headers })));
    await expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  });

  it('enforces the byte budget while streaming without content-length and cancels unread data', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(respond(body)));
    await expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'invalid-response',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid UTF-8 rather than silently replacing content bytes', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0xc3, 0x28]));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(respond(body)));
    await expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  });

  it('applies the total deadline while reading a stalled response body and clears timers', async () => {
    vi.useFakeTimers();
    let aborted = false;
    const markAborted = () => {
      aborted = true;
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockImplementation((_url, options) => stalledResponse(options, markAborted)),
    );
    const task = expect(readContentJson('/v1/public/interface')).rejects.toMatchObject({
      reason: 'unavailable',
    });
    await vi.advanceTimersByTimeAsync(5000);
    await task;
    expect(aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('B-CMS-RENDER framework rendering control must not become an upstream network failure', async () => {
    const control = await Promise.resolve()
      .then(() => notFound())
      .catch((error: unknown) => error);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(control));
    await expect(readContentJson('/v1/public/interface')).rejects.toBe(control);
  });

  it('clears the deadline after successful reads', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(respond('{}')));
    await readContentJson('/v1/public/interface');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('caches anonymous public GET responses when TTL is enabled and respects no-store and grants', async () => {
    vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '30000');
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(respond('{"cached":1}', { headers: { ETag: '"rev-1"' } }))
      .mockResolvedValueOnce(
        respond('{"fresh":true}', { headers: { 'Cache-Control': 'no-store' } }),
      )
      .mockResolvedValueOnce(respond('{"fresh":2}', { headers: { 'Cache-Control': 'no-store' } }))
      .mockResolvedValueOnce(respond('{"preview":1}'))
      .mockResolvedValueOnce(respond('{"preview":2}'));
    vi.stubGlobal('fetch', fetcher);

    expect(await readContentJson('/v1/public/home', { locale: 'en' })).toEqual({ cached: 1 });
    expect(await readContentJson('/v1/public/home', { locale: 'en' })).toEqual({ cached: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);

    expect(await readContentJson('/v1/public/announcements', { locale: 'en' })).toEqual({
      fresh: true,
    });
    expect(await readContentJson('/v1/public/announcements', { locale: 'en' })).toEqual({
      fresh: 2,
    });
    expect(fetcher).toHaveBeenCalledTimes(3);

    expect(
      (await readContentResponse('/v1/preview/models/example', {}, { grant: 'valid-grant' })).value,
    ).toEqual({ preview: 1 });
    expect(
      (await readContentResponse('/v1/preview/models/example', {}, { grant: 'valid-grant' })).value,
    ).toEqual({ preview: 2 });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
});

function stalledResponse(options: RequestInit | undefined, onAbort: () => void) {
  return Promise.resolve(
    respond(
      new ReadableStream<Uint8Array>({
        start(controller) {
          options?.signal?.addEventListener(
            'abort',
            () => {
              onAbort();
              controller.error(new Error('Aborted'));
            },
            { once: true },
          );
        },
      }),
    ),
  );
}
