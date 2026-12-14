import { DEFAULT_LOCALE } from './locale-registry';
import type { LanguageDefinition, LanguagePublication } from './language-contract';

export function createUnavailableLanguages(locale?: string): LanguagePublication {
  let code = DEFAULT_LOCALE;
  if (locale && /^[a-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(locale)) {
    try {
      code = Intl.getCanonicalLocales(locale)[0] ?? DEFAULT_LOCALE;
    } catch {
      code = DEFAULT_LOCALE;
    }
  }
  const codes = [...new Set([DEFAULT_LOCALE, code])];
  const locales = codes.map((value): LanguageDefinition => {
    const language = new Intl.Locale(value);
    return {
      code: value,
      htmlLang: value,
      label: new Intl.DisplayNames([value], { type: 'language' }).of(value) ?? value,
      shortLabel: value.toUpperCase(),
      direction: language.getTextInfo().direction ?? 'ltr',
    };
  });
  return { defaultLocale: DEFAULT_LOCALE, locales };
}
