'use client';

import { Button } from '../../../components/ui/button';
import { ButtonLink } from '../../../components/ui/button-link';
import { Card } from '../../../components/ui/card';
import { Table } from '../../../components/ui/table';
import { toast } from '../../../components/ui/toast';
import { formatMicroCreditsPlain } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import type { AuthResult } from '../../auth';
import {
  buildExportFilename,
  buildReconciliationCsv,
  useConsolePageMessages,
  CreditAmount,
  downloadCsvFile,
  type ReconciliationTimeZone,
} from '../index';
import { getUsageReportHref } from '../routes';
import { CompactModelList } from './compact-model-list';
import type { UsageModelSummary, UsageTrend } from './core-analytics-contract';
import { canFilterDashboardModel } from './core-analytics-query';
import { modelUsageShares } from './model-usage-shares';

function FullModelTable({
  models,
  shares,
  formatInt,
  formatPercent,
  onSelectModel,
}: {
  models: UsageModelSummary[];
  shares: ReturnType<typeof modelUsageShares>;
  formatInt: (value: string) => string;
  formatPercent: (share: number) => string;
  onSelectModel?: (model: string) => void;
}) {
  const t = useTranslations('analytics.core');
  const totalRequests = models.reduce((sum, item) => sum + BigInt(item.requests), 0n).toString();
  const totalShare = shares.hasShare ? 100 : 0;
  return (
    <Table>
      <caption className="sr-only">{t('modelBreakdown')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('model')}</th>
          <th scope="col" className="text-end">
            {t('requests')}
          </th>
          <th scope="col" className="text-end">
            {t('tokens')}
          </th>
          <th scope="col" className="text-end">
            {t('charge')}
          </th>
          <th scope="col" className="text-end">
            {t(shares.useCharge ? 'charge' : 'tokens')} · {t('share')}
          </th>
          <th scope="col" className="text-end">
            <span className="sr-only">{t('viewLogs')}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {models.map((item) => {
          const share = shares.percent(item);
          return (
            <tr key={item.model}>
              <td>
                <span className="inline-flex items-center rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-foreground">
                  <bdi>{item.model}</bdi>
                </span>
              </td>
              <td className="text-end tabular-nums">{formatInt(item.requests)}</td>
              <td className="text-end font-semibold text-foreground tabular-nums">
                {formatInt(item.tokens)}
              </td>
              <td className="text-end font-semibold text-foreground tabular-nums">
                <CreditAmount micro={item.chargeMicro} />
              </td>
              <td className="text-end tabular-nums">{formatPercent(share)}</td>
              <td className="text-end">
                {canFilterDashboardModel(item.model) && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 min-h-0 px-2.5 text-xs"
                    onClick={() => onSelectModel?.(item.model)}
                  >
                    {t('viewLogs')}
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr className="bg-secondary/80 font-semibold text-foreground [&_td]:border-t-2 [&_td]:border-t-border-strong [&_td]:bg-secondary/80 [&_th]:border-t-2 [&_th]:border-t-border-strong [&_th]:bg-secondary/80 [&_th]:font-semibold [&_th]:text-foreground">
          <th scope="row">{t('queryTotal', { count: formatInt(totalRequests) })}</th>
          <td className="text-end tabular-nums">{formatInt(totalRequests)}</td>
          <td className="text-end tabular-nums">{formatInt(shares.totalTokens.toString())}</td>
          <td className="text-end tabular-nums">
            <CreditAmount micro={shares.totalCharge.toString()} />
          </td>
          <td className="text-end tabular-nums">{formatPercent(totalShare)}</td>
          <td />
        </tr>
      </tfoot>
    </Table>
  );
}

function BreakdownHeader({
  variant,
  useCharge,
  usageRange,
  exportDisabled,
  onExport,
}: {
  variant: 'compact' | 'full';
  useCharge: boolean;
  usageRange: UsageTrend['range'];
  exportDisabled: boolean;
  onExport: () => void;
}) {
  const t = useTranslations('analytics.core');
  const copy = useConsolePageMessages();
  const isOverviewCompact = variant === 'compact';
  let action = null;
  if (isOverviewCompact) {
    action = (
      <ButtonLink
        href={getUsageReportHref('/console/usage', usageRange)}
        variant="ghost"
        className="h-auto min-h-0 rounded-full px-1 py-0.5 text-xs font-semibold text-brand-secondary hover:bg-transparent hover:opacity-80"
      >
        {copy.overview.viewUsage}
      </ButtonLink>
    );
  } else if (variant === 'full') {
    action = (
      <Button
        variant="outline"
        className="min-h-8 rounded-full px-3.5 py-1 text-xs"
        disabled={exportDisabled}
        onClick={onExport}
      >
        {t('export')}
      </Button>
    );
  }
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
          {isOverviewCompact && useCharge ? copy.overview.spendByModel : t('modelBreakdown')}
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t(useCharge ? 'charge' : 'tokens')} · {t('share')}
        </p>
      </div>
      {action}
    </div>
  );
}

export function UsageModelBreakdown({
  trend,
  variant,
  onRetry,
  onSelectModel,
  exportContext,
  usageRange = null,
}: {
  trend: AuthResult<UsageTrend>;
  variant: 'compact' | 'full';
  onRetry: () => void;
  onSelectModel?: (model: string) => void;
  usageRange?: UsageTrend['range'];
  exportContext?: {
    scope: string;
    from: string;
    to: string;
    timeZone: ReconciliationTimeZone;
  };
}) {
  const t = useTranslations('analytics.core');
  const errors = useTranslations('auth');
  const locale = useLocale();
  const formatInt = (value: string) => new Intl.NumberFormat(locale).format(BigInt(value));
  const formatPercent = (share: number) =>
    new Intl.NumberFormat(locale, {
      style: 'percent',
      minimumFractionDigits: variant === 'compact' ? 0 : 1,
      maximumFractionDigits: 1,
    }).format(share / 100);

  const models = trend.ok ? (trend.data.models ?? []) : [];
  const shares = modelUsageShares(models);

  function exportModelsCsv() {
    if (!exportContext || models.length === 0) return;
    const csv = buildReconciliationCsv(
      ['model', 'requests', 'tokens', 'charge_credits', 'charge_micro', 'share_percent'],
      models.map((item) => [
        item.model,
        item.requests,
        item.tokens,
        formatMicroCreditsPlain(item.chargeMicro),
        item.chargeMicro,
        shares.percent(item).toFixed(2),
      ]),
    );
    try {
      downloadCsvFile(
        csv,
        buildExportFilename({
          scope: exportContext.scope,
          report: 'by-model',
          from: exportContext.from,
          to: exportContext.to,
          timeZone: exportContext.timeZone,
        }),
      );
      toast.add({ title: t('exportSuccess'), type: 'success' });
    } catch {
      toast.add({ title: t('unavailable'), type: 'error' });
    }
  }

  let body;
  if (!trend.ok) {
    body = (
      <div className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="text-xs text-muted-foreground" role="alert">
          {t('unavailable')}
        </p>
        <Button variant="outline" className="min-h-8 px-3 py-1 text-xs" onClick={onRetry}>
          {errors('retry')}
        </Button>
      </div>
    );
  } else if (models.length === 0) {
    body = (
      <p className="py-10 text-center text-sm text-muted-foreground" role="status">
        {trend.data.models ? t('empty') : t('unavailable')}
      </p>
    );
  } else if (variant === 'compact') {
    body = (
      <CompactModelList
        models={models}
        shares={shares}
        formatPercent={formatPercent}
        range={usageRange}
      />
    );
  } else {
    body = (
      <FullModelTable
        models={models}
        shares={shares}
        formatInt={formatInt}
        formatPercent={formatPercent}
        onSelectModel={onSelectModel}
      />
    );
  }

  return (
    <Card
      className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border p-4 shadow-xs sm:p-5"
      role="region"
      aria-label={t('modelBreakdown')}
    >
      <BreakdownHeader
        variant={variant}
        useCharge={shares.useCharge}
        usageRange={usageRange}
        exportDisabled={!trend.ok || models.length === 0 || !exportContext}
        onExport={exportModelsCsv}
      />
      {body}
    </Card>
  );
}
