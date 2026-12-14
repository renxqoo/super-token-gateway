import { renderHookWithPlaygroundQuery as renderHook } from '../testing/query-provider';
import { act, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { createSubmission } from '../request-recovery';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useMediaRequest } from '../media-request';
import { readMediaOutputs } from '../media-response';
import { operations } from '../contract';

const identity = { id: '42', issuer: 'https://core.example' };
const model = { id: 'nano-banana-pro', name: 'Nano', slug: 'nano-banana-pro', locale: 'en' };
const options = { operation: operations.image, fields: { resolution: '1K', aspectRatio: '1:1' } };
const revokeObjectURL = vi.fn();
const batch = (values: string[]) =>
  Response.json({
    items: values.map((data) => ({ type: 'image', mime_type: 'image/png', data: btoa(data) })),
  });
beforeEach(() => {
  sessionStorage.clear();
  let index = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: () => `blob:result-${++index}`,
      revokeObjectURL,
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

test('image batches display every returned output and the next intent replaces the whole prior batch', async () => {
  let post = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init) =>
      Promise.resolve(
        init?.method === 'POST'
          ? batch(post++ === 0 ? ['first', 'second', 'third'] : ['new-a', 'new-b'])
          : Response.json({}),
      ),
    ),
  );
  const { result } = renderHook(() => useMediaRequest('image', model));
  await act(() => result.current.run(identity, 'First prompt', options));
  expect(result.current.items.map(({ prompt }) => prompt)).toEqual([
    'First prompt',
    'First prompt',
    'First prompt',
  ]);
  const oldUrls = result.current.items.map(({ url }) => url);
  await act(() => result.current.run(identity, 'Latest prompt', options));
  expect(result.current.items.map(({ prompt }) => prompt)).toEqual([
    'Latest prompt',
    'Latest prompt',
  ]);
  for (const url of oldUrls) expect(revokeObjectURL).toHaveBeenCalledWith(url);
});

test('an aborted old intent cannot replace the complete latest intent batch', async () => {
  const late = Promise.withResolvers<Response>();
  let post = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init) => {
      if (init?.method !== 'POST') return Promise.resolve(Response.json({}));
      return post++ === 0 ? late.promise : Promise.resolve(batch(['latest-1', 'latest-2']));
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model));
  let first: Promise<void>;
  act(() => {
    first = result.current.run(identity, 'Old', options);
  });
  await act(async () => {
    await Promise.resolve();
    result.current.stop();
  });
  await act(() => result.current.run(identity, 'New', options));
  await act(async () => {
    late.resolve(batch(['old']));
    await first;
  });
  expect(result.current.items.map(({ prompt }) => prompt)).toEqual(['New', 'New']);
});

test('two music tracks remain two playable audio assets and transcription is a text output', async () => {
  const music = await readMediaOutputs(
    'audio',
    Response.json({
      items: [
        { type: 'audio', mime_type: 'audio/mpeg', data: btoa('track-one') },
        { type: 'audio', mime_type: 'audio/mpeg', data: btoa('track-two') },
      ],
    }),
  );
  expect(music).toHaveLength(2);
  expect(await music[0].blob.text()).toBe('track-one');
  expect(await music[1].blob.text()).toBe('track-two');
  const transcript = await readMediaOutputs(
    'audio',
    Response.json({
      items: [{ type: 'text', mime_type: 'text/plain', text: 'Original words\nSecond line' }],
    }),
  );
  expect(transcript[0].text).toBe('Original words\nSecond line');
  expect(transcript[0].blob.type).toBe('text/plain');
});

test.each([
  { items: [{ type: 'image', mime_type: 'text/html', data: btoa('<html>error</html>') }] },
  { items: [{ type: 'image', mime_type: 'image/png', data: 'not-base64!' }] },
  { items: [] },
])('invalid or empty upstream outputs never become successful image results: %j', async (body) => {
  await expect(readMediaOutputs('image', Response.json(body))).rejects.toThrow();
});

