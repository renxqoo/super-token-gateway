import { expect, test } from 'vitest';
import { projectVisualCapabilities } from '../service/catalog.server';

const declared = {
  kind: 'video',
  minPrompt: 1,
  maxPrompt: 7000,
  text: true,
  references: 1,
  referenceMaxBytes: 8388608,
  referenceMaxDimension: 8192,
  aspectRatios: ['1:1'],
  specifications: [{ resolution: 'new-format', durations: [7, 11] }],
  supportsLastFrame: false,
  cameraFixed: false,
  generateAudio: true,
};

test('regression: a backend-declared model from a new provider executes without a client model table', () => {
  expect(
    projectVisualCapabilities(
      {
        model_name: 'new/model',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        generation_capabilities: { version: 1, visual: declared },
        pricing: {},
      },
      'new/model',
      'video',
    ),
  ).toEqual({ ...declared, modelId: 'new/model' });
});

test('regression: pricing variants never recreate missing execution capabilities', () => {
  expect(
    projectVisualCapabilities(
      {
        model_name: 'runway',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: { billing_plugin_variants: [{ plugin_key: 'kie' }] },
      },
      'runway',
      'video',
    ),
  ).toBeNull();
});

test('regression: supplier CDN reads use backend host declarations and never forward session credentials', async () => {
  const { readProviderImage } = await import('../service/provider-image.server');
  const { vi } = await import('vitest');
  const fetcher = vi.fn((_input: URL, init: RequestInit) => {
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    return Promise.resolve(
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    expect(
      await readProviderImage('https://new-cdn.example/image.png', new AbortController().signal, [
        'new-cdn.example',
      ]),
    ).toHaveLength(4);
    await expect(
      readProviderImage('https://other.example/image.png', new AbortController().signal, [
        'new-cdn.example',
      ]),
    ).rejects.toMatchObject({ status: 502 });
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('regression: an eight-second motion upload submits measured seconds with its receipts', async () => {
  const { vi } = await import('vitest');
  const { access, request, stubReceiptConfig } = await import('./gateway-fixture');
  const { referenceProof } = await import('../service/reference-proof.server');
  const { executePlayground } = await import('../service/execute.server');
  stubReceiptConfig();
  const model = 'new/motion';
  const reference = (role: 'first_frame' | 'motion_reference') => {
    const value = {
      url: `https://new-cdn.example/${role}`,
      mime_type: role === 'first_frame' ? ('image/png' as const) : ('video/mp4' as const),
      size_bytes: 100,
      width: 320,
      height: 480,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      receipt: 'test-receipt',
      role,
      ...(role === 'motion_reference' ? { duration_seconds: 8.04 } : {}),
    };
    return {
      ...value,
      proof: referenceProof(access, { model, operation: 'video.image-to-video' }, value),
    };
  };
  const fetcher = vi.fn((url: URL, init: RequestInit) => {
    if (url.pathname.endsWith('/detail'))
      return Promise.resolve(
        Response.json({
          data: {
            model: {
              model_name: model,
              enable_groups: ['default'],
              supported_endpoint_types: ['openai-video'],
              generation_capabilities: {
                version: 1,
                visual: {
                  ...declared,
                  text: false,
                  motionReference: {
                    maxBytes: 33554432,
                    maxDimension: 8192,
                    minDuration: 3,
                    maxDuration: 30,
                  },
                  specifications: [{ resolution: '720p', durations: [3, 9] }],
                },
              },
            },
          },
        }),
      );
    expect(url.pathname).toBe('/gateway-test/pg/videos');
    expect(JSON.parse(typeof init.body === 'string' ? init.body : '{}')).toMatchObject({
      model,
      seconds: '9',
      input_reference: 'https://new-cdn.example/first_frame',
      image_receipt: 'test-receipt',
      video_url: 'https://new-cdn.example/motion_reference',
      video_receipt: 'test-receipt',
    });
    return Promise.resolve(Response.json({ id: 'motion_eight', status: 'queued' }));
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    const response = await executePlayground(
      request({
        locale: 'en',
        modelSlug: 'new-motion',
        expectedModelId: model,
        operation: 'video.image-to-video',
        prompt: 'Move',
        settings: { resolution: '720p', durationSeconds: 3, generateAudio: false },
        references: [reference('first_frame'), reference('motion_reference')],
      }),
      access,
      {
        headers: new Headers(),
        readPublication: () =>
          Promise.resolve({
            modelId: model,
            kind: 'video',
            inputModalities: ['image', 'video'],
            outputModalities: ['video'],
            tasks: ['video-generation'],
            fields: [],
          }),
      },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      taskId: 'motion_eight',
      proof: expect.any(String),
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('regression: audio presets accept backend field limits and do not turn CMS voice labels into an allowlist', async () => {
  const { audioPreset } = await import('../audio-draft');
  const instructions = 'a'.repeat(1500);
  expect(
    audioPreset(
      { voice: 'new-provider-voice', instructions },
      {
        capabilities: {
          operations: ['speech'],
          speechProtocol: 'standard',
          maxPrompt: 7000,
          fieldLimits: { instructions: 2000, voice: 40 },
        },
        voices: [{ value: 'cms-example', label: 'Example' }],
      },
    ),
  ).toEqual({ values: { voice: 'new-provider-voice', instructions }, skipped: false });
});

test('regression: server audio validation enforces the current backend parameter limits', async () => {
  const { validateAudio } = await import('../service/audio.server');
  const input = {
    kind: 'audio' as const,
    operation: 'audio.speech' as const,
    model: 'new/audio',
    expectedModelId: 'new/audio',
    modelSlug: 'new-audio',
    locale: 'en',
    prompt: 'Hello',
    settings: { protocol: 'standard' as const, voice: 'new-voice', instructions: 'a'.repeat(1500) },
  };
  const capability = {
    operations: ['speech' as const],
    speechProtocol: 'standard' as const,
    maxPrompt: 7000,
    fieldLimits: { voice: 40, instructions: 2000 },
  };
  expect(() => validateAudio(input, capability)).not.toThrow();
  expect(() =>
    validateAudio(input, { ...capability, fieldLimits: { instructions: 1499 } }),
  ).toThrow();
  expect(() => validateAudio(input, { ...capability, voices: ['declared-voice'] })).toThrow();
});

test.each([50, 51, -1, 1.5])(
  'video metadata with %s references does not use the upload array limit',
  (references) => {
    const result = projectVisualCapabilities(
      {
        model_name: 'provider/video',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        generation_capabilities: {
          version: 1,
          visual: {
            ...declared,
            references,
            supportsLastFrame: true,
            automaticDuration: { value: -1, reserveSeconds: 45 },
          },
        },
      },
      'provider/video',
      'video',
    );
    if (references === 50)
      expect(result).toMatchObject({
        references: 50,
        supportsLastFrame: true,
        generateAudio: true,
        specifications: [{ durations: [7, 11] }],
      });
    else expect(result).toBeNull();
  },
);
