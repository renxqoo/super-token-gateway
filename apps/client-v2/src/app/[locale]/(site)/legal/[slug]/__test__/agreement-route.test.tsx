import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { locale as rootLocale } from 'next/root-params';
import { ContentReadError } from '../../../../../../lib/content/server';
import { readAgreement, parseAgreement } from '../../../../../../modules/agreements/server';
import { publishedAgreements } from '../../../../../../modules/agreements/testing';
import Page, { generateMetadata } from '../page';
vi.mock('next/root-params', () => ({ locale: vi.fn(() => Promise.resolve('en')) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: () =>
    Promise.resolve((key: string, values?: { date: string }) =>
      key === 'updated' ? `Last updated: ${values?.date}` : 'Contents',
    ),
}));
vi.mock('../../../../../../i18n/server', () => ({
  getPageInterface: (locale: string) => Promise.resolve({ locale }),
  getInterfaceLanguages: () => Promise.resolve({ locales: [{ code: 'en' }, { code: 'zh' }] }),
  getLanguagePublication: () =>
    Promise.resolve({
      locales: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh-CN' },
      ],
    }),
}));
vi.mock('../../../../../../modules/agreements/server', async (original) => ({
  ...(await original<object>()),
  readAgreement: vi.fn(),
}));
const props = () => ({ params: Promise.resolve({ slug: 'terms' }) });
beforeEach(() => {
  vi.mocked(rootLocale).mockResolvedValue('en');
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  const agreement = publishedAgreements().find((item) => item.slug === 'terms');
  if (!agreement) throw new Error('Missing agreement');
  vi.mocked(readAgreement)
    .mockReset()
    .mockResolvedValue(parseAgreement({ agreement }, 'en', 'terms'));
});
afterEach(() => vi.unstubAllEnvs());
test('legal metadata publishes its canonical and only actual English translation', async () => {
  const page = await Page(props());
  expect(page.props.updatedLabel).toBe('Last updated: November 9, 2026');
  expect(page.props.contentsLabel).toBe('Contents');
  const metadata = await generateMetadata(props());
  expect(metadata.title).toEqual({ absolute: 'Terms of Service' });
  expect(metadata.alternates).toEqual({
    canonical: 'https://oneaster.test/legal/terms',
    languages: {
      en: 'https://oneaster.test/legal/terms',
      'x-default': 'https://oneaster.test/legal/terms',
    },
  });
  expect(metadata.robots).toEqual({
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  });
});
test('only a true missing agreement becomes notFound for page and metadata', async () => {
  vi.mocked(readAgreement).mockRejectedValue(new ContentReadError('not-found'));
  await expect(Page(props())).rejects.toThrow('NEXT_NOT_FOUND');
  await expect(generateMetadata(props())).rejects.toThrow('NEXT_NOT_FOUND');
});
test.each(['unavailable', 'invalid-response', 'rejected', 'configuration'] as const)(
  '%s renders the existing unavailable feedback and noindex metadata',
  async (reason) => {
    vi.mocked(readAgreement).mockRejectedValue(new ContentReadError(reason));
    expect((await Page(props())).props.page).toBe(true);
    expect((await generateMetadata(props())).robots).toEqual({ index: false, follow: false });
  },
);
test('unindexable publication and missing origin remain noindex', async () => {
  const agreement = await readAgreement('terms');
  agreement.seo.allowIndex = false;
  expect((await generateMetadata(props())).robots).toEqual({ index: false, follow: true });
  vi.mocked(rootLocale).mockResolvedValue('en');
  vi.stubEnv('ONEASTER_SITE_ORIGIN', '');
  expect((await generateMetadata(props())).alternates).toBeUndefined();
});
test('empty published SEO descriptions are omitted without forcing noindex', async () => {
  const agreement = await readAgreement('terms');
  agreement.seo.description = '';
  const metadata = await generateMetadata(props());
  expect(metadata.description).toBeUndefined();
  expect(metadata.openGraph).not.toHaveProperty('description', '');
  expect(metadata.twitter).not.toHaveProperty('description', '');
  expect(metadata.robots).toEqual({
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  });
});
test('unexpected programming failures propagate rather than returning empty success', async () => {
  vi.mocked(readAgreement).mockRejectedValue(new Error('Unexpected defect'));
  await expect(Page(props())).rejects.toThrow('Unexpected defect');
});

test('regression: a Chinese agreement keeps its interface locale while reading the English publication', async () => {
  vi.mocked(rootLocale).mockResolvedValue('zh');
  const page = await Page(props());
  expect(page.props.locale).toBe('zh');
  expect(page.props.agreement.title).toBe('Terms of Service');
  expect(page.props.contentsLabel).toBe('Contents');
  expect(page.props.updatedLabel).toBe('Last updated: November 9, 2026');
  expect((await generateMetadata(props())).alternates).toEqual({
    canonical: 'https://oneaster.test/legal/terms',
    languages: {
      en: 'https://oneaster.test/legal/terms',
      'x-default': 'https://oneaster.test/legal/terms',
    },
  });
  expect(readAgreement).toHaveBeenCalledWith('terms');
});
test.each([
  ['2026-01-01', 'January 1, 2026'],
  ['2024-02-29', 'February 29, 2024'],
])(
  'regression: agreement date %s displays an English month without shifting the business day',
  async (date, label) => {
    const agreement = await readAgreement('terms');
    agreement.lastUpdated = date;
    expect((await Page(props())).props.updatedLabel).toBe(`Last updated: ${label}`);
  },
);
test('unsafe slugs never enter an upstream request', async () => {
  vi.mocked(rootLocale).mockResolvedValue('zh');
  const unsafe = { params: Promise.resolve({ slug: '../private' }) };
  await expect(Page(unsafe)).rejects.toThrow('NEXT_NOT_FOUND');
  await expect(generateMetadata(unsafe)).rejects.toThrow('NEXT_NOT_FOUND');
  expect(readAgreement).not.toHaveBeenCalled();
});
