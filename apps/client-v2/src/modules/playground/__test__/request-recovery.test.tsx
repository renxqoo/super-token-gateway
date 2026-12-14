import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMediaRequest } from '../media-request';
import { operations } from '../contract';
import { observeVideoTask } from '../media-protocol';

const identity = { id: '42', issuer: 'https://core.example' };
const model = { id: 'nano-banana-pro', name: 'Nano', slug: 'nano-banana-pro', locale: 'en' };
const options = { operation: operations.image, fields: { resolution: '1K', aspectRatio: '1:1' } };
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:result', revokeObjectURL: vi.fn() }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test('media generation sends a browser intent before response headers can be lost', async () => {
  let intent: string | null = null;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init) => {
      if (init.method === 'POST') intent = new Headers(init.headers).get('Idempotency-Key');
      return Promise.resolve(
        new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { 'Content-Type': 'image/png' },
        }),
      );
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model));
  await act(() => result.current.run(identity, 'Blue bird', options));
  expect(intent).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
});

test('a lost image response queries original intent and restores one result without another POST', async () => {
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      if (init.method === 'POST') {
        posts++;
        return Promise.reject(new TypeError('Disconnected'));
      }
      if (String(url).includes('result=1'))
        return Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'Content-Type': 'image/png', 'X-OneAster-Recovery-Complete': 'true' },
          }),
        );
      return Promise.resolve(
        Response.json({
          request_id: 'original',
          request_path: '/pg/images/generations',
          status: 'completed',
          result_available: true,
          response: { complete: true },
          billing_state: 'unknown',
          charge_quota: null,
        }),
      );
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model));
  await act(() => result.current.run(identity, 'Blue bird', options));
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(posts).toBe(1);
});

test('refresh restores the original image with no private input in account storage and no generation POST', async () => {
  const { createSubmission } = await import('../request-recovery');
  const submission = createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.image,
    prompt: 'PRIVATE ORIGINAL PROMPT',
    settings: options.fields,
  });
  const stored = Object.values(sessionStorage).join('');
  expect(stored).toContain(submission.intentId);
  expect(stored).not.toContain('PRIVATE ORIGINAL PROMPT');
  expect(stored).not.toContain('Bearer');
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      if (init.method === 'POST') posts++;
      if (String(url).includes('result=1'))
        return Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'Content-Type': 'image/png', 'X-OneAster-Recovery-Complete': 'true' },
          }),
        );
      return Promise.resolve(
        Response.json({
          request_id: 'original',
          status: 'completed',
          result_available: true,
          response: { complete: true },
          billing_state: 'unknown',
          charge_quota: null,
        }),
      );
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model, { owner: identity }));
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(posts).toBe(0);
});

test('another account cannot restore the previous account original request', async () => {
  const { createSubmission } = await import('../request-recovery');
  createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.image,
    prompt: 'Private',
    settings: options.fields,
  });
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  renderHook(() => useMediaRequest('image', model, { owner: { ...identity, id: '43' } }));
  await act(() => Promise.resolve());
  expect(fetcher).not.toHaveBeenCalled();
});

test('unknown original charge never becomes a fresh image submission', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init) => {
      if (init.method === 'POST') return Promise.reject(new TypeError('Disconnect'));
      return Promise.resolve(
        Response.json({
          request_id: 'original',
          status: 'unknown',
          charge_quota: null,
          billing_state: 'unknown',
          response: null,
        }),
      );
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model, { owner: identity }));
  await act(() => result.current.run(identity, 'Blue bird', options));
  expect(result.current.error).toBe('uncertain');
  await act(() => result.current.resume(identity));
  expect(result.current.error).toBe('uncertain');
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

test('checking a missing media intent remains read-only and preserves the unknown original', async () => {
  const posts: { body: unknown; intent: string | null }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init) => {
      if (init.method === 'POST') {
        posts.push({ body: init.body, intent: new Headers(init.headers).get('Idempotency-Key') });
        if (posts.length === 1)
          return Promise.reject(new TypeError('Disconnected before response'));
        return Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            headers: { 'Content-Type': 'image/png' },
          }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model, { owner: identity }));
  await act(() => result.current.run(identity, 'Blue bird', options));
  expect(result.current.error).toBe('notFound');
  await act(() => result.current.resume(identity));
  expect(posts).toHaveLength(1);
  expect(result.current.error).toBe('notFound');
});

test('a failed video terminal result preserves recovery without claiming wallet confirmation or generating again', async () => {
  const queries: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      queries.push(String(url));
      if (init.method === 'POST')
        return Promise.resolve(
          Response.json({ taskId: 'video_original', proof: 'proof' }, { status: 202 }),
        );
      if (String(url).includes('video='))
        return Promise.resolve(new Response(null, { status: 502 }));
      return Promise.resolve(Response.json({ balance_credits: '0.0000' }));
    }),
  );
  const videoModel = { ...model, id: 'runway' };
  const { result } = renderHook(() => useMediaRequest('video', videoModel, { owner: identity }));
  await act(() =>
    result.current.run(identity, 'Original video', {
      operation: operations.video,
      fields: { durationSeconds: 5, resolution: '720p', aspectRatio: '16:9' },
    }),
  );
  expect(result.current.error).toBe('failed');
  expect(queries.some((url) => url.includes('wallet=1'))).toBe(false);
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

