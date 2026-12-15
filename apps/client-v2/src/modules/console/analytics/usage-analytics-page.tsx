'use client';

import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { RefreshButton } from '../../../components/ui/refresh-button';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import { useAccountQueryScope, type QueryOwner } from '../../../lib/query';
import {
  computePresetRange,
  ConsoleResourceError,
  ReconciliationDateControls,
  type ReconciliationDatePreset,
} from '../index';
import { AnalyticsHeading } from './analytics-heading';
import { sameAnalyticsQuery } from './analytics-query-contract';
import type { AnalyticsQuery, CoreAnalyticsData, RequestRecord } from './core-analytics-contract';
import { canFilterDashboardModel } from './core-analytics-query';
import { CoreUsageFilters } from './core-usage-filters';
import { CoreUsageSummary } from './core-usage-summary';
import { LocalTime } from '../../../components/ui/local-time';
import { useUsageAnalyticsData, type AnalyticsInitial } from './query';
import { TokenRecordDrawer } from './token-record-drawer';

import { UsageTabsSection, type UsageTab } from './usage-tabs-section';
import { UsageExportDialog } from './usage-export-dialog';
import { useUsageExport } from './use-usage-export';

function useExportErrorToast(exportError: ReturnType<typeof useUsageExport>['error']) {
  const errors = useTranslations('auth');
  useEffect(() => {
    const message =
      exportError?.kind === 'business' ? exportError.message?.trim().slice(0, 1024) : undefined;
    const id = exportError
      ? toast.add({
          title: message?.length ? message : errors(`errors.${exportError.kind}`),
          type: 'error',
        })
      : null;
    return () => {
      if (id) toast.close(id);
    };
  }, [exportError, errors]);
}

function buildExportUrl(data: CoreAnalyticsData, owner: QueryOwner) {
  const parameters = new URLSearchParams({
    from: data.query.from,
    to: data.query.to,
    ...(data.query.model ? { model: data.query.model } : {}),
    owner: owner.id,
    issuer: owner.issuer ?? '',
  });
  return `/api/console/requests/export?${parameters}`;
}

function extractModelOptions(data: CoreAnalyticsData | undefined) {
  if (!data?.trend.ok) return [];
  return (data.trend.data.models ?? []).map((item) => item.model).filter(canFilterDashboardModel);
}

function hasActiveUsageFilters(model: string, query: AnalyticsQuery, requestIdFilter: string) {
  if (model.trim().length > 0 || requestIdFilter.trim().length > 0) return true;
  return query.model !== undefined || query.size !== 20;
}

