import { afterEach, expect, test, vi } from 'vitest';
import { onlineManager } from '@tanstack/react-query';
import {
  createQueryClient,
  readQueryResult,
  runQueryRead,
  QueryReadError,
  unwrapQueryResult,
  isQueryCancellation,
} from '..';

afterEach(() => onlineManager.setOnline(true));

function response(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

const parse = (data: unknown) => {
  if (typeof data !== 'string') throw new Error('Expected a string');
  return data;
};

function businessFailure(message: string) {
  return () => unwrapQueryResult({ ok: false, error: { kind: 'business', message } }, parse);
}

test('top-level AuthResult failure rejects with typed safe fields rather than entering the success cache', async () => {
  const client = createQueryClient();
  const fetcher = vi.fn().mockResolvedValue(
    response(
      {
        ok: false,
        error: {
          kind: 'forbidden',
          upstreamCode: 'scope_denied',
          httpStatus: 403,
          message: 'private token secret',
          field: 'username',
        },
      },
      403,
    ),
  );
  const result = client.fetchQuery({
    queryKey: ['private'],
    queryFn: ({ signal }) => readQueryResult('/api/value', { parse, signal, fetcher }),
  });
  await expect(result).rejects.toMatchObject({
    kind: 'forbidden',
    upstreamCode: 'scope_denied',
    httpStatus: 403,
    field: 'username',
  });
  expect(client.getQueryState(['private'])?.status).toBe('error');
  expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain('private token secret');
  expect(fetcher).toHaveBeenCalledTimes(1);
  client.clear();
});

test('nested partial failures remain domain data while only the top-level envelope is unwrapped', () => {
  const partial = { total: 42, trend: { ok: false, error: { kind: 'network' } } };
  expect(unwrapQueryResult({ ok: true, data: partial }, (data) => data)).toEqual(partial);
  expect(() => unwrapQueryResult({ ok: true, data: 42 }, parse)).toThrow(
    expect.objectContaining({ kind: 'invalid-response', message: '' }),
  );
});

test('business feedback preserves bounded safe text and drops control characters', () => {
  expect(businessFailure('Minimum deposit is USD 10')).toThrow('Minimum deposit is USD 10');
  expect(businessFailure('unsafe\nmessage')).toThrow(
    expect.objectContaining({ kind: 'business', message: '' }),
  );
  try {
    businessFailure('x'.repeat(2048))();
  } catch (error) {
    if (!(error instanceof QueryReadError)) throw error;
    expect(error.message).toHaveLength(1024);
  }
});

test.each(['business', 'rate-limited'] as const)(
  '%s failures without feedback do not manufacture a message that hides localized fallbacks',
  (kind) => {
    expect(new QueryReadError({ kind }).message).toBe('');
    expect(new QueryReadError({ kind, message: kind }).message).toBe(kind);
    expect(new QueryReadError({ kind, message: 'unsafe\nmessage' }).message).toBe('');
    expect(new QueryReadError({ kind, message: 'x'.repeat(2048) }).message).toHaveLength(1024);
  },
);

test('reads and cancellation work without Promise.withResolvers in the browser runtime', async () => {
  vi.spyOn(Promise, 'withResolvers').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  await expect(
    readQueryResult('/value', {
      parse,
      fetcher: vi.fn().mockResolvedValue(response({ ok: true, data: 'ready' })),
    }),
  ).resolves.toBe('ready');
  const controller = new AbortController();
  const failed = expect(
    runQueryRead(() => new Promise<string>(() => {}), { signal: controller.signal }),
  ).rejects.toSatisfy(isQueryCancellation);
  controller.abort();
  await failed;
});

test('a non-JSON temporary 503 gateway response is retried once without caching the response body', async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(new Response('upstream unavailable', { status: 503 })),
    );
  const failed = expect(readQueryResult('/value', { parse, fetcher })).rejects.toMatchObject({
    kind: 'network',
    httpStatus: 503,
  });
  await vi.advanceTimersByTimeAsync(250);
  await failed;
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([
  ['broken JSON', new Response('{', { headers: { 'Content-Type': 'application/json' } })],
  ['wrong MIME', new Response('{}', { headers: { 'Content-Type': 'text/html' } })],
  ['wrong DTO', response({ ok: true, data: 42 })],
  ['inconsistent HTTP success', response({ ok: true, data: 'value' }, 503)],
])('%s is a non-retryable protocol error', async (_name, payload) => {
  const fetcher = vi.fn().mockResolvedValue(payload);
  await expect(readQueryResult('/value', { parse, fetcher })).rejects.toMatchObject({
    kind: 'invalid-response',
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('network failure retries only once at the HTTP boundary with Query retries disabled', async () => {
  vi.useFakeTimers();
  const client = createQueryClient();
  const fetcher = vi.fn().mockRejectedValue(new TypeError('failed'));
  const failed = expect(
    client.fetchQuery({
      queryKey: ['network'],
      queryFn: ({ signal }) => readQueryResult('/value', { parse, signal, fetcher }),
    }),
  ).rejects.toMatchObject({ kind: 'network' });
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(fetcher).toHaveBeenCalledTimes(2);
  client.clear();
});

test('429 waits for valid Retry-After and makes at most one additional attempt', async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        response({ ok: false, error: { kind: 'rate-limited' } }, 429, { 'Retry-After': '2' }),
      ),
    );
  const failed = expect(readQueryResult('/value', { parse, fetcher })).rejects.toMatchObject({
    kind: 'rate-limited',
    retryAfterSeconds: 2,
  });
  await vi.advanceTimersByTimeAsync(1999);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([undefined, 'invalid', '15', '999999'])(
  '429 without a budget-compatible Retry-After %s is not automatically retried',
  async (retry) => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          response(
            { ok: false, error: { kind: 'rate-limited' } },
            429,
            retry ? { 'Retry-After': retry } : {},
          ),
        ),
      );
    await expect(readQueryResult('/value', { parse, fetcher })).rejects.toMatchObject({
      kind: 'rate-limited',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

test.each([
  'validation',
  'business',
  'unauthenticated',
  'forbidden',
  'configuration',
  'unsupported',
  'aborted',
])('%s never triggers a retry', async (kind) => {
  const fetcher = vi.fn().mockResolvedValue(response({ ok: false, error: { kind } }));
  await expect(readQueryResult('/value', { parse, fetcher })).rejects.toMatchObject({ kind });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('resources with inner retry explicitly disable a second retry layer', async () => {
  const read = vi.fn().mockRejectedValue(new QueryReadError({ kind: 'network' }));
  await expect(runQueryRead(read, { retry: false })).rejects.toMatchObject({ kind: 'network' });
  expect(read).toHaveBeenCalledTimes(1);
});

test('the total read budget aborts a hung response body at 15 seconds and releases its reader', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode('{')),
    cancel,
  });
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  const failed = expect(readQueryResult('/value', { parse, fetcher })).rejects.toMatchObject({
    kind: 'timeout',
  });
  await vi.advanceTimersByTimeAsync(14999);
  expect(cancel).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(body.locked).toBe(false);
});

test('caller cancellation aborts fetch and retry wait immediately with a silent cancellation classification', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  const fetcher = vi.fn().mockImplementation((_url, init: RequestInit) => {
    signal = init.signal ?? undefined;
    return Promise.reject(new TypeError('offline'));
  });
  const failed = expect(
    readQueryResult('/value', { parse, fetcher, signal: controller.signal }),
  ).rejects.toSatisfy(isQueryCancellation);
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await failed;
  expect(signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(15000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('commands execute while offline, never pause or automatically replay after reconnection', async () => {
  const client = createQueryClient();
  const execute = vi.fn().mockRejectedValue(new TypeError('offline'));
  onlineManager.setOnline(false);
  const mutation = client
    .getMutationCache()
    .build(client, { mutationFn: (_input: null) => execute() });
  await expect(mutation.execute(null)).rejects.toThrow('offline');
  expect(mutation.state.isPaused).toBe(false);
  onlineManager.setOnline(true);
  await client.resumePausedMutations();
  expect(execute).toHaveBeenCalledTimes(1);
  client.clear();
});

test('regression: a wall-clock jump during retry cannot turn the next read into a zero-budget success', async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const budgets: number[] = [];
  const read = vi.fn((_signal: AbortSignal, remaining: number) => {
    budgets.push(remaining);
    if (budgets.length === 1) return Promise.reject(new QueryReadError({ kind: 'network' }));
    return Promise.resolve('ready');
  });
  const result = runQueryRead(read);
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(started + 60000);
  await vi.advanceTimersByTimeAsync(250);
  await expect(result).resolves.toBe('ready');
  expect(budgets[1]).toBeGreaterThan(14000);
});

test('regression: an exhausted read budget cannot start its first HTTP attempt', async () => {
  const read = vi.fn().mockResolvedValue('late');
  await expect(runQueryRead(read, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'timeout' });
  expect(read).not.toHaveBeenCalled();
});
