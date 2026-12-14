'use client';

import { useContext } from 'react';
import { useLocale } from 'next-intl';
import { LocaleContext } from './locale-context';

export function useFormattingLocale() {
  const locale = useLocale();
  const { htmlLang } = useContext(LocaleContext);
  return htmlLang ?? locale;
}
