'use client';

import { useState, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { NavigationStateProvider } from '../lib/navigation-state';
import type { Locale } from './locale-registry';
import type { LanguagePublication } from './language-contract';
import { LocaleProvider } from './locale-provider';
import type { InterfaceMessages } from './get-locale-messages';
import { useLanguageNavigation } from './use-language-navigation';
import type { LanguageTargetResolver } from '../lib/i18n/locale-context';
import { createTranslationWarningReporter, translationKey } from './message-fallback';

export function AppLocaleProvider({
  initialLocale,
  initialMessages,
  publication,
  resolveTarget,
  children,
}: {
  initialLocale: Locale;
  initialMessages: InterfaceMessages;
  publication: LanguagePublication;
  resolveTarget?: LanguageTargetResolver;
  children: ReactNode;
}) {
  const [onError] = useState(createTranslationWarningReporter);
  return (
    <NextIntlClientProvider
      locale={initialLocale}
      messages={initialMessages}
      timeZone="UTC"
      onError={onError}
      getMessageFallback={translationKey}
    >
      <NavigationStateProvider navigationKey={initialLocale}>
        <LanguageNavigation
          locale={initialLocale}
          publication={publication}
          resolveTarget={resolveTarget}
        >
          {children}
        </LanguageNavigation>
      </NavigationStateProvider>
    </NextIntlClientProvider>
  );
}

function LanguageNavigation({
  locale,
  publication,
  resolveTarget,
  children,
}: {
  locale: Locale;
  publication: LanguagePublication;
  resolveTarget?: LanguageTargetResolver;
  children: ReactNode;
}) {
  const navigation = useLanguageNavigation({ locale, publication, resolveTarget });
  return (
    <LocaleProvider initialLocale={locale} languages={publication.locales} {...navigation}>
      {children}
    </LocaleProvider>
  );
}
