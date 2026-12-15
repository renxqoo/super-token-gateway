import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createPublicReadCache,
  parseResponseCacheDirective,
  readPublicCachePolicy,
} from '../public-read-cache.server';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('public read cache policy', () => {
  it('defaults to zero TTL in Vitest and respects ONEASTER_PUBLIC_CACHE_MS override', () => {
    expect(readPublicCachePolicy('content')).toEqual({ freshMs: 0, staleMs: 0 });
    vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '15000');
    expect(readPublicCachePolicy('content')).toEqual({ freshMs: 15_000, staleMs: 150_000 });
    vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '0');
    expect(readPublicCachePolicy('content')).toEqual({ freshMs: 0, staleMs: 0 });
  });

  it('uses production and development policies outside test mode', () => {
    vi.stubEnv('VITEST', '');
    vi.stubEnv('ONEASTER_E2E_CONTENT', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect(readPublicCachePolicy('content')).toEqual({ freshMs: 30_000, staleMs: 300_000 });
    expect(readPublicCachePolicy('announcements')).toEqual({ freshMs: 15_000, staleMs: 60_000 });
    expect(readPublicCachePolicy('export')).toEqual({ freshMs: 60_000, staleMs: 300_000 });
    vi.stubEnv('NODE_ENV', 'development');
    expect(readPublicCachePolicy('content')).toEqual({ freshMs: 5_000, staleMs: 30_000 });
  });

  it('parses Cache-Control directives safely', () => {
    expect(parseResponseCacheDirective(new Headers())).toEqual({});
    expect(parseResponseCacheDirective(new Headers({ 'Cache-Control': 'no-store' }))).toEqual({
      cacheable: false,
      maxAgeMs: null,
      mustRevalidate: false,
    });
    expect(
      parseResponseCacheDirective(new Headers({ 'Cache-Control': 'private, max-age=60' })),
    ).toEqual({ cacheable: false, maxAgeMs: 60_000, mustRevalidate: false });
    expect(
      parseResponseCacheDirective(
        new Headers({ 'Cache-Control': 'public, max-age=10, s-maxage=5' }),
      ),
    ).toEqual({ cacheable: true, maxAgeMs: 5_000, mustRevalidate: true });
  });
});

