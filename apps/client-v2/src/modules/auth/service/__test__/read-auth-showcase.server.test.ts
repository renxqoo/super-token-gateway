import { beforeEach, expect, test, vi } from 'vitest';
import type { CoreModelPricing, PublishedModelCard } from '../../../models';
import { modelPricingFixture } from '../../../models/testing/pricing';
import { readAuthShowcaseRates, selectAuthShowcaseRates } from '../read-auth-showcase.server';

const upstream = vi.hoisted(() => ({
  getPublishedModels: vi.fn(),
  getPublicPricingCatalog: vi.fn(),
}));

vi.mock('../../../models/server', () => ({
  getPublishedModels: upstream.getPublishedModels,
  getPublicPricingCatalog: upstream.getPublicPricingCatalog,
}));

beforeEach(() => {
  upstream.getPublishedModels.mockReset();
  upstream.getPublicPricingCatalog.mockReset();
});

function modelCard(
  overrides: Pick<
    PublishedModelCard,
    'id' | 'modelId' | 'name' | 'developer' | 'category' | 'modelKind'
  >,
): PublishedModelCard {
  return {
    slug: overrides.id,
    developerId: null,
    preview: null,

    tags: [],
    summary: '',
    tasks: [],
    inputModalities: ['text'],
    outputModalities: ['text'],
    capabilities: [],
    specifications: {
      maxImagesPerRequest: null,
      videoMaxResolution: null,
      videoMaxDurationSeconds: null,
      dimensions: null,
      maxInputTokens: null,
      sampleRateHz: null,
      audioMaxDurationSeconds: null,
      languages: [],
      contextWindowTokens: null,
      maxOutputTokens: null,
      parameterCountBillions: null,
      licenseName: null,
      licenseUrl: null,
    },
    cover: null,
    logo: null,
    developerLogo: null,

    contentUpdatedAt: '2026-12-01T00:00:00Z',
    revision: '1',
    ...overrides,
  };
}

function rowFixture(
  overrides: Partial<{
    category: 'input' | 'output' | 'image' | 'video';
    code: string;
    unit: 'million_tokens' | 'image' | 'second';
    priceMicro: string;
    discounted: boolean;
    standardPriceMicro: string;
    officialPriceMicro: string;
    discount: number | null;
    resolution: string | null;
  }> & {
    category: 'input' | 'output' | 'image' | 'video';
    unit: 'million_tokens' | 'image' | 'second';
    priceMicro: string;
  },
) {
  return {
    code: overrides.category,
    discounted: false,
    discount: null,
    resolution: null,
    durationPrices: [],
    durations: [],
    generateAudio: null,
    ...overrides,
  };
}

function detailsPricing(
  modelId: string,
  discount: number,
  minimum: {
    priceCredits: string;
    unit: 'second' | 'count' | 'token' | 'credit' | 'task';
    unitQuantity: '1' | '1000000';
  },
): CoreModelPricing {
  return {
    ...modelPricingFixture({
      modelId,
      modelName: modelId,
      available: true,
      priceVersion: 1,
      rows: [],
    }),
    directoryPrice: { kind: 'details', discount, minimum },
  };
}

