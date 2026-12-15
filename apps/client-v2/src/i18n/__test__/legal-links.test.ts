import { expect, test } from 'vitest';
import { parseLegalLinks } from '../service/parse-legal-links';
import type { LanguagePublication } from '../language-contract';
const languages: LanguagePublication = {
  defaultLocale: 'en',
  locales: [
    { code: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en', direction: 'ltr' },
    { code: 'zh', label: '简体中文', shortLabel: 'ZH', htmlLang: 'zh-CN', direction: 'ltr' },
  ],
};
const english = {
  slug: 'terms',
  title: 'Terms of Service',
  locale: 'en',
  canonicalPath: '/en/legal/terms',
};
test('a Chinese interface retains the English canonical target and rejects other source languages', () => {
  expect(parseLegalLinks([english], languages)).toEqual([english]);
  const chinese = { ...english, title: '条款', locale: 'zh', canonicalPath: '/zh/legal/terms' };
  expect(() => parseLegalLinks([chinese], languages)).toThrow();
  expect(parseLegalLinks([], languages)).toEqual([]);
});
test.each([
  undefined,
  null,
  [english, english],
  [{ ...english, canonicalPath: '/zh/legal/terms' }],
  [{ ...english, canonicalPath: '//evil.test/terms' }],
  [{ ...english, slug: '../terms' }],
  [{ ...english, title: ' ' }],
  [{ ...english, locale: 'fr', canonicalPath: '/fr/legal/terms' }],
  [{ ...english, unknown: true }],
  [english, { ...english, slug: 'privacy', canonicalPath: '/en/legal/privacy' }],
])('invalid or unsorted legal links %j cannot enter the footer', (value) => {
  expect(() => parseLegalLinks(value, languages)).toThrow();
});
