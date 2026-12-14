'use client';

import type { ReactNode } from 'react';
import { useAccountQueryScope } from '../../../lib/query';
import { DashboardAnalyticsPage } from './dashboard-analytics-page';
import type { AnalyticsInitial } from './query';
import { UsageAnalyticsPage } from './usage-analytics-page';

export function CoreAnalyticsPage(props: {
  page: 'dashboard' | 'usage';
  initial: AnalyticsInitial;
  initialModel?: string;
  customRange?: boolean;
  walletCard?: ReactNode;
}) {
  const scope = useAccountQueryScope();
  if (!scope.enabled || !scope.owner) return null;
  const key = `${scope.epoch}:${scope.revision}:${scope.owner.issuer ?? ''}:${scope.owner.id}`;
  return props.page === 'dashboard' ? (
    <DashboardAnalyticsPage key={key} initial={props.initial} walletCard={props.walletCard} />
  ) : (
    <UsageAnalyticsPage
      key={key}
      initial={props.initial}
      initialModel={props.initialModel}
      customRange={props.customRange}
    />
  );
}
