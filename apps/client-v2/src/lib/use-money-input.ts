'use client';

import { useNavigationState } from './navigation-state';
import { isRecord } from './validation';

interface MoneyDraft {
  value: string;
  locale: string;
}

export function formatMoneyInput(cents: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    useGrouping: false,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export function useMoneyInput({
  initialValue,
  locale,
  initialLocale = locale,
  parse,
  navigationKey,
}: {
  initialValue: string;
  initialLocale?: string;
  locale: string;
  parse: (value: string, locale: string) => number | null;
  navigationKey?: string;
}) {
  const [draft, setDraft] = useNavigationState<MoneyDraft>(
    navigationKey,
    { value: initialValue, locale: initialLocale },
    isMoneyDraft,
  );
  const cents = parse(draft.value, draft.locale);
  const value =
    draft.locale === locale || cents === null ? draft.value : formatMoneyInput(cents, locale);

  function change(nextValue: string) {
    setDraft({ value: nextValue, locale });
  }

  return { value, cents, inputLocale: draft.locale, change };
}

function isMoneyDraft(value: unknown): value is MoneyDraft {
  if (!isRecord(value)) return false;
  const draft = value;
  if (
    typeof draft.value !== 'string' ||
    draft.value.length > 16_000 ||
    typeof draft.locale !== 'string' ||
    draft.locale.length > 80
  )
    return false;
  try {
    return Intl.getCanonicalLocales(draft.locale).length === 1;
  } catch {
    return false;
  }
}
