import { expect, it, vi, beforeEach } from 'vitest';
import { publishedHomeModelsFixture } from '../testing';
import { readHomeCatalog } from '../read-home-catalog.server';
import { modelPricingFixture } from '../../models/testing/pricing';
const pricing = vi.hoisted(() => vi.fn());
vi.mock('../../models/server', () => ({ getPublicModelPricing: pricing }));
beforeEach(() => {
  pricing.mockReset();
});
it('preserves independent CMS identities and joins one batch by Core ID without cross-model quotes', async () => {
  const [a, b] = publishedHomeModelsFixture();
  const quote = { ...modelPricingFixture({ rows: [] }), modelId: b.modelId };
  pricing.mockResolvedValue({ status: 'available', models: [quote] });
  const result = await readHomeCatalog('en', [b, a, { ...b, id: 'other' }]);
  expect(result.models.map((row) => [row.id, row.price?.modelId])).toEqual([
    [b.id, b.modelId],
    [a.id, undefined],
    ['other', b.modelId],
  ]);
  expect(pricing).toHaveBeenCalledExactlyOnceWith([b.modelId, a.modelId], { locale: 'en' });
});
it('keeps a display-only card and its CMS preview through a pricing outage', async () => {
  pricing.mockResolvedValue({ status: 'unavailable' });
  const [card] = publishedHomeModelsFixture();
  const image = { url: '/test.webp', width: 64, height: 32, alt: 'Model' };
  const result = await readHomeCatalog('en', [
    {
      ...card,
      preview: { image, alt: 'Output', source: 'sample', playback: null },
    },
  ]);
  expect(result.models[0]).toMatchObject({
    id: card.id,
    price: null,
    priceUnavailable: true,
    preview: { url: image.url, alt: 'Output' },
  });
});
it('does not substitute catalog entries for an empty selection', async () => {
  expect(await readHomeCatalog('en', [])).toEqual({ state: 'empty', models: [] });
  expect(pricing).not.toHaveBeenCalled();
});

it('one timed-out quote stays unconfirmed without marking other cards unavailable', async () => {
  const [a, b] = publishedHomeModelsFixture();
  pricing.mockResolvedValue({ status: 'available', models: [], unavailableModelIds: [a.modelId] });
  const result = await readHomeCatalog('en', [a, b]);
  expect(result.models.map((row) => row.priceUnavailable)).toEqual([true, false]);
});
