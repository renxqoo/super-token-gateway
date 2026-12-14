'use client';

import { useSyncExternalStore } from 'react';
import { ChevronDown, Globe } from 'lucide-react';
import { useLocale, useTranslations, useLocaleSwitch } from '../../lib/i18n';
import { cn } from '../../lib/cn';

function subscribeReadiness() {
  return () => {};
}

export function LanguageSelect({
  compact = false,
  appearance = 'glass',
  className,
  onNavigate,
}: {
  compact?: boolean;
  appearance?: 'glass' | 'tonal';
  className?: string;
  onNavigate?: () => void;
}) {
  const ready = useSyncExternalStore(
    subscribeReadiness,
    () => true,
    () => false,
  );
  const locale = useLocale();
  const t = useTranslations('site');
  const { setLocale, locales, pending } = useLocaleSwitch();
  const select = (
    <select
      className={
        compact
          ? 'absolute inset-0 size-full cursor-pointer opacity-0'
          : 'max-w-[140px] rounded-full bg-surface-low px-3 py-1.5 text-xs font-medium text-foreground focus-visible:bg-surface-lowest'
      }
      aria-label={t('language')}
      value={locale}
      disabled={!ready || pending}
      aria-busy={!ready || pending}
      onChange={(event) => {
        const { value } = event.currentTarget;
        if (value === locale) return;
        onNavigate?.();
        setLocale(value);
      }}
    >
      {locales.map(({ value, label, htmlLang }) => (
        <option key={value} value={value} lang={htmlLang} dir="auto">
          {label}
        </option>
      ))}
    </select>
  );
  const control = compact ? (
    <div
      className={cn(
        appearance === 'tonal'
          ? 'relative flex h-7 items-center gap-1 rounded-full bg-surface-low px-2.5 text-[12.5px] font-medium text-on-surface transition-colors hover:bg-surface-container hover:text-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring'
          : 'relative flex h-9 items-center gap-1.5 rounded-full bg-white/80 px-3 text-[12.5px] font-medium text-[#475569] backdrop-blur-xl shadow-[0_8px_24px_rgba(15,23,42,0.06)] ring-1 ring-white/70 transition-colors hover:bg-white hover:text-[#0B0E14] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring dark:bg-obsidian-elevated/85 dark:text-on-surface-variant dark:ring-white/10 dark:hover:bg-surface-container dark:hover:text-foreground',
        className,
      )}
    >
      {appearance === 'glass' && <Globe className="size-3.5 shrink-0" aria-hidden="true" />}
      <span aria-hidden="true">{locales.find(({ value }) => value === locale)?.shortLabel}</span>
      <ChevronDown
        className={cn(
          'size-3 shrink-0',
          appearance === 'tonal' ? 'text-on-surface-variant' : 'opacity-70',
        )}
        aria-hidden="true"
      />
      {select}
    </div>
  ) : (
    select
  );
  return <div className="relative inline-flex shrink-0">{control}</div>;
}
