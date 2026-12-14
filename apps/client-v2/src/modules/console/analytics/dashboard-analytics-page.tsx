'use client';

import { useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { ButtonLink } from '../../../components/ui/button-link';
import { Card } from '../../../components/ui/card';
import { LocalTime } from '../../../components/ui/local-time';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages, ConsoleResourceError } from '../index';
import { getConsoleHref, getUsageReportHref } from '../routes';
import { AnalyticsHeading } from './analytics-heading';
import { CoreRequestTable } from './core-request-table';
import type { RequestRecord } from './core-analytics-contract';
import { CoreUsageSummary } from './core-usage-summary';
import { CoreUsageTrend } from './core-usage-trend';
import { DateRangeSelect } from './date-range-select';
import { useAnalyticsQuery, type AnalyticsInitial } from './query';
import { TokenRecordDrawer } from './token-record-drawer';
import { UsageModelBreakdown } from './usage-model-breakdown';

export function DashboardAnalyticsPage({
  initial,
  walletCard,
}: {
  initial: AnalyticsInitial;
  walletCard?: ReactNode;
}) {
  const [query, setQuery] = useState(initial.query);
  const { data, error, isFetching: pending, refresh } = useAnalyticsQuery(query, initial);
  const [selectedRecord, setSelectedRecord] = useState<RequestRecord | null>(null);
  const t = useTranslations('analytics.core');
  const titles = useTranslations('analytics');
  const keyPage = useTranslations('console.keyPage');
  const copy = useConsolePageMessages().overview;
  const days = Date.parse(query.to) - Date.parse(query.from) > 7 * 86400000 ? 30 : 7;
  const retry = () => void refresh();
  const range = data?.trend.ok ? data.trend.data.range : null;
  return (
    <section
      className="min-w-0 space-y-5"
      aria-label={titles('dashboard.title')}
      aria-busy={pending}
    >
      <AnalyticsHeading page="dashboard">
        <DateRangeSelect
          days={days}
          onChange={(value) => {
            if (value === days) return;
            setSelectedRecord(null);
            setQuery({
              ...query,
              from: new Date(Date.parse(query.to) - value * 86400000).toISOString(),
              page: 1,
            });
          }}
        />
        <ButtonLink
          href={`${getConsoleHref('keys')}?create=1`}
          className="h-10 rounded-xl bg-inverse-surface px-4 text-[13px] font-semibold text-surface-lowest hover:opacity-90"
        >
          <Plus className="size-4" aria-hidden="true" />
          {keyPage('create')}
        </ButtonLink>
      </AnalyticsHeading>
      <div
        className={
          walletCard
            ? 'grid min-w-0 gap-4 xl:grid-cols-[minmax(300px,1fr)_minmax(0,2.5fr)]'
            : undefined
        }
      >
        {walletCard}
        {data && <CoreUsageSummary data={data} dashboard />}
        {!data && !error && pending && (
          <div className="grid min-h-36 place-items-center rounded-2xl border border-border bg-card">
            <Spinner aria-label={t('loading')} />
          </div>
        )}
        <ConsoleResourceError error={error} onRetry={retry} />
      </div>
      {data && (
        <>
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(300px,1fr)]">
            <CoreUsageTrend trend={data.trend} onRetry={retry} />
            <UsageModelBreakdown
              trend={data.trend}
              variant="compact"
              usageRange={range ?? data.query}
              onRetry={retry}
            />
          </div>
          <Card className="overflow-hidden rounded-2xl border border-border shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-5">
              <div>
                <h2 className="font-heading text-base font-semibold tracking-tight">
                  {copy.recentRequests}
                </h2>
                <p className="mt-1 flex flex-wrap gap-1.5 text-xs text-on-surface-variant">
                  <LocalTime timestamp={data.query.from} precision="minute" /> –{' '}
                  <LocalTime timestamp={data.query.to} precision="minute" />
                </p>
              </div>
              <ButtonLink
                href={getUsageReportHref(getConsoleHref('usage'), data.query, {
                  model: data.query.model,
                })}
                variant="ghost"
                className="rounded-lg px-2 text-[13px] font-semibold text-brand-secondary"
              >
                {copy.viewAllUsage}
              </ButtonLink>
            </div>
            {data.recordsError ? (
              <ConsoleResourceError error={data.recordsError} onRetry={retry} />
            ) : (
              <CoreRequestTable items={data.items.slice(0, 8)} onSelectRecord={setSelectedRecord} />
            )}
          </Card>
        </>
      )}
      <TokenRecordDrawer
        record={error || data?.recordsError ? null : selectedRecord}
        onClose={() => setSelectedRecord(null)}
      />
    </section>
  );
}
