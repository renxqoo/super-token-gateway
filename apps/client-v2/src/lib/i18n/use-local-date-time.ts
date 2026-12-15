'use client';

import { useContext, useSyncExternalStore } from 'react';
import { useLocale } from 'next-intl';
import { LocaleContext } from './locale-context';

function subscribeReadiness() {
  return () => {};
}

export function useLocalDateTime() {
  const ready = useSyncExternalStore(
    subscribeReadiness,
    () => true,
    () => false,
  );
  const locale = useLocale();
  const { htmlLang } = useContext(LocaleContext);
  return (timestamp: string, options: Intl.DateTimeFormatOptions) =>
    ready
      ? new Intl.DateTimeFormat(htmlLang ?? locale, { hourCycle: 'h23', ...options }).format(
          new Date(timestamp),
        )
      : null;
}
