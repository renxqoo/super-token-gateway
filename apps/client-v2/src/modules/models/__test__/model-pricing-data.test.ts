import { modelPricingFixture } from '../testing/model-pricing';
import { expect, test } from 'vitest';
import { createModelPricingModels, type PublicModelPricing } from '../index';
const quote = modelPricingFixture({
  modelId: 'public/new',
  modelName: 'public/new',
  available: true,
  priceVersion: 1,
  rows: [],
});
const pricing: PublicModelPricing = {
  status: 'available',
  models: [quote, { ...quote, modelId: 'core-only', modelName: 'core-only' }],
};
test('Core-only models remain in pricing while CMS alias metadata is joined without guessing', () => {
  expect(
    createModelPricingModels(
      [
        {
          id: 'cms',
          modelId: 'old',
          name: 'Editorial name',
          developer: 'Vendor',
          slug: 'editorial',
        },
      ],
      pricing,
      { status: 'available', models: [{ ...quote, modelId: 'old' }] },
    ),
  ).toEqual([
    {
      id: 'public/new',
      modelId: 'public/new',
      name: 'Editorial name',
      developer: 'Vendor',
      slug: 'editorial',
    },
    { id: 'core-only', modelId: 'core-only', name: 'core-only', developer: '' },
  ]);
});
test('CMS outages and alias failures retain all Core names while Core outages remain explicit', () => {
  expect(createModelPricingModels(null, pricing, { status: 'unavailable' })).toHaveLength(2);
  expect(
    createModelPricingModels([], { status: 'unavailable' }, { status: 'available', models: [] }),
  ).toBeNull();
  expect(
    createModelPricingModels([], pricing, {
      status: 'available',
      models: [{ ...quote, modelId: 'unknown' }],
    })?.[0].name,
  ).toBe('public/new');
});

test('CMS alias joins real brand and specification facts while Core-only rows remain unenriched', () => {
  const result = createModelPricingModels(
    [
      {
        id: 'cms',
        modelId: 'old',
        name: 'Editorial',
        developer: 'Vendor',
        logo: { url: 'https://cms.example/model.svg', alt: 'Model', width: 24, height: 24 },
        developerLogo: {
          url: 'https://cms.example/vendor.svg',
          alt: 'Vendor',
          width: 20,
          height: 20,
        },
        capabilities: ['streaming'],
        tasks: ['reasoning'],
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        specifications: {
          maxImagesPerRequest: null,
          videoMaxResolution: null,
          videoMaxDurationSeconds: null,
          dimensions: null,
          maxInputTokens: null,
          sampleRateHz: null,
          audioMaxDurationSeconds: null,
          languages: [],
          contextWindowTokens: 128000,
          maxOutputTokens: null,
          parameterCountBillions: null,
          licenseName: null,
          licenseUrl: null,
        },
      },
    ],
    pricing,
    { status: 'available', models: [{ ...quote, modelId: 'old' }] },
  );
  expect(result?.[0]).toMatchObject({
    modelId: 'public/new',
    name: 'Editorial',
    contextWindowTokens: 128000,
    capabilities: ['streaming'],
    tasks: ['reasoning'],
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    logo: { url: 'https://cms.example/model.svg' },
    developerLogo: { url: 'https://cms.example/vendor.svg' },
  });
  expect(result?.[1]).toEqual({
    id: 'core-only',
    modelId: 'core-only',
    name: 'core-only',
    developer: '',
  });
});
