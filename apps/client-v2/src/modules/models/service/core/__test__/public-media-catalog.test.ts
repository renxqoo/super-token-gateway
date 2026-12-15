import { afterEach, expect, it, vi } from 'vitest';
import { readModelCatalog } from '../../../server';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it.each(['image', 'video'])(
  'catalog %s endpoint remains valid without inventing native limits or unsupported media schema',
  async (kind) => {
    vi.stubEnv('ONEASTER_API_ORIGIN', 'https://api.example');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          data: {
            model: {
              model_name: `vendor/${kind}`,
              enable_groups: ['default'],
              supported_endpoint_types: [kind === 'video' ? 'openai-video' : 'image-generation'],
              pricing: { mode: 'tiered_expr', billing_expr: 'unsupported' },
              supplier_secret: 'private',
            },
            group_ratio: { default: 1 },
          },
        }),
      ),
    );
    expect(await readModelCatalog(`vendor/${kind}`)).toEqual({
      status: 'available',
      detail: {
        modelName: `vendor/${kind}`,
        kind,
        available: true,
        supportsChat: false,
        pricingStatus: 'unavailable',
        summaries: [],
        directoryPrice: null,
        rows: [],
        priceGroups: [],
        textQuote: null,
        mediaGeneration: null,
      },
    });
  },
);

it.each([true, false])(
  'last-frame support %s comes from the same model capability used during execution',
  async (supportsLastFrame) => {
    const { coreGenerationFixture } = await import('../../../../playground/testing');
    const { parseModelCatalogDetail } = await import('../read-model-catalog.server');
    const detail = parseModelCatalogDetail({
      data: {
        model: {
          model_name: 'runway',
          enable_groups: ['default'],
          supported_endpoint_types: ['openai-video'],
          pricing: {},
          generation_capabilities: coreGenerationFixture('runway', undefined, supportsLastFrame),
        },
        media_capabilities: { supports_last_frame: !supportsLastFrame },
      },
    });
    expect(detail.mediaGeneration).toMatchObject({ kind: 'video', supportsLastFrame });
  },
);
it('malformed capability evidence never promotes executable controls', async () => {
  const { parseModelCatalogDetail } = await import('../read-model-catalog.server');
  const detail = parseModelCatalogDetail({
    data: {
      model: {
        model_name: 'runway',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing: {},
        generation_capabilities: {
          version: 1,
          visual: { kind: 'video', supportsLastFrame: 'yes' },
        },
      },
    },
  });
  expect(detail.mediaGeneration).toBeNull();
});
