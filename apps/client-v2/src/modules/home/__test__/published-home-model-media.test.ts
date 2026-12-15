import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readPublicEnvelope } from '../../../lib/content/server';
import { getPublishedHome } from '../server';
import {
  publishedEnvelopeFixture,
  publishedMediaFixture,
  publishedModelFixture,
  publishedRecordFixture,
  publishedPageFixture,
} from '../../models/testing';
import sample from '../testing/home.generated';
vi.mock('../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
beforeEach(() => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.media.example');
  vi.mocked(readPublicEnvelope).mockReset();
});
afterEach(() => vi.unstubAllEnvs());
function publication(model: Record<string, unknown>) {
  const {
    revision: _,
    locale,
    contentUpdatedAt,
    seo,
    translations,
    providers: _providers,
    ...fields
  } = sample;
  const cards = sample.discovery.groups.flatMap((group) =>
    group.models.map((id) => ({ ...model, id, slug: `test-${id}`, modelKind: group.kind })),
  );
  return publishedEnvelopeFixture(
    {
      home: publishedRecordFixture(fields, { seo, translations, updatedAt: contentUpdatedAt }),
      providers: [],
      modelTotal: cards.length,
      cards: publishedPageFixture(cards).models,
    },
    locale,
  );
}
test('featured model and developer bindings keep independent media identities and delivery origin', async () => {
  const model = publishedModelFixture();
  const image = publishedMediaFixture();
  const developer = publishedMediaFixture('00000000-0000-4000-8000-000000000303');
  model.logo = image;
  model.developer = {
    id: '00000000-0000-4000-8000-000000000201',
    title: 'Developer',
    website: null,
    logo: developer,
  };
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication(model));
  const home = await getPublishedHome('en');
  expect(home?.cards[0]).toMatchObject({
    logo: { url: `https://cms.media.example${image.url}` },
    developerLogo: { url: `https://cms.media.example${developer.url}` },
  });
});
test('a null developer logo remains null even when model artwork exists', async () => {
  const model = publishedModelFixture();
  model.logo = publishedMediaFixture();
  vi.mocked(readPublicEnvelope).mockResolvedValue(publication(model));
  expect((await getPublishedHome('en'))?.cards[0]?.developerLogo).toBeNull();
});
test.each([undefined, { url: '//evil.example/brand.png' }])(
  'a missing or unsafe developer binding rejects the home aggregate',
  async (logo) => {
    const model = publishedModelFixture();
    model.logo = publishedMediaFixture();
    model.developer = {
      id: '00000000-0000-4000-8000-000000000201',
      title: 'Developer',
      website: null,
      logo,
    };
    vi.mocked(readPublicEnvelope).mockResolvedValue(publication(model));
    await expect(getPublishedHome('en')).rejects.toThrow();
  },
);
