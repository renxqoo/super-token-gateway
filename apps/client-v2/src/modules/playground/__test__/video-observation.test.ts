import { afterEach, expect, test, vi } from 'vitest';
import { observeVideoTask } from '../media-protocol';

const task = {
  identity: { id: '42', issuer: 'https://core.example' },
  model: { id: 'runway', name: 'Runway', slug: 'runway', locale: 'en' },
  taskId: 'original_video',
  proof: 'proof',
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a pending video survives a proxy timeout and a disconnect by polling the original task', async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(new Response('Proxy timeout', { status: 524 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new TypeError('Disconnected'))
    .mockResolvedValueOnce(new Response('video', { headers: { 'Content-Type': 'video/mp4' } }));
  vi.stubGlobal('fetch', fetcher);

  const observation = observeVideoTask(task, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(12000);
  const response = await observation;
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('video');
  expect(fetcher).toHaveBeenCalledTimes(5);
  for (const [url, init] of fetcher.mock.calls) {
    const target = url instanceof Request ? url.url : url.toString();
    expect(target).toContain('video=original_video&model=runway&proof=proof');
    expect(init?.method ?? 'GET').toBe('GET');
  }
});

test('stopping after the video headers still cancels the pending download', async () => {
  const cancellation = new AbortController();
  let upstreamSignal: AbortSignal | null | undefined;
  const body = new ReadableStream<Uint8Array>();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((_url, init) => {
      upstreamSignal = init?.signal;
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'video/mp4' } }));
    }),
  );

  const response = await observeVideoTask(task, cancellation.signal);
  expect(response.body).not.toBeNull();
  cancellation.abort();
  expect(upstreamSignal?.aborted).toBe(true);
  await response.body?.cancel();
});

test('stopping during a pending video clears the next scheduled query', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 202 })));
  vi.stubGlobal('fetch', fetcher);
  const cancellation = new AbortController();
  const observation = observeVideoTask(task, cancellation.signal).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledOnce();
  cancellation.abort();

  expect(await observation).toBe(cancellation.signal.reason);
  await vi.advanceTimersByTimeAsync(3000);
  expect(fetcher).toHaveBeenCalledOnce();
});
