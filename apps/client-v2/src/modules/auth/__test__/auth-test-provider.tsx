import { NextIntlClientProvider } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { Toaster } from '../../../components/ui/toast';
import { LocaleContext } from '../../../lib/i18n/locale-context';
import siteEn from '../../../i18n/messages/en.json';
import siteZh from '../../../i18n/messages/zh.json';
import en from '../messages/en.json';
import zh from '../messages/zh.json';
import { testMessages } from '../../../i18n/testing/messages';

const messages = {
  en: { auth: en, authPage: testMessages.en.authPage, site: siteEn },
  zh: { auth: zh, authPage: testMessages.zh.authPage, site: siteZh },
};

export function AuthTestProvider({
  children,
  locale: initialLocale = 'en',
}: {
  children: ReactNode;
  locale?: 'en' | 'zh';
}) {
  const [locale, setLocale] = useState(initialLocale);
  return (
    <LocaleContext
      value={{
        htmlLang: locale,
        pending: false,
        error: false,
        locales: [
          { value: 'en', label: 'English', shortLabel: 'EN', htmlLang: 'en' },
          { value: 'zh', label: '简体中文', shortLabel: '简中', htmlLang: 'zh' },
        ],
        setLocale: (value) => {
          if (value === 'en' || value === 'zh') setLocale(value);
        },
      }}
    >
      <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
        <Toaster>{children}</Toaster>
      </NextIntlClientProvider>
    </LocaleContext>
  );
}
