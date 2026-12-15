'use client';

import { useContext } from 'react';
import { LocaleContext } from './locale-context';

export function useLocaleSwitch() {
  return useContext(LocaleContext);
}
