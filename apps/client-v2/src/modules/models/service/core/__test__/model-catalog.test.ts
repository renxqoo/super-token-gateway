import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readModelCatalog } from '../../../server';
import { parseModelCatalogDetail } from '../read-model-catalog.server';
function model() {
  return {
    model: {
      model_name: 'model',
      display_name: 'Display',
      enable_groups: ['default'],
      supported_endpoint_types: ['openai'],
      pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
    },
    group_ratio: { default: 1 },
  };
}
function reply(data: unknown = model()) {
  return Response.json({ data });
}
beforeEach(() => vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
test.each([null, {}, { success: false, data: model() }, { data: null }, { data: { model: null } }])(
  'invalid new catalog envelope %j cannot supply a quote',
  (value) => {
    expect(() => parseModelCatalogDetail(value)).toThrow();
  },
);
test.each([
  '',
  ' bad',
  'x\ny',
  'x'.repeat(256),
  'vendor/../model',
  'vendor//model',
  'vendor/model?x',
])('invalid model identifier %s sends no request', async (name) => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  expect(await readModelCatalog(name)).toEqual({ status: 'unavailable' });
  expect(fetcher).not.toHaveBeenCalled();
});
test('mismatched model identity cannot substitute a different model', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply()));
  expect(await readModelCatalog('other')).toEqual({ status: 'unavailable' });
});
test.each([
  'https://user:secret@core.example',
  'https://core.example?q=1',
  'https://core.example#x',
  'http://core.example',
  'ftp://localhost',
  'not-url',
  '',
])('invalid origin %s sends no request', async (origin) => {
  vi.stubEnv('ONEASTER_API_ORIGIN', origin);
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  expect(await readModelCatalog('model')).toEqual({ status: 'unavailable' });
  expect(fetcher).not.toHaveBeenCalled();
});
test.each(['http://127.0.0.1:8081', 'http://localhost:8081', 'http://[::1]:8081'])(
  'loopback %s can read local Core',
  async (origin) => {
    vi.stubEnv('ONEASTER_API_ORIGIN', origin);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply()));
    expect(await readModelCatalog('model')).toMatchObject({ status: 'available' });
  },
);
test('missing model differs from an upstream failure and malformed response', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  expect(await readModelCatalog('model')).toEqual({ status: 'available', detail: null });
  for (const response of [
    new Response(null, { status: 503 }),
    Response.json({ success: true, data: {} }),
  ]) {
    fetcher.mockResolvedValue(response);
    expect(await readModelCatalog('model')).toEqual({ status: 'unavailable' });
  }
  fetcher.mockRejectedValue(new Error('secret'));
  expect(await readModelCatalog('model')).toEqual({ status: 'unavailable' });
});
test('already cancelled request performs no I/O', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  expect(await readModelCatalog('model', controller.signal)).toEqual({ status: 'unavailable' });
  expect(fetcher).not.toHaveBeenCalled();
});
test.each(['timeout', 'parent'] as const)(
  '%s aborts a stalled upstream without leaking the timer',
  async (mode) => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url, init) => {
        signal = init?.signal;
        return new Promise<Response>(() => {});
      }),
    );
    const controller = new AbortController();
    const pending = readModelCatalog('model', controller.signal);
    if (mode === 'parent') {
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
    } else await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual({ status: 'unavailable' });
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test('rejected response cleanup cannot leak supplier transport errors', async () => {
  const response = reply();
  if (!response.body) throw new Error('Expected response stream');
  vi.spyOn(response.body, 'cancel').mockRejectedValue(new Error('private cleanup'));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  expect(await readModelCatalog('model')).toMatchObject({ status: 'available' });
});
