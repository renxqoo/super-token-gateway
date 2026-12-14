import { expect, test } from 'vitest';
import { parseLanguagePublication } from '../language-contract';

const italian = {
  code: 'it',
  label: 'Italiano',
  shortLabel: 'IT',
  htmlLang: 'it',
  direction: 'ltr',
};

test('a language absent from the existing snapshot can be validated without changing a TypeScript union', () => {
  expect(
    parseLanguagePublication({ defaultLocale: 'it', locales: [italian] }).locales[0].code,
  ).toBe('it');
});

test.each([
  null,
  { defaultLocale: 'it', locales: [] },
  { defaultLocale: 'en', locales: [italian] },
  { defaultLocale: 'it', locales: [italian, italian] },
  { defaultLocale: 'it', locales: [{ ...italian, direction: 'sideways' }] },
  { defaultLocale: 'it', locales: [{ ...italian, htmlLang: 'it/../../' }] },
  { defaultLocale: 'it', locales: [{ ...italian, code: '__proto__' }] },
  { defaultLocale: 'it', locales: [{ ...italian, label: '' }] },
])('invalid language publication is rejected before rendering: %j', (value) => {
  expect(() => parseLanguagePublication(value)).toThrow();
});

test.each(['en-US-u-ca-gregory', 'en-x-acme'])(
  'CMS-supported canonical BCP47 extension %s remains a valid URL locale',
  (code) => {
    expect(
      parseLanguagePublication({
        defaultLocale: code,
        locales: [{ ...italian, code, htmlLang: code }],
      }).locales[0].code,
    ).toBe(code);
  },
);
