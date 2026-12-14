import { createContext } from 'react';

export interface LocaleActions {
  htmlLang: string | null;
  setLocale: (locale: string) => void;
  locales: readonly { value: string; label: string; shortLabel: string; htmlLang: string }[];
  pending: boolean;
  error: boolean;
}

export const LocaleContext = createContext<LocaleActions>({
  htmlLang: null,
  setLocale: () => {},
  locales: [],
  pending: false,
  error: false,
});

export type LanguageTargetResult = { ok: true; href: string } | { ok: false };
export type LanguageTargetResolver = (
  locale: string,
  href: string,
) => Promise<LanguageTargetResult>;
