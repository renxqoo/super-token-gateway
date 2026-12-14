import { afterEach, expect, test, vi } from 'vitest';
import { readScreenshot } from '../support-attachment-client';
import { attachmentId, owner } from '../testing/support-fixture';

afterEach(() => vi.unstubAllGlobals());
test('an oversized screenshot stream stops at its byte limit instead of waiting forever for the remaining private body', async () => {
  const cancelled = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5242881));
      },
      cancel: cancelled,
    }),
    { headers: { 'Content-Type': 'image/png' } },
  );
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  expect(await readScreenshot(owner, attachmentId, new AbortController().signal)).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
  expect(cancelled).toHaveBeenCalledOnce();
});
test.each([
  { type: 'text/html', bytes: new Uint8Array([1]) },
  { type: 'image/png', bytes: new Uint8Array() },
])(
  'invalid screenshot content $type is never returned as a displayable Blob',
  async ({ type, bytes }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': type } })),
    );
    expect(await readScreenshot(owner, attachmentId, new AbortController().signal)).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
  },
);
test('leaving a ticket cancels a pending binary body reader and returns no private Blob', async () => {
  const cancelled = vi.fn();
  const response = new Response(new ReadableStream({ cancel: cancelled }), {
    headers: { 'Content-Type': 'image/png' },
  });
  const fetcher = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetcher);
  const controller = new AbortController();
  const pending = readScreenshot(owner, attachmentId, controller.signal);
  await vi.waitFor(() => expect(response.body?.locked).toBe(true));
  controller.abort();
  expect(await pending).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(cancelled).toHaveBeenCalledOnce();
});
