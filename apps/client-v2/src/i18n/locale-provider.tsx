'use client';

import { DirectionProvider } from '@base-ui/react/direction-provider';
import { useMemo, type ReactNode } from 'react';
import { LocaleContext } from '../lib/i18n/locale-context';
import type { Locale } from './locale-registry';
import type { LanguageDefinition } from './language-contract';

export function LocaleProvider({
  children,
  initialLocale,
  languages,
  onLocaleChange,
  pending = false,
  error = false,
}: {
  children: ReactNode;
  initialLocale: Locale;
  languages: readonly LanguageDefinition[];
  onLocaleChange: (locale: string) => void;
  pending?: boolean;
  error?: boolean;
}) {
  const language = languages.find((entry) => entry.code === initialLocale);
  if (!language) throw new Error('Active language is unavailable');
  const locales = useMemo(
    () =>
      languages.map(({ code, label, shortLabel, htmlLang }) => ({
        value: code,
        label,
        shortLabel,
        htmlLang,
      })),
    [languages],
  );
  const contextValue = useMemo(
    () => ({
      htmlLang: language.htmlLang,
      setLocale: onLocaleChange,
      locales,
      pending,
      error,
    }),
    [language.htmlLang, onLocaleChange, locales, pending, error],
  );
  return (
    <LocaleContext value={contextValue}>
      <DirectionProvider direction={language.direction}>{children}</DirectionProvider>
    </LocaleContext>
  );
}
