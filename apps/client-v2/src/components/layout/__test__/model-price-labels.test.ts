import { expect, test } from 'vitest';
import { parsePaletteModels } from '../command-palette-data';
import { parseMegaMenuCatalog } from '../models-mega-menu-data';

test.each([
  {
    pricing: { summaries: [{ minimum: '12500', unit: 'million_tokens' }] },
    expected: '1.25 Credits / 1M',
  },
  {
    pricing: {
      directoryPrice: {
        kind: 'details',
        minimum: { priceCredits: '0.0125', unit: 'second', unitQuantity: '1' },
      },
    },
    expected: '0.0125 Credits / sec',
  },
])('model menu and search spell out the unit in $expected', ({ pricing, expected }) => {
  const catalog = {
    docs: [{ modelId: 'orion', slug: 'orion', name: 'Orion' }],
    pricing: { status: 'available', models: [{ modelId: 'orion', ...pricing }] },
  };
  expect(parseMegaMenuCatalog(catalog, 'en').models[0].priceText).toBe(expected);
  expect(parsePaletteModels(catalog).models[0].priceText).toBe(expected);
});
