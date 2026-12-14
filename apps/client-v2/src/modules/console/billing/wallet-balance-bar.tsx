'use client';

import type { ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import { CreditAmount } from '../index';
import type { WalletBalance } from './wallet-contract';

export function WalletBalanceBar({
  wallet,
  variant = 'light',
  subtitle,
  children,
}: {
  wallet: WalletBalance | null;
  variant?: 'hero' | 'light';
  subtitle?: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations('billing.live');
  const dark = variant === 'hero';
  const containerClass = dark
    ? 'bg-[#0b1823] bg-[radial-gradient(ellipse_at_100%_10%,#145977,transparent_68%)] dark:[background:var(--dark-bento-glow)] text-white dark:ring-1 dark:ring-white/10'
    : 'bg-card border border-border text-foreground';
  return (
    <div
      role="group"
      aria-label={t('balance')}
      className={cn(
        'flex flex-wrap items-center justify-between gap-4 overflow-hidden rounded-2xl p-5 shadow-xs sm:px-6',
        containerClass,
      )}
    >
      {wallet && <WalletBalanceAmount wallet={wallet} hero={dark} subtitle={subtitle} />}
      {children && (
        <div className="flex flex-wrap items-center gap-3 sm:justify-end">{children}</div>
      )}
    </div>
  );
}

function WalletBalanceAmount({
  wallet,
  hero,
  subtitle,
}: {
  wallet: WalletBalance;
  hero: boolean;
  subtitle?: ReactNode;
}) {
  const t = useTranslations('billing.live');
  return (
    <div className="relative z-10 min-w-0">
      <p
        className={cn(
          'font-mono-tabular text-[11px] font-semibold tracking-wider uppercase',
          hero ? 'text-sky-100 dark:text-on-surface' : 'text-text-tertiary',
        )}
      >
        {t('balance')}
      </p>
      <p
        className={cn(
          'font-mono-tabular mt-2 leading-none font-bold tracking-tight',
          'text-[30px] wrap-anywhere sm:text-[34px] [&_span.text-xs]:text-sm [&_span.text-xs]:font-medium [&_span.text-xs]:opacity-80',
        )}
      >
        <CreditAmount micro={wallet.balanceMicro} />
      </p>
      {subtitle && (
        <p
          className={cn(
            'font-mono-tabular mt-2.5 text-[13px]',
            hero ? 'text-sky-100 dark:text-on-surface' : 'text-muted-foreground',
          )}
        >
          {subtitle}
        </p>
      )}
    </div>
  );
}