test('selectAuthShowcaseRates chooses top diverse-modality discounted models and formats USD units', () => {
  const models: PublishedModelCard[] = [
    modelCard({
      id: 'img-1',
      modelId: 'openai/gpt-image-2',
      name: 'GPT Image 2',
      developer: 'OpenAI',
      category: { key: 'image', name: 'image', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'image' as const,
    }),
    modelCard({
      id: 'vid-1',
      modelId: 'xai/grok-video-1.5',
      name: 'Grok Imagine Video 1.5',
      developer: 'xAI',
      category: { key: 'video', name: 'video', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'video' as const,
    }),
    modelCard({
      id: 'txt-1',
      modelId: 'anthropic/claude-sonnet-4.6',
      name: 'Claude Sonnet 4.6',
      developer: 'Anthropic',
      category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'text' as const,
    }),
    modelCard({
      id: 'txt-no-discount',
      modelId: 'other/plain',
      name: 'Plain Model',
      developer: 'Other',
      category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'text' as const,
    }),
  ];
  const prices = new Map<string, CoreModelPricing>([
    [
      'openai/gpt-image-2',
      modelPricingFixture({
        modelId: 'openai/gpt-image-2',
        modelName: 'openai/gpt-image-2',
        available: true,
        priceVersion: 1,
        rows: [
          rowFixture({
            category: 'image',
            unit: 'image',
            priceMicro: '50000',
            discounted: true,
            standardPriceMicro: '427400',
            discount: 0.883,
            resolution: '2K',
          }),
        ],
      }),
    ],
    [
      'xai/grok-video-1.5',
      detailsPricing('xai/grok-video-1.5', 85, {
        priceCredits: '1.2',
        unit: 'second',
        unitQuantity: '1',
      }),
    ],
    [
      'anthropic/claude-sonnet-4.6',
      modelPricingFixture({
        modelId: 'anthropic/claude-sonnet-4.6',
        modelName: 'anthropic/claude-sonnet-4.6',
        available: true,
        priceVersion: 1,
        officialTokenPrice: { input: '3000000', output: '15000000' },
        rows: [rowFixture({ category: 'input', unit: 'million_tokens', priceMicro: '1500000' })],
      }),
    ],
    [
      'other/plain',
      modelPricingFixture({
        modelId: 'other/plain',
        modelName: 'other/plain',
        available: true,
        priceVersion: 1,
        rows: [rowFixture({ category: 'input', unit: 'million_tokens', priceMicro: '1000000' })],
      }),
    ],
  ]);

  expect(selectAuthShowcaseRates(models, prices)).toEqual([
    { id: 'img-1', label: 'GPT Image 2 · 2K', price: '$0.05 / img', discount: '-88.3%' },
    { id: 'vid-1', label: 'Grok Imagine Video 1.5', price: '$0.012 / sec', discount: '-85.0%' },
    { id: 'txt-1', label: 'Claude Sonnet 4.6', price: '$1.50 / 1M in', discount: '-50.0%' },
  ]);
});

test('selectAuthShowcaseRates fills remaining slots from distinct then same developers and supports micro rates', () => {
  const models: PublishedModelCard[] = [
    modelCard({
      id: 'a1',
      modelId: 'dev-a/one',
      name: 'Audio One',
      developer: 'DevA',
      category: { key: 'audio', name: 'audio', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'audio' as const,
    }),
    modelCard({
      id: 'a2',
      modelId: 'dev-a/two',
      name: 'Audio Two',
      developer: 'DevA',
      category: { key: 'audio', name: 'audio', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'audio' as const,
    }),
    modelCard({
      id: 'b1',
      modelId: 'dev-b/one',
      name: 'Tiny Rate',
      developer: 'DevB',
      category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'text' as const,
    }),
    modelCard({
      id: 'c1',
      modelId: 'dev-c/unavail',
      name: 'Unavailable',
      developer: 'DevC',
      category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'text' as const,
    }),
  ];
  const prices = new Map<string, CoreModelPricing>([
    [
      'dev-a/one',
      detailsPricing('dev-a/one', 0.5, { priceCredits: '0.6', unit: 'task', unitQuantity: '1' }),
    ],
    [
      'dev-a/two',
      detailsPricing('dev-a/two', 0.5, { priceCredits: '0.05', unit: 'count', unitQuantity: '1' }),
    ],
    [
      'dev-b/one',
      detailsPricing('dev-b/one', 0.4, {
        priceCredits: '150',
        unit: 'token',
        unitQuantity: '1000000',
      }),
    ],
    [
      'dev-c/unavail',
      modelPricingFixture({
        modelId: 'dev-c/unavail',
        modelName: 'dev-c/unavail',
        available: false,
        priceVersion: 1,
        rows: [],
      }),
    ],
  ]);

  expect(selectAuthShowcaseRates(models, prices)).toEqual([
    { id: 'a1', label: 'Audio One', price: '$0.006 / task', discount: '-50.0%' },
    { id: 'a2', label: 'Audio Two', price: '$0.0005 / count', discount: '-50.0%' },
    { id: 'b1', label: 'Tiny Rate', price: '$1.50 / 1M', discount: '-40.0%' },
  ]);
});

test('selectAuthShowcaseRates reads reference prices from matching rows and supports output tokens', () => {
  const models: PublishedModelCard[] = [
    modelCard({
      id: 'm-official',
      modelId: 'dev/official',
      name: 'Official Row',
      developer: 'Dev1',
      category: { key: 'video', name: 'video', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'video' as const,
    }),
    modelCard({
      id: 'm-output',
      modelId: 'dev/output',
      name: 'Output Only',
      developer: 'Dev2',
      category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
      modelKind: 'text' as const,
    }),
  ];
  const prices = new Map<string, CoreModelPricing>([
    [
      'dev/official',
      modelPricingFixture({
        modelId: 'dev/official',
        modelName: 'dev/official',
        available: true,
        priceVersion: 1,
        rows: [
          rowFixture({
            category: 'video',
            unit: 'second',
            priceMicro: '40000',
            officialPriceMicro: '80000',
            resolution: '720p',
          }),
        ],
      }),
    ],
    [
      'dev/output',
      modelPricingFixture({
        modelId: 'dev/output',
        modelName: 'dev/output',
        available: true,
        priceVersion: 1,
        officialTokenPrice: { input: '2000000', output: '10000000' },
        rows: [rowFixture({ category: 'output', unit: 'million_tokens', priceMicro: '6000000' })],
      }),
    ],
  ]);

  expect(selectAuthShowcaseRates(models, prices)).toEqual([
    { id: 'm-official', label: 'Official Row', price: '$0.04 / sec', discount: '-50.0%' },
    { id: 'm-output', label: 'Output Only', price: '$6.00 / 1M', discount: '-40.0%' },
  ]);
});

test('readAuthShowcaseRates returns an empty list when CMS or pricing catalog is unavailable', async () => {
  upstream.getPublishedModels.mockResolvedValue({ docs: [] });
  upstream.getPublicPricingCatalog.mockResolvedValue({ status: 'unavailable' });
  expect(await readAuthShowcaseRates('en')).toEqual([]);

  upstream.getPublishedModels.mockResolvedValue({
    docs: [
      modelCard({
        id: 'm1',
        modelId: 'xai/grok-video-1.5',
        name: 'Grok Imagine Video 1.5',
        developer: 'xAI',
        category: { key: 'video', name: 'video', id: '00000000-0000-4000-8000-000000000517' },
        modelKind: 'video' as const,
      }),
    ],
  });
  upstream.getPublicPricingCatalog.mockResolvedValue({
    status: 'available',
    models: [
      modelPricingFixture({
        modelId: 'xai/grok-video-1.5',
        modelName: 'xai/grok-video-1.5',
        available: true,
        priceVersion: 1,
        rows: [
          rowFixture({
            category: 'video',
            unit: 'second',
            priceMicro: '12000',
            discounted: true,
            standardPriceMicro: '80000',
            discount: 0.85,
          }),
        ],
      }),
    ],
  });
  expect(await readAuthShowcaseRates('zh')).toEqual([
    { id: 'm1', label: 'Grok Imagine Video 1.5', price: '$0.012 / sec', discount: '-85.0%' },
  ]);
});
