'use client';

import type { ReactNode } from 'react';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { useTranslations } from '../../../lib/i18n';
import { ConsolePageHeading, ConsoleResourceError } from '../index';
import { WalletBalanceBar } from './wallet-balance-bar';
import type { WalletBalance } from './wallet-contract';
import { useWalletQuery, type WalletInitial } from './query';

export interface WalletPageProps {
  initial: WalletInitial;
}

export function WalletPage({
  initial,
  refreshOnFocus = false,
  hideHeading = false,
  actions,
  formatSubtitle,
}: WalletPageProps & {
  refreshOnFocus?: boolean;
  hideHeading?: boolean;
  actions?: ReactNode;
  formatSubtitle?: (wallet: WalletBalance) => ReactNode;
}) {
  const t = useTranslations('billing.live');
  const {
    error,
    isFetching: pending,
    data: wallet,
    refresh,
  } = useWalletQuery(initial, refreshOnFocus);
  const subtitle = wallet && formatSubtitle ? formatSubtitle(wallet) : undefined;
  return (
    <div className="space-y-6" aria-busy={pending}>
      {!hideHeading && <ConsolePageHeading title={t('walletTitle')} />}
      <WalletBalanceBar wallet={wallet ?? null} variant="hero" subtitle={subtitle}>
        {actions}
        <RefreshButton
          variant="outline"
          pending={pending}
          onClick={() => void refresh()}
          className="h-9 rounded-full border-white/20 bg-white/10 px-4 text-xs font-medium text-white hover:bg-white/20 hover:text-white"
        >
          {t('refresh')}
        </RefreshButton>
      </WalletBalanceBar>
      {error && <ConsoleResourceError error={error} onRetry={() => void refresh()} />}
    </div>
  );
}
