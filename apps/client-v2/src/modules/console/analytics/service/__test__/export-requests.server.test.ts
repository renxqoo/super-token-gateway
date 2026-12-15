import { afterEach, expect, test, vi } from 'vitest';
import { exportRequests } from '../export-requests.server';

const query = {
  from: '2026-10-01T00:00:00.000001Z',
  to: '2026-10-08T00:00:00Z',
  page: 1,
  size: 20,
  model: 'test/model',
};
const access = { accessToken: 'private-token', upstreamUrl: 'https://api.example', timeoutMs: 10 };
const bytes = new TextEncoder().encode('\ufeffid,charge_micro\nrequest,1\n');
function csv(headers: Record<string, string> = {}, body: BodyInit = bytes) {
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="oneaster-logs.csv"',
      'X-OneAster-Export-Rows': '1',
      'X-OneAster-Export-From': query.from,
      'X-OneAster-Export-To': query.to,
      'X-OneAster-Micro-Per-Credit': '10000',
      ...headers,
    },
  });
}
afterEach(() => vi.useRealTimers());
test('export without a model filter omits the model_name parameter', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(csv());
  expect((await exportRequests(access, { ...query, model: undefined }, fetcher)).ok).toBe(true);
  const [url] = fetcher.mock.calls.at(0) ?? [];
  expect(url instanceof URL ? url.href : '').toBe(
    'https://api.example/oneaster/v1/logs/export?start_timestamp=1790812801&end_timestamp=1791417599&type=2',
  );
});
test('export forwards the full filter range without page limits and preserves CSV bytes and precision headers', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(csv());
  const result = await exportRequests(access, query, fetcher);
  expect(result).toMatchObject({
    ok: true,
    data: {
      bytes,
      headers: { 'x-oneaster-export-rows': '1' },
    },
  });
  const [call] = fetcher.mock.calls;
  const [url] = call;
  if (!(url instanceof URL)) throw new Error('Expected fixed API URL');
  expect(url.href).toBe(
    'https://api.example/oneaster/v1/logs/export?start_timestamp=1790812801&end_timestamp=1791417599&model_name=test%2Fmodel&type=2',
  );
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    headers: { Authorization: 'Bearer private-token', Accept: 'text/csv' },
    cache: 'no-store',
    redirect: 'manual',
  });
});
const invalidHeaders: Record<string, string>[] = [
  { 'Content-Type': 'text/html' },
  { 'Content-Disposition': 'inline' },
  { 'X-OneAster-Export-Rows': '10001' },
  { 'X-OneAster-Export-Rows': '-1' },
  { 'X-OneAster-Export-Rows': 'invalid' },
  { 'Content-Disposition': 'attachment; filename="unsafe.csv"' },
  { 'Content-Length': '8388609' },
];
test.each(invalidHeaders)(
  'invalid export metadata is rejected without silently changing units or microsecond range: %j',
  async (headers) => {
    expect(
      await exportRequests(access, query, vi.fn<typeof fetch>().mockResolvedValue(csv(headers))),
    ).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  },
);
test('valid UTF-8 CSV without a BOM is not rejected as an invalid response', async () => {
  const native = new TextEncoder().encode('"native_log_id","request_id"\r\n"1","request-1"\r\n');
  expect(
    await exportRequests(access, query, vi.fn<typeof fetch>().mockResolvedValue(csv({}, native))),
  ).toMatchObject({ ok: true, data: { bytes: native } });
});
test.each([new Uint8Array(), new Uint8Array([239, 187, 191]), new Uint8Array([255, 254, 65, 0])])(
  'empty or malformed UTF-8 export bytes remain invalid: %j',
  async (body) => {
    expect(
      await exportRequests(access, query, vi.fn<typeof fetch>().mockResolvedValue(csv({}, body))),
    ).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  },
);
test('export-too-large keeps 413 for the file BFF and 429 keeps its Retry-After', async () => {
  const failure = {
    success: false,
    data: null,
    error: { code: 'export_too_large', message: 'Narrow the range', type: 'oneaster_error' },
  };
  expect(
    await exportRequests(
      access,
      query,
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(failure, { status: 413 })),
    ),
  ).toMatchObject({
    ok: false,
    error: { kind: 'business', httpStatus: 413, message: 'Narrow the range' },
  });
  expect(
    await exportRequests(
      access,
      query,
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response('{', {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '60' },
        }),
      ),
    ),
  ).toMatchObject({
    ok: false,
    error: { kind: 'rate-limited', httpStatus: 429, retryAfterSeconds: 60 },
  });
});
test('invalid query does not make a request and network exceptions remain private', async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('private exception'));
  expect(await exportRequests(access, { ...query, page: 0 }, fetcher)).toMatchObject({
    ok: false,
    error: { kind: 'validation' },
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(await exportRequests(access, query, fetcher)).toEqual({
    ok: false,
    error: { kind: 'network' },
  });
});
test('download timeout aborts upstream and releases its timer', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>(
    (_url, input) =>
      new Promise((_resolve, reject) => {
        input?.signal?.addEventListener('abort', () => reject(new Error('abort')));
      }),
  );
  const pending = exportRequests(access, query, fetcher);
  await vi.advanceTimersByTimeAsync(10);
  expect(await pending).toEqual({ ok: false, error: { kind: 'timeout' } });
  expect(vi.getTimerCount()).toBe(0);
});
test('download timeout remains active while streaming CSV bytes', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>((_url, input) => {
    const stream = new ReadableStream({
      start(controller) {
        input?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
      },
    });
    return Promise.resolve(csv({}, stream));
  });
  const pending = exportRequests(access, query, fetcher);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(10);
  expect(await pending).toEqual({ ok: false, error: { kind: 'timeout' } });
  expect(vi.getTimerCount()).toBe(0);
});

test.each(['timeout', 'caller'] as const)(
  'regression: a CSV stream interrupted by %s retains its cancellation classification',
  async (cause) => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(csv({}, body));
    const result = exportRequests({ ...access, signal: caller.signal }, query, fetcher);
    await vi.advanceTimersByTimeAsync(0);
    expect(body.locked).toBe(true);
    if (cause === 'caller') caller.abort();
    else await vi.advanceTimersByTimeAsync(10);
    expect(await result).toEqual({
      ok: false,
      error: { kind: cause === 'caller' ? 'aborted' : 'timeout' },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  },
);