describe('createPublicReadCache', () => {
  it('returns fresh entries without reloading and revalidates stale entries with ETag 304', async () => {
    let time = 1_000;
    const cache = createPublicReadCache<{ rev: number }>({ now: () => time });
    const policy = { freshMs: 10_000, staleMs: 50_000 };
    const load = vi
      .fn()
      .mockResolvedValueOnce({ status: 'fresh', value: { rev: 1 }, etag: '"v1"' })
      .mockResolvedValueOnce({ status: 'not-modified', etag: '"v1"' });

    const first = await cache.read('k', { policy, load });
    expect(first).toEqual({ rev: 1 });
    expect(load).toHaveBeenCalledTimes(1);

    time += 5_000;
    const second = await cache.read('k', { policy, load });
    expect(second).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);

    time += 10_000;
    const stale = await cache.read('k', { policy, load });
    expect(stale).toBe(first);
    await Promise.resolve();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls[1][0].etag).toBe('"v1"');

    time += 5_000;
    const refreshed = await cache.read('k', { policy, load });
    expect(refreshed).toBe(first);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent misses and isolates single-consumer abort', async () => {
    const cache = createPublicReadCache<string>();
    const pending = Promise.withResolvers<{ status: 'fresh'; value: string }>();
    let observedSignal: AbortSignal | undefined;
    const load = vi.fn(({ signal }: { signal: AbortSignal }) => {
      observedSignal = signal;
      return pending.promise;
    });
    const policy = { freshMs: 10_000, staleMs: 10_000 };
    const firstAbort = new AbortController();

    const first = cache.read('shared', { policy, signal: firstAbort.signal, load });
    const second = cache.read('shared', { policy, load });
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);

    firstAbort.abort(new Error('cancelled'));
    await expect(first).rejects.toThrow('cancelled');
    expect(observedSignal?.aborted).toBe(false);

    pending.resolve({ status: 'fresh', value: 'ok' });
    await expect(second).resolves.toBe('ok');
  });

  it('aborts upstream when the sole consumer aborts', async () => {
    const cache = createPublicReadCache<string>();
    let observedSignal: AbortSignal | undefined;
    const load = vi.fn(({ signal }: { signal: AbortSignal }) => {
      observedSignal = signal;
      return new Promise<never>(() => {});
    });
    const abort = new AbortController();
    const task = cache.read('solo', {
      policy: { freshMs: 0, staleMs: 0 },
      signal: abort.signal,
      load,
    });
    await Promise.resolve();
    abort.abort(new Error('stop'));
    await expect(task).rejects.toThrow('stop');
    expect(observedSignal?.aborted).toBe(true);
  });

  it('does not cache non-cacheable responses or errors and enforces LRU capacity', async () => {
    const cache = createPublicReadCache<number>({ maxEntries: 2 });
    const policy = { freshMs: 60_000, staleMs: 60_000 };
    const load = vi
      .fn()
      .mockResolvedValueOnce({ status: 'fresh', value: 1, cacheable: false })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ status: 'fresh', value: 2 })
      .mockResolvedValueOnce({ status: 'fresh', value: 3 })
      .mockResolvedValueOnce({ status: 'fresh', value: 4 });

    expect(await cache.read('no-store', { policy, load })).toBe(1);
    expect(cache.size()).toBe(0);
    await expect(cache.read('err', { policy, load })).rejects.toThrow('boom');
    expect(cache.size()).toBe(0);

    expect(await cache.read('a', { policy, load })).toBe(2);
    expect(await cache.read('b', { policy, load })).toBe(3);
    expect(await cache.read('a', { policy, load })).toBe(2);
    expect(await cache.read('c', { policy, load })).toBe(4);
    expect(cache.size()).toBe(2);
  });

  it.each(['max-age=0, must-revalidate', 'no-cache', 's-maxage=0, max-age=60'])(
    'never serves a previously published value without revalidation under %s',
    async (directive) => {
      const cache = createPublicReadCache<string>();
      const policy = { freshMs: 60_000, staleMs: 300_000 };
      const load = vi
        .fn()
        .mockResolvedValueOnce({
          status: 'fresh',
          value: 'published',
          etag: '"published"',
          ...parseResponseCacheDirective(new Headers({ 'Cache-Control': directive })),
        })
        .mockResolvedValueOnce({ status: 'not-modified' })
        .mockRejectedValueOnce(new Error('withdrawn'));

      await expect(cache.read('k', { policy, load })).resolves.toBe('published');
      await expect(cache.read('k', { policy, load })).resolves.toBe('published');
      expect(load.mock.calls[1]?.[0]).toMatchObject({ etag: '"published"' });
      await expect(cache.read('k', { policy, load })).rejects.toThrow('withdrawn');
    },
  );

  it.each(['private', 'no-store'])(
    'removes an older representation when the replacement declares %s',
    async (directive) => {
      let time = 0;
      const cache = createPublicReadCache<string>({ now: () => time });
      const policy = { freshMs: 100, staleMs: 200 };
      const load = vi
        .fn()
        .mockResolvedValueOnce({ status: 'fresh', value: 'old', etag: '"old"' })
        .mockResolvedValueOnce({
          status: 'fresh',
          value: 'replacement',
          ...parseResponseCacheDirective(new Headers({ 'Cache-Control': directive })),
        })
        .mockResolvedValueOnce({ status: 'fresh', value: 'current' });
      await expect(cache.read('k', { policy, load })).resolves.toBe('old');
      time = 300;
      await expect(cache.read('k', { policy, load })).resolves.toBe('replacement');
      expect(cache.size()).toBe(0);
      await expect(cache.read('k', { policy, load })).resolves.toBe('current');
      expect(load.mock.calls[2]?.[0]).toMatchObject({ etag: null });
    },
  );

  it.each([0, 12, 29, 30, 45])(
    'upstream age %s s consumes the time before mandatory revalidation',
    async (age) => {
      let time = 0;
      const cache = createPublicReadCache<string>({ now: () => time });
      const policy = { freshMs: 60_000, staleMs: 300_000 };
      const load = vi
        .fn()
        .mockResolvedValueOnce({
          status: 'fresh',
          value: 'old',
          ...parseResponseCacheDirective(
            new Headers({
              'Cache-Control': 'public, max-age=30, must-revalidate',
              Age: String(age),
            }),
          ),
        })
        .mockResolvedValueOnce({ status: 'fresh', value: 'current' });
      await expect(cache.read('k', { policy, load })).resolves.toBe('old');
      time = Math.max(0, 30 - age) * 1000;
      await expect(cache.read('k', { policy, load })).resolves.toBe('current');
    },
  );

  it('does not let an abandoned read block a retry or cache its late result', async () => {
    const cache = createPublicReadCache<string>();
    const old = Promise.withResolvers<{ status: 'fresh'; value: string }>();
    const entered = Promise.withResolvers<void>();
    const abort = new AbortController();
    const policy = { freshMs: 100, staleMs: 200 };
    const first = cache.read('k', {
      policy,
      signal: abort.signal,
      load: () => {
        entered.resolve();
        return old.promise;
      },
    });
    await entered.promise;
    abort.abort(new Error('stopped'));
    await expect(first).rejects.toThrow('stopped');
    const load = vi.fn().mockResolvedValue({ status: 'fresh', value: 'current' });
    const retry = cache.read('k', { policy, load });
    old.resolve({ status: 'fresh', value: 'old' });
    await expect(retry).resolves.toBe('current');
    await expect(cache.read('k', { policy, load })).resolves.toBe('current');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares named cache state across bundle instances outside Vitest while keeping unnamed and Vitest caches isolated', async () => {
    const policy = { freshMs: 60_000, staleMs: 60_000 };
    const vitestA = createPublicReadCache<string>({ name: 'isolated-in-vitest' });
    const vitestB = createPublicReadCache<string>({ name: 'isolated-in-vitest' });
    const vitestLoadA = vi.fn().mockResolvedValue({ status: 'fresh', value: 'v1' });
    const vitestLoadB = vi.fn().mockResolvedValue({ status: 'fresh', value: 'v2' });

    expect(await vitestA.read('k', { policy, load: vitestLoadA })).toBe('v1');
    expect(await vitestB.read('k', { policy, load: vitestLoadB })).toBe('v2');
    expect(vitestLoadB).toHaveBeenCalledTimes(1);

    vi.stubEnv('VITEST', '');
    const cacheName = `shared-bundle-${crypto.randomUUID()}`;
    const bundleA = createPublicReadCache<string>({ name: cacheName, maxEntries: 4 });
    const bundleB = createPublicReadCache<string>({ name: cacheName, maxEntries: 8 });
    const unnamedA = createPublicReadCache<string>();
    const unnamedB = createPublicReadCache<string>();
    try {
      const loadA = vi.fn().mockResolvedValue({ status: 'fresh', value: 'warmed' });
      const loadB = vi.fn().mockResolvedValue({ status: 'fresh', value: 'cold' });
      expect(await bundleA.read('home', { policy, load: loadA })).toBe('warmed');
      expect(await bundleB.read('home', { policy, load: loadB })).toBe('warmed');
      expect(loadA).toHaveBeenCalledTimes(1);
      expect(loadB).not.toHaveBeenCalled();

      bundleB.clear();
      expect(bundleA.size()).toBe(0);

      expect(await unnamedA.read('u', { policy, load: loadA })).toBe('warmed');
      expect(await unnamedB.read('u', { policy, load: loadB })).toBe('cold');
      expect(loadB).toHaveBeenCalledTimes(1);
    } finally {
      bundleA.clear();
    }
  });
});
