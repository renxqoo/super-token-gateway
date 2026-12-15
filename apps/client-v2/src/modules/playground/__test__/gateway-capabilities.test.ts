import { coreGenerationFixture } from '../testing/core-generation-fixture';
import { afterEach, expect, test, vi } from 'vitest';
import { readPlaygroundCapabilities } from '../service/capabilities.server';
import type { PlaygroundPublication } from '../publication';
import { access } from './gateway-fixture';

const publication: PlaygroundPublication = {
  modelId: 'runway',
  kind: 'video',
  inputModalities: ['image', 'text'],
  outputModalities: ['video'],
  tasks: ['video-generation'],
  fields: [],
};
function request(query = '') {
  return new Request(
    `https://oneaster.example/api/playground/capabilities?locale=en&modelSlug=runway&expectedModelId=runway${query}`,
  );
}
function dependencies(value = publication) {
  return {
    headers: new Headers({ 'Cache-Control': 'private, no-store' }),
    readPublication: vi.fn(() => Promise.resolve(value)),
  };
}
function gateway(capability: Response, supportsLastFrame: boolean | null = false) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL) => {
      if (input.pathname.endsWith('/model-catalog/detail'))
        return Promise.resolve(
          Response.json({
            data: {
              media_capabilities: { supports_last_frame: supportsLastFrame },
              model: {
                model_name: 'runway',
                generation_capabilities: coreGenerationFixture(
                  'runway',
                  undefined,
                  supportsLastFrame === true,
                ),
                supported_endpoint_types: ['openai-video'],
                enable_groups: ['default'],
                pricing: { billing_plugin_variants: [{ plugin_key: 'kie' }] },
              },
            },
          }),
        );
      expect(input.pathname).toBe('/gateway-test/pg/capabilities');
      expect(input.searchParams.get('model')).toBe('runway');
      return Promise.resolve(capability);
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());
test('last-frame capability reads only the public catalog declaration and never depends on a private capability endpoint', async () => {
  gateway(
    Response.json({
      model: 'runway',
      supports_last_frame: false,
      audio_operations: [],
      private_data: 'hidden',
      provider_url: 'https://private.example',
    }),
    true,
  );
  const response = await readPlaygroundCapabilities(request(), access, dependencies());
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual({
    model: 'runway',
    supports_last_frame: true,
    audio_operations: [],
  });
});
test('a missing private endpoint cannot override unsupported or unknown public last-frame support', async () => {
  for (const declaration of [false, null]) {
    gateway(new Response(null, { status: 404 }), declaration);
    expect(
      await (await readPlaygroundCapabilities(request(), access, dependencies())).json(),
    ).toMatchObject({ supports_last_frame: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});
test.each(['&owner=99', '&locale=zh', '&kind=video'])(
  'unknown or duplicate capability query is rejected before any Core call: %s',
  async (query) => {
    const read = dependencies();
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(readPlaygroundCapabilities(request(query), access, read)).rejects.toMatchObject({
      status: 400,
    });
    expect(read.readPublication).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test('a model publication changed after page load requires refresh before capability reads', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  await expect(
    readPlaygroundCapabilities(
      request(),
      access,
      dependencies({ ...publication, modelId: 'new-model' }),
    ),
  ).rejects.toMatchObject({ status: 409, code: 'modelChanged' });
  expect(fetcher).not.toHaveBeenCalled();
});

test('music aliases remain available when Core has no private capability endpoint or pricing variants', async () => {
  const fetcher = vi.fn((input: URL) => {
    expect(input.pathname).toBe('/gateway-test/oneaster/v1/model-catalog/detail');
    return Promise.resolve(
      Response.json({
        data: {
          model: {
            model_name: 'suno-music',
            generation_capabilities: coreGenerationFixture('ai-music-api/generate'),
            enable_groups: ['default'],
            supported_endpoint_types: ['kie'],
            task_model: { plugin_key: 'kie', model_name: 'ai-music-api/generate' },
            pricing: {},
          },
        },
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const response = await readPlaygroundCapabilities(
    new Request(
      'https://oneaster.example/api/playground/capabilities?locale=en&modelSlug=suno-api&expectedModelId=suno-music',
    ),
    access,
    dependencies({
      ...publication,
      modelId: 'suno-music',
      kind: 'audio',
      tasks: ['music-generation'],
      outputModalities: ['audio'],
    }),
  );
  expect(await response.json()).toMatchObject({ model: 'suno-music', audio_operations: ['music'] });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('video aliases expose the Core capability without provider pricing variants', async () => {
  const { projectVisualCapabilities } = await import('../service/catalog.server');
  const model = {
    model_name: 'custom-video-alias',
    enable_groups: ['default'],
    supported_endpoint_types: ['openai-video'],
    task_model: { plugin_key: 'fixture-provider', model_name: 'provider/custom-video' },
    pricing: {},
  };
  const capability = {
    version: 1,
    visual: {
      kind: 'video',
      minPrompt: 1,
      maxPrompt: 1000,
      text: true,
      references: 0,
      referenceMaxBytes: 1024,
      referenceMaxDimension: 4096,
      aspectRatios: ['16:9'],
      specifications: [{ resolution: '720p', durations: [4, 8, 15] }],
      supportsLastFrame: false,
      cameraFixed: false,
      generateAudio: false,
    },
  };
  expect(
    projectVisualCapabilities(
      { ...model, generation_capabilities: capability },
      model.model_name,
      'video',
    ),
  ).toMatchObject({
    kind: 'video',
    modelId: 'custom-video-alias',
    specifications: [{ resolution: '720p', durations: [4, 8, 15] }],
  });
  expect(projectVisualCapabilities(model, model.model_name, 'video')).toBeNull();
  expect(
    projectVisualCapabilities(
      {
        ...model,
        generation_capabilities: {
          ...capability,
          visual: { ...capability.visual, specifications: [] },
        },
        pricing: { billing_usage_schema: { duration: { unit: 'second', enum: [2, 3] } } },
      },
      model.model_name,
      'video',
    ),
  ).toBeNull();
});
