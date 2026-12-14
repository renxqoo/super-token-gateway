import type { ReactNode } from 'react';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
export function HomeTestProvider({
  children,
  locale = 'en',
}: {
  children: ReactNode;
  locale?: 'en' | 'zh';
}) {
  return (
    <TestLocaleProvider key={locale} initialLocale={locale}>
      {children}
    </TestLocaleProvider>
  );
}
