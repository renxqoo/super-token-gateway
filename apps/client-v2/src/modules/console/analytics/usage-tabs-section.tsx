'use client';

import { Tabs } from '@base-ui/react/tabs';
import { Search } from 'lucide-react';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { Card } from '../../../components/ui/card';
import { Input } from '../../../components/ui/input';
import { LocalTime } from '../../../components/ui/local-time';
import { Select } from '../../../components/ui/select';
import { Spinner } from '../../../components/ui/spinner';
import { useLocale, useTranslations } from '../../../lib/i18n';
import type { CoreAnalyticsData, RequestRecord } from './core-analytics-contract';
import { CoreRequestTable } from './core-request-table';
import { CoreUsageTrend } from './core-usage-trend';
import { useConsolePageMessages } from '../index';
import { RequestDiagnostics } from './request-diagnostics';
import { UsageModelBreakdown } from './usage-model-breakdown';

export type UsageTab = 'logs' | 'breakdown' | 'diagnostics';
const tabTriggerClass =
  'min-h-11 border-b-2 border-transparent px-1 text-[13px] font-medium text-on-surface-variant hover:text-foreground data-[active]:border-brand-secondary data-[active]:text-brand-secondary';

export function UsageTabsSection({
  data,
  activeTab,
  requestIdFilter,
  pending,
  onTabChange,
  onRequestIdFilter,
  onSelectModel,
  onSelectRecord,
  onPageChange,
  onSizeChange,
  onRetry,
}: {
  data: CoreAnalyticsData | undefined | null;
  activeTab: UsageTab;
  requestIdFilter: string;
  pending: boolean;
  onTabChange: (tab: UsageTab) => void;
  onRequestIdFilter: (value: string) => void;
  onSelectModel: (model: string) => void;
  onSelectRecord: (record: RequestRecord) => void;
  onPageChange: (page: number) => void;
  onSizeChange: (size: number) => void;
  onRetry: () => void;
}) {
  const t = useTranslations('analytics.core');
  const titles = useTranslations('analytics');
  const locale = useLocale();
  const { tools } = useConsolePageMessages();
  const needle = requestIdFilter.trim().toLowerCase();
  const items = data?.items ?? [];
  const visibleItems = needle
    ? items.filter((item) => item.requestId?.toLowerCase().includes(needle))
    : items;
  const pagination = data && (
    <div className="border-t border-border px-4 py-3">
      <TablePagination
        page={data.query.page}
        size={data.query.size}
        total={data.total}
        maxPage={10000}
        disabled={pending}
        onPageChange={onPageChange}
      />
    </div>
  );
  return (
    <Tabs.Root
      value={activeTab}
      onValueChange={(value: unknown) => {
        if (value === 'logs' || value === 'breakdown' || value === 'diagnostics')
          onTabChange(value);
      }}
      className="min-w-0 space-y-4"
    >
      <Tabs.List
        aria-label={titles('usage.title')}
        className="flex flex-wrap items-center gap-x-5 border-b border-border"
      >
        <Tabs.Tab value="logs" className={tabTriggerClass}>
          {t('tabLogs')}
        </Tabs.Tab>
        <Tabs.Tab value="breakdown" className={tabTriggerClass}>
          {t('tabBreakdown')}
        </Tabs.Tab>
        <Tabs.Tab value="diagnostics" className={tabTriggerClass}>
          {tools.diagnostics}
        </Tabs.Tab>
      </Tabs.List>
      {!data ? (
        pending && (
          <div className="flex justify-center p-8">
            <Spinner aria-label={t('loading')} />
          </div>
        )
      ) : (
        <>
          <Tabs.Panel value="logs" className="min-w-0">
            <Card className="overflow-hidden rounded-2xl border border-border shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:px-5">
                <div>
                  <h2 className="font-heading text-base font-semibold">
                    {titles('usage.requests')}
                  </h2>
                  <p className="mt-1 flex flex-wrap gap-1.5 text-xs text-on-surface-variant">
                    {t('localTime')} · <LocalTime timestamp={data.query.from} precision="minute" />{' '}
                    – <LocalTime timestamp={data.query.to} precision="minute" />
                  </p>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
                  <div className="relative min-w-0 flex-auto max-sm:flex-1">
                    <Search
                      className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-on-surface-variant"
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      aria-label={t('requestIdFilter')}
                      value={requestIdFilter}
                      onChange={(event) => onRequestIdFilter(event.target.value)}
                      maxLength={64}
                      placeholder={t('requestIdFilter')}
                      className="h-9 w-full rounded-lg border-border bg-canvas ps-9 pe-2 text-[13px] placeholder:text-on-surface-variant sm:w-60"
                    />
                  </div>
                  <Select
                    label={t('pageSize')}
                    value={String(data.query.size)}
                    disabled={pending}
                    className="min-h-9 min-w-20 rounded-lg py-1.5"
                    options={[20, 50, 100].map((size) => ({
                      value: String(size),
                      label: new Intl.NumberFormat(locale).format(size),
                    }))}
                    onValueChange={(value) => onSizeChange(Number(value))}
                  />
                </div>
              </div>
              <CoreRequestTable
                items={visibleItems}
                onSelectModel={onSelectModel}
                onSelectRecord={onSelectRecord}
              />
              {pagination}
            </Card>
          </Tabs.Panel>
          <Tabs.Panel value="diagnostics" className="min-w-0">
            <Card className="overflow-hidden rounded-2xl border shadow-xs">
              <RequestDiagnostics items={items} onSelectRecord={onSelectRecord} />
              {pagination}
            </Card>
          </Tabs.Panel>
          <Tabs.Panel value="breakdown" className="min-w-0 space-y-4">
            <UsageBreakdown data={data} onRetry={onRetry} onSelectModel={onSelectModel} />
          </Tabs.Panel>
        </>
      )}
    </Tabs.Root>
  );
}
function UsageBreakdown({
  data,
  onRetry,
  onSelectModel,
}: {
  data: CoreAnalyticsData;
  onRetry: () => void;
  onSelectModel: (model: string) => void;
}) {
  const trendRange = data.trend.ok ? data.trend.data.range : null;
  return (
    <>
      {' '}
      <CoreUsageTrend trend={data.trend} variant="bar" defaultMetric="spend" onRetry={onRetry} />
      <UsageModelBreakdown
        trend={data.trend}
        variant="full"
        onRetry={onRetry}
        onSelectModel={onSelectModel}
        exportContext={{
          scope: 'personal',
          from: trendRange?.from ?? data.query.from,
          to: trendRange?.to ?? data.query.to,
          timeZone: 'utc',
        }}
      />
    </>
  );
}
