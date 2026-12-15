import { NextIntlClientProvider, useLocale, useMessages } from 'next-intl';
import type { ReactNode } from 'react';
import { Toaster } from '../../components/ui/toast';
import { isLocale } from '../locale-registry';
import { TestLocaleProvider, testMessages } from './locale-provider';

export { testMessages } from './locale-provider';

export function ConsoleTestToaster({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const messages = useMessages();
  const fallbackLocale = locale === 'cn' ? 'zh' : 'en';
  const { site, consolePage } = testMessages[isLocale(locale) ? locale : fallbackLocale];
  return (
    <NextIntlClientProvider
      locale={locale}
      messages={{ consolePage, ...messages, site: messages.site ?? site }}
    >
      <Toaster>{children}</Toaster>
    </NextIntlClientProvider>
  );
}

export function ConsoleTestProvider(props: React.ComponentProps<typeof TestLocaleProvider>) {
  return (
    <TestLocaleProvider {...props}>
      <Toaster>{props.children}</Toaster>
    </TestLocaleProvider>
  );
}