test('a paid submission remains connected after the former browser generation deadline', async () => {
  const { createSubmission, sendSubmission } = await import('../request-recovery');
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const submission = createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.image,
    prompt: 'Original',
    settings: options.fields,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init: RequestInit) => {
      expect(init.method).toBe('POST');
      deadline.abort(new DOMException('Former browser deadline elapsed', 'TimeoutError'));
      init.signal?.throwIfAborted();
      return Promise.resolve(
        new Response(new Uint8Array([137, 80, 78, 71]), {
          headers: { 'Content-Type': 'image/png' },
        }),
      );
    }),
  );
  const response = await sendSubmission(identity, submission, new AbortController().signal);
  expect(response.status).toBe(200);
  expect(fetch).toHaveBeenCalledOnce();
});

test('an accepted video can finish after the previous browser deadline', async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init: RequestInit) => {
      deadline.abort(new DOMException('Previous browser deadline elapsed', 'TimeoutError'));
      init.signal?.throwIfAborted();
      return Promise.resolve(new Response('video', { headers: { 'Content-Type': 'video/mp4' } }));
    }),
  );
  const response = await observeVideoTask(
    { identity, model, taskId: 'video_original', proof: 'proof' },
    new AbortController().signal,
  );
  expect(response.headers.get('Content-Type')).toBe('video/mp4');
  expect(await response.text()).toBe('video');
});

test('stopped video observation does not claim confirmation when its resumed original task fails', async () => {
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      if (init.method === 'POST')
        return Promise.resolve(
          Response.json({ taskId: 'video_original', proof: 'proof' }, { status: 202 }),
        );
      reads++;
      if (reads === 1)
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => reject(new DOMException('Stopped waiting', 'AbortError')),
            { once: true },
          );
        });
      return Promise.resolve(new Response(null, { status: 502 }));
    }),
  );
  const { result } = renderHook(() =>
    useMediaRequest('video', { ...model, id: 'runway' }, { owner: identity }),
  );
  let first: Promise<void> = Promise.resolve();
  act(() => {
    first = result.current.run(identity, 'Original video', {
      operation: operations.video,
      fields: { durationSeconds: 5, resolution: '720p', aspectRatio: '16:9' },
    });
  });
  await waitFor(() => expect(reads).toBe(1));
  act(() => result.current.stop());
  await act(() => first);
  expect(result.current.hasVideo).toBe(true);
  await act(() => result.current.resume(identity));
  expect(result.current.error).toBe('failed');
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => typeof url === 'string' && url.includes('wallet=1')),
  ).toBe(false);
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

test('a running snapshot never replays a saved prefix and stops polling when the workspace leaves', async () => {
  const { createSubmission, recoverSubmission } = await import('../request-recovery');
  vi.useFakeTimers();
  try {
    const submission = createSubmission(identity, {
      expectedModelId: model.id,
      operation: operations.image,
      prompt: 'Original',
      settings: options.fields,
    });
    const controller = new AbortController();
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        requests.push(String(url));
        return Promise.resolve(
          Response.json({
            request_id: 'original',
            status: 'running',
            result_available: true,
            response: { complete: false },
          }),
        );
      }),
    );
    const lookup = recoverSubmission(identity, submission, { signal: controller.signal });
    const observed = lookup.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain('result=1');
    controller.abort(new DOMException('Workspace left', 'AbortError'));
    expect(await observed).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(3000);
    expect(requests).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test('expired video proof resumes the original intent with a fresh proof and never creates a second generation', async () => {
  const observations: string[] = [];
  let posts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url, init) => {
      const target = String(url);
      if (init?.method === 'POST') {
        posts++;
        return Promise.resolve(
          Response.json({ taskId: 'original_video', proof: 'expired' }, { status: 202 }),
        );
      }
      if (target.includes('video=')) {
        observations.push(target);
        return Promise.resolve(
          target.includes('proof=fresh')
            ? new Response('video', { headers: { 'Content-Type': 'video/mp4' } })
            : new Response(null, { status: 403 }),
        );
      }
      if (target.includes('result=1'))
        return Promise.resolve(
          Response.json({ taskId: 'original_video', proof: 'fresh' }, { status: 202 }),
        );
      if (target.includes('intent=') || target.includes('request='))
        return Promise.resolve(
          Response.json({ status: 'completed', task_status_url: '/pg/videos/original_video' }),
        );
      return Promise.resolve(Response.json({}));
    }),
  );
  const { result } = renderHook(() => useMediaRequest('video', model, { owner: identity }));
  await act(() =>
    result.current.run(identity, 'Original video', {
      operation: operations.video,
      fields: { resolution: '720p', durationSeconds: 5, aspectRatio: '16:9' },
    }),
  );
  await act(() => result.current.resume(identity));
  expect(result.current.items).toHaveLength(1);
  expect(posts).toBe(1);
  expect(observations.some((url) => url.includes('proof=fresh'))).toBe(true);
});