test('wallet speech creates an intent, carries no inference key and can recover with read-only requests', async () => {
  let captured: RequestInit | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((_url, init) => {
      if (init?.method === 'POST') {
        captured = init;
        return Promise.resolve(
          new Response('audio', { headers: { 'Content-Type': 'audio/mpeg' } }),
        );
      }
      return Promise.resolve(Response.json({}));
    }),
  );
  const { result } = renderHook(() => useMediaRequest('audio', model));
  await act(() =>
    result.current.run(identity, 'Speak to me', {
      operation: operations.speech,
      fields: { voice: 'alloy' },
    }),
  );
  expect(new Headers(captured?.headers).get('Idempotency-Key')).toMatch(/^[\da-f-]{36}$/);
  expect(new Headers(captured?.headers).has('X-OneAster-Inference-Key')).toBe(false);
  expect(JSON.parse(typeof captured?.body === 'string' ? captured.body : '{}')).toMatchObject({
    operation: 'audio.speech',
    nativeBody: JSON.stringify({
      model: model.id,
      input: 'Speak to me',
      voice: 'alloy',
      response_format: 'mp3',
    }),
  });
  expect(result.current.items).toHaveLength(1);
});

test('StrictMode remount resumes the original media request without creating a new generation', async () => {
  createSubmission(identity, {
    expectedModelId: model.id,
    operation: operations.image,
    prompt: 'Original',
    settings: options.fields,
  });
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((input, init) => {
      if (init?.method === 'POST') throw new Error('Unexpected paid generation');

      if (String(input).includes('result=1'))
        return Promise.resolve(
          new Response('original-image', {
            headers: { 'Content-Type': 'image/png', 'X-OneAster-Recovery-Complete': 'true' },
          }),
        );
      reads++;
      return Promise.resolve(
        Response.json({
          request_id: 'saved_request',
          status: 'completed',
          result_available: true,
          response: { complete: true },
        }),
      );
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model, { owner: identity }), {
    wrapper: StrictMode,
  });
  await waitFor(() => expect(result.current.items).toHaveLength(1));
  expect(result.current.pending).toBe(false);
  expect(reads).toBeGreaterThanOrEqual(1);
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
});

test('references finish uploading before freezing the intent and original recovery never uploads a second receipt', async () => {
  const uploaded = {
    url: 'https://tempfile.redpandaai.co/reference.png',
    mime_type: 'image/png',
    size_bytes: 100,
    width: 1,
    height: 1,
    receipt: 'signed-upstream-receipt',
    proof: 'owner-model-proof',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    role: 'reference',
  };
  const ready = Promise.withResolvers<Response>();
  const submissions: unknown[] = [];
  let uploads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((input, init) => {
      if (String(input).endsWith('/references')) {
        uploads++;
        return ready.promise;
      }
      if (init?.method === 'POST') {
        submissions.push(typeof init.body === 'string' ? JSON.parse(init.body) : null);
        return Promise.reject(new TypeError('Lost generation response'));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );
  const { result } = renderHook(() => useMediaRequest('image', model, { owner: identity }));
  let generation: Promise<void>;
  act(() => {
    generation = result.current.run(identity, 'Edit this image', {
      operation: operations.edit,
      fields: options.fields,
      files: [new File(['PNG'], 'input.png', { type: 'image/png' })],
    });
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(submissions).toHaveLength(0);
  await act(async () => {
    ready.resolve(Response.json({ reference: uploaded }));
    await generation;
  });
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({
    references: [uploaded],
    nativeBody: expect.stringContaining(uploaded.url),
  });
  await act(() => result.current.resume(identity));
  expect(uploads).toBe(1);
  expect(submissions).toHaveLength(1);
  expect(result.current.error).toBe('notFound');
});

test.each(['rejected', 'partial'] as const)(
  'discarding a %s intent immediately unlocks recovery without clearing the old task error or silently posting again',
  async (state) => {
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_input, init) => {
        if (init?.method !== 'POST') return Promise.resolve(Response.json({}));
        posts++;
        if (state === 'rejected') return Promise.resolve(new Response(null, { status: 400 }));
        const response = batch(['partial-output']);
        response.headers.set('X-OneAster-Recovery-Complete', 'false');
        return Promise.resolve(response);
      }),
    );
    const { result } = renderHook(() => useMediaRequest('image', model, { owner: identity }));
    await act(() => result.current.run(identity, 'Frozen original input', options));
    expect(result.current.hasRecovery).toBe(true);
    const error = state === 'rejected' ? 'invalid' : 'uncertain';
    expect(result.current.error).toBe(error);
    act(() => result.current.discardVideo());
    expect(result.current.hasRecovery).toBe(false);
    expect(result.current.hasVideo).toBe(false);
    expect(result.current.error).toBe(error);
    expect(result.current.items).toHaveLength(state === 'partial' ? 1 : 0);
    expect(posts).toBe(1);
  },
);
