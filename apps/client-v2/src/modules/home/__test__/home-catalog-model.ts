import { modelPricingFixture } from '../../models/testing/pricing';
import type { HomeCatalogModel } from '../home-catalog-contract';

export function model(): HomeCatalogModel {
  return {
    id: 'test',
    developerId: null,
    slug: 'published-model',
    name: 'Published model',
    developer: 'Publisher',
    developerLogo: null,
    summary: 'Published summary',
    medium: 'text',
    href: '/en/models/published-model',
    tasks: ['coding'],
    preview: {
      url: '/published.png',
      alt: 'Published artwork',
      sourceUrl: 'https://publisher.example/art',
      sourceLabel: 'Publisher artwork',
    },
    priceUnavailable: false,
    modelId: 'published-model',
    modelKind: 'text',
    price: modelPricingFixture({
      modelId: 'published-model',
      modelName: 'published-model',
      available: true,
      trialKinds: ['text'],
      priceVersion: 1,
      rows: [
        { priceMicro: '20000', code: 'input', unit: 'million_tokens' },
        { priceMicro: '100000', code: 'output', unit: 'million_tokens' },
      ],
    }),
  };
}

export function discountedImage(): HomeCatalogModel {
  return {
    ...model(),
    id: 'image',
    modelId: 'image',
    slug: 'image',
    name: 'Image model',
    href: '/en/models/image',
    medium: 'image',
    modelKind: 'image',
    price: modelPricingFixture({
      modelId: 'image',
      modelName: 'image',
      available: true,
      rows: [
        {
          code: 'image',
          unit: 'image',
          resolution: '1K',
          priceMicro: '15000',
          standardPriceMicro: '20000',
        },
      ],
    }),
  };
}
