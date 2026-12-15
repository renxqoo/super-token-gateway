import { act, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { useMediaRequest } from '../media-request';
import { createSubmission, restoreSubmission } from '../request-recovery';
import {
  playgroundQueryOwner as identity,
  renderHookWithPlaygroundQuery as renderHook,
} from '../testing/query-provider';

const model = { id: 'video-model', name: 'Video model', slug: 'video-model', locale: 'en' };
const taskPath = '/pg/videos/original_video';

function retainVideo() {
  return createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.video,
    prompt: 'Original video prompt',
    settings: {},
  });
}

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

test('a restored video can resume with its valid receipt when request metadata becomes unavailable', async () => {
  retainVideo();
  let metadataAvailable = true;
  const videoReads: string[] = [];
  const fetcher = vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    if (url.searchParams.has('video')) {
      videoReads.push(url.search);
      return Promise.resolve(
        metadataAvailable
          ? new Response(null, { status: 202 })
          : new Response('original video bytes', { headers: { 'Content-Type': 'video/mp4' } }),
      );
    }
    if (init?.method === 'POST' || !metadataAvailable)
      return Promise.resolve(new Response(null, { status: 404 }));
    if (url.searchParams.has('result'))
      return Promise.resolve(
        Response.json({ taskId: 'original_video', proof: 'saved_proof' }, { status: 202 }),
      );
    return Promise.resolve(Response.json({ status: 'completed', task_status_url: taskPath }));
  });
  vi.stubGlobal('fetch', fetcher);
  const { result } = renderHook(() =>
    useMediaRequest('video', model, { owner: identity, creation: true }),
  );
  await waitFor(() => expect(videoReads).toHaveLength(1));

  act(() => result.current.stop());
  metadataAvailable = false;
  await act(() => result.current.resume(identity));
  expect(result.current.items.map(({ type, size }) => ({ type, size }))).toEqual([
    { type: 'video/mp4', size: 20 },
  ]);
  expect(videoReads).toEqual([
    expect.stringContaining('proof=saved_proof'),
    expect.stringContaining('proof=saved_proof'),
  ]);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

test('a restored video with a failed linked task releases recovery without requesting its receipt', async () => {
  retainVideo();
  const fetcher = vi.fn((input: string) => {
    const url = new URL(input, window.location.origin);
    if (url.searchParams.has('result')) return Promise.resolve(new Response(null, { status: 502 }));
    return Promise.resolve(
      Response.json({
        status: 'completed',
        task_status: 'FAILURE',
        task_status_url: taskPath,
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const { result } = renderHook(() =>
    useMediaRequest('video', model, { owner: identity, creation: true }),
  );
  await waitFor(() => expect(restoreSubmission(identity, model.id)).toBeUndefined());
  expect(result.current.pending).toBe(false);
  expect(result.current.hasRecovery).toBe(false);
  expect(result.current.error).toBeNull();
  expect(fetcher).toHaveBeenCalledOnce();
});
