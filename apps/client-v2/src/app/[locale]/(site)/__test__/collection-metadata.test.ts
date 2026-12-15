import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { publishedSiteFixture } from '../../../../modules/site/testing';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';
import { generateMetadata as pricingMetadata } from '../pricing/page';
import { generateMetadata as modelsMetadata } from '../models/page';
import { generateMetadata as blogMetadata } from '../blog/page';

const content = vi.hoisted(() => ({ site: vi.fn() }));

vi.mock('next/root-params', () => ({ locale: () => Promise.resolve('en') }));
vi.mock('../../../../i18n/server', () => ({
  getPageInterface: (locale: string) =>
    Promise.resolve({ locale, messages: readPublishedTestMessages('en') }),
  getInterfaceLanguages: () =>
    Promise.resolve({
      defaultLocale: 'en',
      locales: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh' },
      ],
    }),
  getInterfaceMessages: () => Promise.resolve(readPublishedTestMessages('en')),
}));
vi.mock('../../../../modules/site/server', async (original) => ({
  ...(await original<object>()),
  getPublishedSite: content.site,
}));

beforeEach(() => vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test'));
afterEach(() => vi.unstubAllEnvs());

const stamp = '2026-10-23T00:00:00.000Z';

test.each([
  { path: '/pricing', metadata: pricingMetadata },
  { path: '/models', metadata: modelsMetadata },
  { path: '/blog', metadata: blogMetadata },
])('$path indexability and hreflang follow the site publication', async ({ path, metadata }) => {
  const site = publishedSiteFixture();
  site.translations = [
    { locale: 'en', canonicalPath: '/en', allowIndex: true, contentUpdatedAt: stamp },
  ];
  content.site.mockResolvedValue(site);
  const props = { searchParams: Promise.resolve({}) };
  const published = await metadata(props);
  expect(published.robots).toMatchObject({ index: true });
  expect(published.alternates?.languages).toEqual({
    en: `https://oneaster.test${path}`,
    'x-default': `https://oneaster.test${path}`,
  });

  content.site.mockResolvedValue({
    ...site,
    seo: { ...site.seo, allowIndex: false },
    translations: [],
  });
  expect((await metadata(props)).robots).toMatchObject({ index: false });
  content.site.mockResolvedValue(null);
  expect((await metadata(props)).robots).toMatchObject({ index: false });
});