function resetUsageQuery(query: AnalyticsQuery, preset: ReconciliationDatePreset) {
  return {
    ...query,
    ...(preset === '7d' ? {} : computePresetRange('7d', 'local')),
    model: undefined,
    page: 1,
    size: 20,
  };
}
export function UsageAnalyticsPage({
  initial,
  initialModel,
  customRange = false,
}: {
  initial: AnalyticsInitial;
  initialModel?: string;
  customRange?: boolean;
}) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial.owner;
  const file = useUsageExport();
  const [query, setQuery] = useState<AnalyticsQuery>(initial.query);
  const [activeTab, setActiveTab] = useState<UsageTab>('logs');
  const { baseQuery, data, error, pending, logData, refresh, refreshOverview } =
    useUsageAnalyticsData(query, initial);
  const tabData = activeTab === 'breakdown' ? data : logData;
  const [preset, setPreset] = useState<ReconciliationDatePreset>(() =>
    customRange ? 'custom' : '7d',
  );
  const [model, setModel] = useState(() => initialModel ?? initial.query.model ?? '');
  const [requestIdFilter, setRequestIdFilter] = useState('');
  const [selectedRecord, setSelectedRecord] = useState<RequestRecord | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const t = useTranslations('analytics.core');
  const titles = useTranslations('analytics');
  useExportErrorToast(file.error);

  function update(next: AnalyticsQuery) {
    setSelectedRecord(null);
    setExportOpen(false);
    setQuery(next);
    if (sameAnalyticsQuery(next, query)) refresh();
  }

  function refreshSelection() {
    const next = {
      ...query,
      ...(preset === 'custom' ? {} : computePresetRange(preset, 'local')),
      page: 1,
    };
    if (
      !sameAnalyticsQuery(next, query) &&
      sameAnalyticsQuery({ ...next, size: baseQuery.size }, baseQuery)
    )
      void refreshOverview();
    update(next);
  }

  return (
    <section className="min-w-0 space-y-4" aria-label={titles('usage.title')} aria-busy={pending}>
      <AnalyticsHeading page="usage">
        <Button
          variant="outline"
          disabled={!data?.totals || pending || file.pending}
          onClick={() => setExportOpen(true)}
          className="gap-2 rounded-xl bg-inverse-surface px-4 text-[13px] font-semibold text-surface-lowest hover:bg-inverse-surface/90"
        >
          <Download className="size-4" aria-hidden="true" />
          <span>{t('export')}</span>
        </Button>
        <RefreshButton
          variant="outline"
          size="icon"
          pending={pending}
          aria-label={t('refresh')}
          title={t('refresh')}
          onClick={refreshSelection}
          className="size-10 rounded-xl bg-card p-0 text-on-surface-variant shadow-xs hover:bg-surface-low hover:text-foreground"
        />
      </AnalyticsHeading>
      <Card className="rounded-2xl border border-border p-3.5 shadow-xs sm:px-4">
        <ReconciliationDateControls
          preset={preset}
          range={{ from: query.from, to: query.to }}
          disabled={pending}
          onPresetChange={(nextPreset, nextRange) => {
            setPreset(nextPreset);
            if (nextPreset !== 'custom') update({ ...query, ...nextRange, page: 1 });
          }}
          onRangeChange={(nextRange) => update({ ...query, ...nextRange, page: 1 })}
          trailing={
            <CoreUsageFilters
              model={model}
              modelOptions={extractModelOptions(data)}
              pending={pending}
              hasActiveFilters={
                preset !== '7d' || hasActiveUsageFilters(model, query, requestIdFilter)
              }
              onModel={setModel}
              onApply={() => {
                const nextModel = model.trim() || undefined;
                if (nextModel !== query.model) {
                  setRequestIdFilter('');
                  update({ ...query, model: nextModel, page: 1 });
                }
              }}
              onReset={() => {
                setModel('');
                setRequestIdFilter('');
                setPreset('7d');
                update(resetUsageQuery(query, preset));
              }}
            />
          }
        />
      </Card>
      <ConsoleResourceError error={error} onRetry={refresh} />
      {(data !== undefined || (!error && pending)) && (
        <>
          {data && <UsageSummary data={data} />}
          <UsageTabsSection
            data={tabData}
            activeTab={activeTab}
            requestIdFilter={requestIdFilter}
            onRequestIdFilter={setRequestIdFilter}
            onSizeChange={(size) => update({ ...query, size, page: 1 })}
            pending={pending}
            onTabChange={setActiveTab}
            onSelectModel={(selectedModel) => {
              setModel(selectedModel);
              setRequestIdFilter('');
              setActiveTab('logs');
              update({ ...query, model: selectedModel, page: 1 });
            }}
            onSelectRecord={setSelectedRecord}
            onPageChange={(value) => update({ ...query, page: value })}
            onRetry={refresh}
          />
          <AnalyticsExportDialog
            data={data}
            owner={owner}
            file={file}
            open={exportOpen}
            onOpenChange={setExportOpen}
          />
        </>
      )}
      <TokenRecordDrawer
        record={error ? null : selectedRecord}
        onClose={() => setSelectedRecord(null)}
      />
    </section>
  );
}

function UsageSummary({ data }: { data: CoreAnalyticsData }) {
  const range = data.trend.ok ? data.trend.data.range : null;
  const t = useTranslations('analytics.core');
  const titles = useTranslations('analytics');
  return (
    <>
      <CoreUsageSummary data={data} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-on-surface-variant">
        {range && (
          <p className="flex flex-wrap items-center gap-1.5">
            {t('tokens')} · <LocalTime timestamp={range.from} precision="minute" /> –{' '}
            <LocalTime timestamp={range.to} precision="minute" />
          </p>
        )}
        <details className="min-w-0">
          <summary className="cursor-pointer font-medium text-brand-secondary">
            {titles('metrics.tokensHint')}
          </summary>
          <p className="mt-1 max-w-3xl leading-relaxed">{t('attribution')}</p>
        </details>
      </div>
    </>
  );
}

function AnalyticsExportDialog({
  data,
  owner,
  file,
  open,
  onOpenChange,
}: {
  data: CoreAnalyticsData | undefined;
  owner: QueryOwner;
  file: ReturnType<typeof useUsageExport>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!data?.totals) return null;
  const overview = data.trend.ok ? data.trend.data : null;
  return (
    <UsageExportDialog
      open={open}
      onOpenChange={onOpenChange}
      query={data.query}
      trendRange={overview?.range}
      totals={data.totals}
      models={overview?.models ?? null}
      pendingExport={file.pending}
      onExportLogs={(filename, onSuccess) =>
        file.download(buildExportUrl(data, owner), filename, onSuccess)
      }
    />
  );
}
