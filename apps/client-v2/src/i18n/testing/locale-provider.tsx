import { useState, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { interfaceLanguagePublication, isLocale, type Locale } from '../locale-registry';
import { LocaleProvider } from '../locale-provider';

import { testMessages } from './messages';
export { testMessages } from './messages';

export function TestLocaleProvider({
  initialLocale = 'en',
  children,
}: {
  initialLocale?: Locale;
  children: ReactNode;
}) {
  const [locale, setLocale] = useState(initialLocale);
  const messages = testMessages[locale];
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <LocaleProvider
        initialLocale={locale}
        languages={interfaceLanguagePublication.locales}
        onLocaleChange={(next) => {
          if (isLocale(next)) setLocale(next);
        }}
      >
        {children}
      </LocaleProvider>
    </NextIntlClientProvider>
  );
}
