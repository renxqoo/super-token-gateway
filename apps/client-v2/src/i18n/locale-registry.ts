import snapshot from './language-snapshot.json';
import { parseLanguagePublication, type LanguageDefinition } from './language-contract';

export const interfaceLanguagePublication = parseLanguagePublication(snapshot);
export const localeRegistry: Readonly<Record<string, LanguageDefinition>> = Object.fromEntries(
  interfaceLanguagePublication.locales.map((language) => [language.code, language]),
);
export type Locale = string;
export const DEFAULT_LOCALE = interfaceLanguagePublication.defaultLocale;

export function isLocale(locale: unknown): locale is Locale {
  return typeof locale === 'string' && Object.hasOwn(localeRegistry, locale);
}
