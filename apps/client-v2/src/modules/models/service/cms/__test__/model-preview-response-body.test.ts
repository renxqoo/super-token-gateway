import { notFound } from 'next/navigation';
import { expect, test, vi } from 'vitest';
import { ContentReadError } from '../../../../../lib/content/server';
import {
  readPreviewValue,
  request,
  access,
  maximumBytes,
  response,
  fetchResponse,
  flushCleanup,
  configurePreviewFixtures,
} from './model-preview-response-fixture';

configurePreviewFixtures();

test.each(['application/problem+json', 'application/json; charset=utf-8'])(
  'JSON media type %s still uses the same strict byte decoder',
  async (contentType) => {
    fetchResponse(
      response('{"title":"Published preview"}', { headers: { 'content-type': contentType } }),
    );
    await expect(readPreviewValue(request, access.grant)).resolves.toEqual({
      title: 'Published preview',
    });
  },
);

test.each(['unbounded', '-1', '2097153'])(
  'invalid advertised content length %s cancels the unread response',
  async (length) => {
    const cancel = vi.fn();
    const upstream = response(new ReadableStream({ cancel }), {
      headers: { 'content-length': length },
    });
    fetchResponse(upstream);
    await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
      reason: 'invalid-response',
    });
    await flushCleanup();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(upstream.body?.locked).toBe(false);
  },
);

test('the exact two MiB byte limit remains readable instead of rejecting legitimate content', async () => {
  const text = `"${'x'.repeat(maximumBytes - 2)}"`;
  const upstream = response(text, { headers: { 'content-length': String(maximumBytes) } });
  fetchResponse(upstream);
  const value = await readPreviewValue(request, access.grant);
  expect(typeof value).toBe('string');
  expect(String(value)).toHaveLength(maximumBytes - 2);
  expect(upstream.body?.locked).toBe(false);
});

test('streaming content cannot bypass the byte budget by omitting content-length', async () => {
  const cancel = vi.fn();
  const upstream = response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(maximumBytes + 1));
      },
      cancel,
    }),
  );
  fetchResponse(upstream);
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
  await flushCleanup();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(upstream.body?.locked).toBe(false);
});

test('the response budget counts encoded bytes rather than JavaScript characters', async () => {
  fetchResponse(response(`"${'é'.repeat(maximumBytes / 2)}"`));
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
});

test('UTF-8 code points split between chunks are preserved exactly', async () => {
  const bytes = new TextEncoder().encode('{"name":"雪😀"}');
  fetchResponse(
    response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      }),
    ),
  );
  await expect(readPreviewValue(request, access.grant)).resolves.toEqual({ name: '雪😀' });
});

test.each([
  [0xc3, 0x28],
  [0xe2, 0x82],
])('malformed or incomplete UTF-8 %j fails without replacement text', async (...bytes) => {
  const upstream = response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    }),
  );
  fetchResponse(upstream);
  await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
    reason: 'invalid-response',
  });
  await flushCleanup();
  expect(upstream.body?.locked).toBe(false);
});

test.each(['', '{broken', 'undefined'])(
  'invalid JSON %j cannot become a preview model',
  async (text) => {
    fetchResponse(response(text));
    await expect(readPreviewValue(request, access.grant)).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  },
);

test('upstream exceptions cannot include token, CMS URL or private error text in the public failure', async () => {
  const privateMessage = `private failure ${access.grant} ${access.origin}`;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error(privateMessage)));
  await expect(readPreviewValue(request, access.grant)).rejects.toEqual(
    new ContentReadError('unavailable'),
  );
});

test('response stream failures release their reader and hide upstream error details', async () => {
  const upstream = response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('private upstream stream failure'));
      },
    }),
  );
  fetchResponse(upstream);
  await expect(readPreviewValue(request, access.grant)).rejects.toEqual(
    new ContentReadError('unavailable'),
  );
  await flushCleanup();
  expect(upstream.body?.locked).toBe(false);
});

test('failed body cancellation cannot replace a rejected preview status', async () => {
  fetchResponse(
    response(
      new ReadableStream({
        cancel() {
          return Promise.reject(new Error('private cancellation failure'));
        },
      }),
      { status: 403 },
    ),
  );
  await expect(readPreviewValue(request, access.grant)).rejects.toEqual(
    new ContentReadError('rejected'),
  );
  await flushCleanup();
});

test('five seconds is a total deadline even when fetch ignores cancellation and returns late', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const task = expect(readPreviewValue(request, access.grant)).rejects.toEqual(
    new ContentReadError('unavailable'),
  );
  await vi.advanceTimersByTimeAsync(4999);
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await task;
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  const cancel = vi.fn();
  pending.resolve(response(new ReadableStream({ cancel })));
  await flushCleanup();
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('the total deadline cancels and unlocks a stalled body even if its source ignores the abort signal', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const upstream = response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'));
      },
      cancel,
    }),
  );
  fetchResponse(upstream);
  const task = expect(readPreviewValue(request, access.grant)).rejects.toEqual(
    new ContentReadError('unavailable'),
  );
  await vi.advanceTimersByTimeAsync(5000);
  await task;
  await flushCleanup();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(upstream.body?.locked).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('framework rendering control remains intact instead of being reported as a CMS network failure', async () => {
  const control = await Promise.resolve()
    .then(() => notFound())
    .catch((error: unknown) => error);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(control));
  await expect(readPreviewValue(request, access.grant)).rejects.toBe(control);
});
