import { isRecord } from '../lib/validation';

export interface LanguageDefinition {
  code: string;
  label: string;
  shortLabel: string;
  htmlLang: string;
  direction: 'ltr' | 'rtl';
}

export interface LanguagePublication {
  defaultLocale: string;
  locales: LanguageDefinition[];
}

export function parseLanguagePublication(value: unknown): LanguagePublication {
  if (!isRecord(value)) throw new Error('Invalid language publication');
  const source = value;
  if (!Array.isArray(source.locales) || source.locales.length === 0)
    throw new Error('Language publication is empty');
  const seen = new Set<string>();
  const locales = source.locales.map((entry: unknown): LanguageDefinition => {
    if (!isRecord(entry)) throw new Error('Invalid language definition');
    const language = entry;
    const { code, label, shortLabel, htmlLang, direction } = language;
    if (
      typeof code !== 'string' ||
      code.length > 64 ||
      !/^[a-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(code) ||
      typeof htmlLang !== 'string' ||
      typeof label !== 'string' ||
      !label.trim() ||
      typeof shortLabel !== 'string' ||
      !shortLabel.trim() ||
      (direction !== 'ltr' && direction !== 'rtl')
    )
      throw new Error('Invalid language definition');
    const [canonical] = Intl.getCanonicalLocales(code);
    if (canonical !== code || seen.has(code)) throw new Error('Duplicate or noncanonical language');
    if (Intl.getCanonicalLocales(htmlLang).length !== 1) throw new Error('Invalid HTML language');
    seen.add(code);
    return { code, label, shortLabel, htmlLang, direction };
  });
  if (typeof source.defaultLocale !== 'string' || !seen.has(source.defaultLocale))
    throw new Error('Default language is unavailable');
  return { defaultLocale: source.defaultLocale, locales };
}
