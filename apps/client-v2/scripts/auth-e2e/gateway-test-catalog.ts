import { videoSecondDisplay } from '../../src/modules/models/testing/video-quote';
import { coreGenerationFixture } from '../../src/modules/playground/testing/core-generation-fixture';
import { studioTestModels } from '../studio-e2e/studio-test-models';
import { mediaGenerationModels } from '../media-studio-e2e/media-generation-state';

export function gatewayTestCatalog() {
  const names = [
    ...new Set([
      ...studioTestModels,
      'nano-banana-pro',
      'runway',
      'test/fast',
      'test/fast-v2',
      'test/precise',
      'fixture-model',
      ...['image', 'video'].flatMap((kind) =>
        mediaGenerationModels(kind).map((model) => model.model),
      ),
      'core-only/public-image',
      'core-only/pricing-video',
      'gpt-6-sol',
      ...Array.from({ length: 24 }, (_, index) => `pricing/scroll-${index + 1}`),
    ]),
  ];
  return names.map((model) => {
    const image = model.includes('image') || model === 'nano-banana-pro';
    const video = model.includes('video') || model === 'runway';
    return {
      model_name: model,
      generation_capabilities: coreGenerationFixture(model, video ? [5, 10] : undefined, true),
      display_name: model,
      description: '',
      tags: mediaKind(image, video),
      enable_groups: ['default'],
      supported_endpoint_types: [endpoint(image, video)],
      ...officialPrice(model),
      pricing:
        model === 'gpt-6-sol'
          ? {
              mode: 'tiered_expr',
              billing_expr:
                'len <= 272000 ? tier("base", p * 0.9 + c * 4.5 + cr * 0.09) : tier("long", p * 1.8 + c * 6.75 + cr * 0.18)',
            }
          : pricing(image, video),
    };
  });
}

export function gatewayTestCatalogMetadata() {
  return {
    media_capabilities: { supports_last_frame: true },
    vendors: [],
    group_ratio: { default: 1 },
    usable_group: { default: 'Default group' },
    auto_groups: ['default'],
    supported_endpoint: {
      openai: { path: '/v1/chat/completions', method: 'POST' },
      'image-generation': { path: '/v1/images/generations', method: 'POST' },
      'audio-speech': { path: '/v1/audio/speech', method: 'POST' },
    },
    pricing_version: 'test-catalog-revision',
  };
}

function mediaKind(image: boolean, video: boolean) {
  if (image) return 'image';
  if (video) return 'video';
  return 'text';
}
function pricing(image: boolean, video: boolean) {
  if (image)
    return {
      mode: 'per_request',
      quota_type: 1,
      model_price: 0.004001,
      billing_plugin_variants: [{ plugin_key: 'kie', mode: 'per_request', model_price: 0.004001 }],
    };
  if (video)
    return {
      display: videoSecondDisplay({ '720p': '0.004001', '1080p': '0.004001' }),
    };
  return {
    mode: 'ratio',
    quota_type: 0,
    model_ratio: 1,
    completion_ratio: 2,
    cache_ratio: 1,
    create_cache_ratio: 1,
  };
}

function endpoint(image: boolean, video: boolean) {
  if (image) return 'image-generation';
  if (video) return 'openai-video';
  return 'openai';
}

function officialPrice(model: string) {
  if (model !== 'demo/orion.text-v1' && model !== 'gpt-6-sol') return {};
  return {
    official_price: {
      currency: 'USD',
      unit: 'per_million_tokens',
      rates: { input: '2', output: model === 'demo/orion.text-v1' ? '4' : '10' },
    },
  };
}
