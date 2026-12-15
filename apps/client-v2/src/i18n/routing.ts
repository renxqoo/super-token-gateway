import { defineRouting } from 'next-intl/routing';
import type { LanguagePublication } from './language-contract';
import { DEFAULT_LOCALE } from './locale-registry';

export function createLanguageRouting(publication: LanguagePublication) {
  return defineRouting({
    locales: [
      ...new Set([DEFAULT_LOCALE, ...publication.locales.map((language) => language.code)]),
    ],
    defaultLocale: DEFAULT_LOCALE,
    localePrefix: 'as-needed',
    localeDetection: false,
    alternateLinks: false,
    localeCookie: { name: 'oneaster.locale', sameSite: 'lax', maxAge: 31536000 },
  });
}
