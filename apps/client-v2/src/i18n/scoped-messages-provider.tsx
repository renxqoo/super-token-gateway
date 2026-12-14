'use client';

import { useMemo, type ReactNode } from 'react';
import { NextIntlClientProvider, useLocale, useMessages } from 'next-intl';
import type { InterfaceMessages } from './message-contract';

export function ScopedMessagesProvider({
  messages,
  children,
}: {
  messages: InterfaceMessages;
  children: ReactNode;
}) {
  const inherited = useMessages();
  const locale = useLocale();
  const merged = useMemo(() => ({ ...inherited, ...messages }), [inherited, messages]);
  return (
    <NextIntlClientProvider locale={locale} messages={merged}>
      {children}
    </NextIntlClientProvider>
  );
}
