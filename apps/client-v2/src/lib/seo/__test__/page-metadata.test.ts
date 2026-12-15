import { expect, test } from 'vitest';
import { createPageMetadata, indexableRobots, openGraphLocale } from '../page-metadata';

test('openGraphLocale maps standard and region language tags cleanly', () => {
  expect(openGraphLocale('en')).toBe('en_US');
  expect(openGraphLocale('zh-CN')).toBe('zh_CN');
  expect(openGraphLocale('zh-TW')).toBe('zh_TW');
  expect(openGraphLocale('ja')).toBe('ja_JP');
  expect(openGraphLocale('es-MX')).toBe('es_MX');
});

test('createPageMetadata sets og:locale, alternateLocale, summary_large_image, and dynamic /api/og fallback', () => {
  const metadata = createPageMetadata({
    title: 'Models',
    description: 'Compare AI models',
    locale: 'en',
    path: '/models',
    translations: [
      { locale: 'en', path: '/models' },
      { locale: 'zh', path: '/models' },
      { locale: 'ja', path: '/models' },
    ],
    languages: [
      { code: 'en', htmlLang: 'en' },
      { code: 'zh', htmlLang: 'zh-CN' },
      { code: 'ja', htmlLang: 'ja' },
    ],
    origin: 'https://oneaster.test',
    ogKicker: 'CATALOG',
  });
  expect(metadata.openGraph).toMatchObject({
    locale: 'en_US',
    alternateLocale: ['zh_CN', 'ja_JP'],
    siteName: 'OneAster',
    title: 'Models — OneAster',
  });
  expect(metadata.twitter).toMatchObject({
    card: 'summary_large_image',
    title: 'Models — OneAster',
  });
  const ogImages = Array.isArray(metadata.openGraph?.images) ? metadata.openGraph.images : [];
  expect(JSON.stringify(ogImages)).toContain('https://oneaster.test/api/og?');
  expect(JSON.stringify(ogImages)).toContain('kicker=CATALOG');
});

test('indexableRobots adds large preview directives when indexable and noindex when disabled', () => {
  expect(indexableRobots(true)).toMatchObject({
    index: true,
    follow: true,
    googleBot: { 'max-image-preview': 'large', 'max-snippet': -1, 'max-video-preview': -1 },
  });
  expect(indexableRobots(false)).toEqual({ index: false, follow: true });
});
