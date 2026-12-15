'use client';

import { Activity, Boxes, Coins, Layers, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../../lib/cn';
import { formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages, CreditAmount } from '../index';
import type { CoreAnalyticsData } from './core-analytics-contract';

function Metric({
  icon: Icon,
  label,
  children,
  hint,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-4 xl:px-5 xl:py-5">
      <dt className="flex items-center gap-2 text-[13px] font-medium text-on-surface-variant">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-brand-secondary" />
        {label}
      </dt>
      <dd className="font-heading text-[24px] leading-tight font-semibold tracking-tight text-foreground tabular-nums wrap-anywhere xl:text-[28px] [&_span.text-xs]:font-medium [&_span.text-xs]:text-on-surface-variant">
        {children}
      </dd>
      {hint && (
        <div className="text-xs leading-5 text-on-surface-variant tabular-nums wrap-anywhere">
          {hint}
        </div>
      )}
    </div>
  );
}

function summaryValues(data: CoreAnalyticsData, dashboard: boolean, format: Intl.NumberFormat) {
  const trend = data.trend.ok ? data.trend.data : null;
  let { totals } = data;
  if (dashboard && (!trend || trend.totals !== undefined)) totals = trend?.totals ?? null;
  return {
    totals,
    tokens: trend?.tokens == null ? null : format.format(BigInt(trend.tokens)),
    models: trend?.models && trend.range ? format.format(trend.models.length) : null,
  };
}

export function CoreUsageSummary({
  data,
  dashboard = false,
}: {
  data: CoreAnalyticsData;
  dashboard?: boolean;
}) {
  const t = useTranslations('analytics.core');
  const metrics = useTranslations('analytics.metrics');
  const locale = useLocale();
  const copy = useConsolePageMessages();
  const format = new Intl.NumberFormat(locale);
  const { totals, tokens, models } = summaryValues(data, dashboard, format);
  const unavailable = <span className="text-base font-medium text-on-surface-variant">{'-'}</span>;
  return (
    <dl
      className={cn(
        'grid min-w-0 gap-px overflow-hidden rounded-2xl border border-border bg-border shadow-xs [&>div]:bg-card',
        dashboard
          ? 'sm:[&>div]:justify-center max-sm:[&>div]:grid max-sm:[&>div]:grid-cols-[minmax(0,1fr)_minmax(0,auto)] max-sm:[&_dd]:text-end max-sm:[&>div]:items-center max-sm:[&>div]:gap-y-0 max-sm:[&>div>div]:col-span-2 sm:grid-cols-3'
          : 'grid-cols-2 lg:grid-cols-4',
      )}
    >
      <Metric
        icon={Activity}
        label={dashboard ? metrics('requests') : t('requests')}
        hint={
          dashboard && models !== null ? (
            <>
              {copy.usage.activeModels} · {models}
            </>
          ) : undefined
        }
      >
        {totals ? format.format(BigInt(totals.requests)) : unavailable}
      </Metric>
      <Metric
        icon={Layers}
        label={t('tokens')}
        hint={dashboard && tokens !== null ? metrics('tokensHint') : undefined}
      >
        {tokens ?? unavailable}
      </Metric>
      <Metric
        icon={Coins}
        label={t('charge')}
        hint={totals && t('usdEquivalent', { amount: formatMicroUsd(totals.chargeMicro, locale) })}
      >
        {totals ? <CreditAmount micro={totals.chargeMicro} /> : unavailable}
      </Metric>
      {!dashboard && (
        <Metric icon={Boxes} label={copy.usage.activeModels}>
          {models ?? unavailable}
        </Metric>
      )}
    </dl>
  );
}
