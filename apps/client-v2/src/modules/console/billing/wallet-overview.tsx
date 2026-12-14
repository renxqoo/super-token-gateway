'use client';

import { Plus, Wallet } from 'lucide-react';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { ButtonLink } from '../../../components/ui/button-link';
import { formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { ConsoleResourceError, CreditAmount } from '../index';
import { getConsoleHref } from '../routes';
import { useWalletQuery } from './query';
import type { WalletPageProps } from './wallet-page';

export function WalletOverview({ initial }: WalletPageProps) {
  const t = useTranslations('billing.live');
  const navigation = useTranslations('console');
  const analytics = useTranslations('analytics.core');
  const locale = useLocale();
  const { data: wallet, isFetching, refresh, error } = useWalletQuery(initial);
  const billing = getConsoleHref('billing');
  const fallback = isFetching ? analytics('loading') : '-';
  return (
    <section
      className="relative isolate flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-2xl bg-[#0b1823] bg-[radial-gradient(ellipse_at_100%_10%,#145977,transparent_68%)] dark:[background:var(--dark-bento-glow)] px-5 py-4 text-white shadow-xs dark:ring-1 dark:ring-white/10"
      aria-label={t('walletTitle')}
      aria-busy={isFetching}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute end-0 top-0 -z-10 h-full w-44 text-sky-200/20 dark:text-white/15 rtl:-scale-x-100"
        viewBox="0 0 180 170"
        fill="none"
        preserveAspectRatio="none"
      >
        {Array.from({ length: 19 }, (_, i) => (
          <path
            key={i}
            d={`M ${i * 5 + 15} -25 C ${160 + i * 5} 45, ${30 + i * 5} 90, ${160 + i * 6} 195`}
            stroke="currentColor"
            strokeWidth=".75"
          />
        ))}
      </svg>
      <div>
        <span className="mb-2 inline-flex items-center gap-2 pe-9 text-[13px] font-medium text-sky-100 dark:text-on-surface">
          <Wallet aria-hidden="true" className="size-4" />
          {t('balance')}
        </span>
        <RefreshButton
          variant="ghost"
          size="icon"
          pending={isFetching}
          aria-label={t('refresh')}
          title={t('refresh')}
          onClick={() => void refresh()}
          className="absolute end-4 top-3 size-8 min-h-8 rounded-lg bg-white/10 text-white hover:bg-white/20 hover:text-white"
        />
        <p className="font-heading text-[28px] leading-tight font-semibold tracking-tight tabular-nums wrap-anywhere [&_span.text-xs]:font-medium [&_span.text-xs]:text-sky-100 dark:[&_span.text-xs]:text-on-surface">
          {wallet ? <CreditAmount micro={wallet.balanceMicro} /> : fallback}
        </p>
        {wallet && (
          <p className="mt-1 text-xs text-sky-100/90 dark:text-on-surface-variant tabular-nums">
            {analytics('usdEquivalent', { amount: formatMicroUsd(wallet.balanceMicro, locale) })}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ButtonLink
          href={billing}
          className="h-9 min-h-9 gap-1 rounded-lg bg-white px-3 text-xs font-semibold text-[#0b1823] hover:bg-sky-100 dark:text-primary-foreground dark:hover:bg-primary-hover"
        >
          <Plus aria-hidden="true" className="size-3.5" />
          {navigation('billing')}
        </ButtonLink>
        <ButtonLink
          href={`${billing}?tab=orders`}
          variant="ghost"
          className="h-9 min-h-9 rounded-lg px-2 text-xs font-medium text-white hover:bg-white/10 hover:text-white"
        >
          {navigation('recharges')}
        </ButtonLink>
      </div>
      <ConsoleResourceError error={error} onRetry={() => void refresh()} />
    </section>
  );
}
