import { audioCatalogFixture as catalog } from './gateway-fixture';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { operations } from '../contract';
import { executePlayground } from '../service/execute.server';
import { observeVideo } from '../service/video.server';
import { recoverPlayground } from '../service/recovery.server';
import { projectAudioCapabilities } from '../service/catalog.server';
import { validateAudioFile, audioFileLimit } from '../service/audio-file.server';
import { access, mp3, payload, request, stubReceiptConfig } from './gateway-fixture';
import type { PlaygroundPublication } from '../publication';

beforeEach(stubReceiptConfig);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const publication: PlaygroundPublication = {
  modelId: '',
  kind: 'audio',
  tasks: ['speech-generation', 'music-generation', 'speech-recognition'],
  inputModalities: ['text', 'audio'],
  outputModalities: ['audio', 'text'],
  fields: [],
};
function audioRun(body: object | FormData, model: string) {
  return executePlayground(request(body), access, {
    headers: new Headers(),
    readPublication: () => Promise.resolve({ ...publication, modelId: model }),
  });
}
function transport(
  model: string,
  handle: (path: string, init: RequestInit) => Response,
  endpoint?: string,
) {
  const fetcher = vi.fn((url: URL, init: RequestInit) => {
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer private-wallet-session');
    const path = url.pathname.replace('/gateway-test', '');
    return path === '/oneaster/v1/model-catalog/detail'
      ? Response.json(catalog(model, endpoint))
      : handle(path, init);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

test.each([operations.transcribe, operations.translate])(
  'standard %s forwards the actual multipart file and returns safe text',
  async (operation) => {
    const model = 'whisper-1';
    transport(
      model,
      (path, init) => {
        expect(path).toBe(
          operation === operations.transcribe
            ? '/pg/audio/transcriptions'
            : '/pg/audio/translations',
        );
        expect(new Headers(init.headers).get('Idempotency-Key')).toBe('fixture-original-intent');
        expect(new Headers(init.headers).has('Content-Type')).toBe(false);
        if (!(init.body instanceof FormData)) throw new Error('Expected actual multipart');
        expect(init.body.get('model')).toBe(model);
        expect(init.body.get('response_format')).toBe('json');
        const file = init.body.get('file');
        if (!(file instanceof File)) throw new Error('Expected audio file');
        expect(file.name).toBe('recording.mp3');
        expect(file.size).toBe(mp3.length);
        expect(init.body.get('language')).toBe(operation === operations.transcribe ? 'en' : null);
        return Response.json({ text: 'A clear transcript.', provider_secret: 'must not leak' });
      },
      operation === operations.transcribe ? '/v1/audio/transcriptions' : '/v1/audio/translations',
    );
    const form = new FormData();
    form.set(
      'payload',
      JSON.stringify(
        payload(model, operation, {
          settings: operation === operations.transcribe ? { language: 'en' } : {},
        }),
      ),
    );
    form.set('reference', new File([mp3], 'recording.mp3', { type: 'audio/mpeg' }));
    const response = await audioRun(form, model);
    expect(await response.json()).toEqual({
      items: [{ type: 'text', mime_type: 'text/plain', text: 'A clear transcript.' }],
    });
  },
);

test.each([
  new File(['html'], 'recording.mp3', { type: 'audio/mpeg' }),
  new File([mp3], 'recording.wav', { type: 'audio/wav' }),
  new File([mp3], 'recording.exe', { type: 'audio/mpeg' }),
  new File([mp3], 'recording.mp3', { type: 'text/plain' }),
])('a mismatched audio file $name ($type) never reaches Core', async (file) => {
  const forward = vi.fn();
  vi.stubGlobal('fetch', forward);
  const form = new FormData();
  form.set('payload', JSON.stringify(payload('whisper-1', operations.transcribe, {})));
  form.set('reference', file);
  await expect(audioRun(form, 'whisper-1')).rejects.toMatchObject({ status: 415 });
  expect(forward).not.toHaveBeenCalled();
});

test('the explicit BFF audio file limit is enforced before upstream work', async () => {
  await expect(
    validateAudioFile(
      new File([new Uint8Array(audioFileLimit + 1)], 'large.mp3', { type: 'audio/mpeg' }),
    ),
  ).rejects.toMatchObject({ status: 413 });
});

test('Suno keeps both authenticated artifact tracks and binds observation to audio kind and owner', async () => {
  const model = 'ai-music-api/generate';
  let creates = 0;
  const fetcher = transport(model, (path, init) => {
    if (path === '/pg/tasks/kie') {
      creates += 1;
      expect(typeof init.body).toBe('string');
      expect(JSON.parse(typeof init.body === 'string' ? init.body : '{}')).toEqual({
        model,
        prompt: 'Calm',
        audio: {
          mode: 'music',
          music_version: 'V6',
          custom_mode: false,
          instrumental: true,
          style: 'Piano',
        },
      });
      return Response.json({ task_id: 'audio_two_tracks', provider_secret: 'hidden' });
    }
    if (path === '/pg/tasks/audio_two_tracks')
      return Response.json({ task_id: 'audio_two_tracks', status: 'SUCCESS' });
    if (path === '/pg/tasks/audio_two_tracks/artifacts')
      return Response.json({
        task_id: 'audio_two_tracks',
        artifacts: [
          {
            key: 'audio-1',
            type: 'audio',
            mime_type: 'audio/mpeg',
            content_url: 'https://evil.example/token',
          },
          {
            key: 'audio-2',
            type: 'audio',
            mime_type: 'audio/mpeg',
            content_url: 'https://evil.example/token',
          },
        ],
      });
    expect([
      '/pg/tasks/audio_two_tracks/artifacts/audio-1/content',
      '/pg/tasks/audio_two_tracks/artifacts/audio-2/content',
    ]).toContain(path);
    return new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const created = await audioRun(
    payload(model, operations.music, {
      prompt: 'Calm',
      settings: {
        taskPath: '/pg/tasks/kie',
        musicVersion: 'V6',
        customMode: false,
        instrumental: true,
        style: 'Piano',
      },
    }),
    model,
  );
  const receipt = await created.json();
  expect(receipt.kind).toBe('audio');
  const query = `https://oneaster.example/api/playground?video=${receipt.taskId}&model=${encodeURIComponent(model)}&proof=${encodeURIComponent(receipt.proof)}`;
  await expect(observeVideo(new Request(query), access, new Headers())).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    observeVideo(
      new Request(`${query}&kind=audio`),
      { ...access, user: { ...access.user, id: '43' } },
      new Headers(),
    ),
  ).rejects.toMatchObject({ status: 403 });
  const response = await observeVideo(new Request(`${query}&kind=audio`), access, new Headers());
  expect(await response.json()).toEqual({
    items: [0, 1].map(() => ({
      type: 'audio',
      mime_type: 'audio/mpeg',
      data: Buffer.from(mp3).toString('base64'),
    })),
  });
  expect(creates).toBe(1);
  expect(fetcher.mock.calls.every(([url]) => url.origin === 'https://core.example')).toBe(true);
});

test('Gemini speech uses the exact KIE adapter and validates the allowed voice before payment', async () => {
  const model = 'google/gemini-3-8-flash-tts';
  let creates = 0;
  transport(model, (path, init) => {
    creates += 1;
    expect(path).toBe('/pg/tasks/kie');
    expect(JSON.parse(typeof init.body === 'string' ? init.body : '{}')).toEqual({
      model,
      prompt: 'Hello',
      audio: { mode: 'speech', voice: 'Fola', instructions: 'Warmly' },
    });
    return Response.json({ task_id: 'gemini_audio' });
  });
  expect(
    (
      await audioRun(
        payload(model, operations.speech, {
          prompt: 'Hello',
          settings: {
            protocol: 'task',
            taskPath: '/pg/tasks/kie',
            voice: 'Fola',
            instructions: 'Warmly',
          },
        }),
        model,
      )
    ).status,
  ).toBe(202);
  await expect(
    audioRun(
      payload(model, operations.speech, {
        prompt: 'Hello',
        settings: { protocol: 'task', taskPath: '/pg/tasks/kie', voice: 'forged' },
      }),
      model,
    ),
  ).rejects.toMatchObject({ status: 422, field: 'voice' });
  expect(creates).toBe(1);
});

test('audio capabilities require backend declarations and enabled groups without endpoint inference', () => {
  const entry = catalog('ai-music-api/generate').data.model;
  expect(projectAudioCapabilities(entry)).toMatchObject({ operations: ['music'] });
  expect(projectAudioCapabilities({ ...entry, enable_groups: [] })).toBeUndefined();
  expect(
    projectAudioCapabilities({ ...entry, generation_capabilities: undefined }),
  ).toBeUndefined();
  expect(
    projectAudioCapabilities({ ...entry, generation_capabilities: { version: 9 } }),
  ).toBeUndefined();
  const standard = catalog('whisper-1', '/v1/audio/transcriptions').data;
  expect(projectAudioCapabilities(standard.model)).toMatchObject({ operations: ['transcribe'] });
  expect(
    projectAudioCapabilities({ ...standard.model, generation_capabilities: undefined }),
  ).toBeUndefined();
});

test('audio response recovery decodes original base64 and never posts a replacement request', async () => {
  const fetcher = transport('voice/model', (path, init) => {
    expect(path).toBe('/pg/requests/by-intent');
    expect(init.method).toBeUndefined();
    return Response.json({
      request_id: 'original_audio',
      request_path: '/pg/audio/speech',
      status: 'completed',
      result_available: true,
      response: {
        status: 200,
        content_type: 'audio/mpeg',
        encoding: 'base64',
        body: Buffer.from(mp3).toString('base64'),
        complete: true,
      },
    });
  });
  const response = await recoverPlayground(
    new Request(
      'https://oneaster.example/api/playground?intent=original&model=voice%2Fmodel&result=1',
    ),
    access,
    new Headers(),
  );
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp3);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('an original KIE task is recovered with an audio proof without resubmitting', async () => {
  transport('ai-music-api/generate', () =>
    Response.json({
      request_id: 'original_task',
      request_path: '/pg/tasks/kie',
      status: 'completed',
      result_available: false,
      task_id: 'audio_original',
      task_status_url: '/pg/tasks/audio_original',
    }),
  );
  const response = await recoverPlayground(
    new Request(
      'https://oneaster.example/api/playground?intent=original&model=ai-music-api%2Fgenerate&result=1',
    ),
    access,
    new Headers(),
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toMatchObject({
    taskId: 'audio_original',
    kind: 'audio',
    proof: expect.any(String),
  });
});

test('unknown and missing audio tasks are observed once without creating another paid task', async () => {
  const { videoReceiptSigner } = await import('../service/video-receipt.server');
  const model = 'ai-music-api/generate';
  for (const status of ['UNKNOWN', 'missing']) {
    const fetcher = transport(model, (path, init) => {
      expect(path).toBe('/pg/tasks/original_uncertain');
      expect(init.method).toBeUndefined();
      return status === 'missing'
        ? new Response(null, { status: 404 })
        : Response.json({ task_id: 'original_uncertain', status });
    });
    const proof = videoReceiptSigner(access, model, 'audio')('original_uncertain');
    await expect(
      observeVideo(
        new Request(
          `https://oneaster.example/api/playground?video=original_uncertain&model=${encodeURIComponent(model)}&kind=audio&proof=${encodeURIComponent(proof)}`,
        ),
        access,
        new Headers(),
      ),
    ).rejects.toMatchObject({ status: status === 'missing' ? 404 : 409 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
});

test('aborting audio observation removes its poll timer and never resubmits', async () => {
  const { observeAudio } = await import('../service/audio.server');
  const { createCore } = await import('../service/core.server');
  vi.useFakeTimers();
  try {
    const fetcher = transport('ai-music-api/generate', () =>
      Response.json({ task_id: 'pending_audio', status: 'IN_PROGRESS' }),
    );
    const controller = new AbortController();
    const pending = observeAudio(
      createCore(access, controller.signal),
      'pending_audio',
      new Headers(),
    );
    const rejected = expect(pending).rejects.toThrow('Stopped');
    await vi.advanceTimersByTimeAsync(1);
    controller.abort(new Error('Stopped'));
    await rejected;
    await vi.advanceTimersByTimeAsync(9000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
