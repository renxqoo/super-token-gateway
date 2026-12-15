'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { LocalTime } from '../../../components/ui/local-time';
import { toast } from '../../../components/ui/toast';
import { formatMicroCreditsPlain } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import {
  buildExportFilename,
  buildReconciliationCsv,
  CreditAmount,
  downloadCsvFile,
} from '../index';
import type { AnalyticsQuery, UsageModelSummary, UsageTotals } from './core-analytics-contract';

import { modelUsageShares } from './model-usage-shares';

type ExportScopeOption = 'logs' | 'models';

function ExportPreviewSummary({
  range,
  model,
  rowCount,
  chargeMicro,
}: {
  range: { from: string; to: string };
  model?: string;
  rowCount: string;
  chargeMicro: string;
}) {
  const t = useTranslations('analytics.core');
  return (
    <dl className="grid gap-3 rounded-2xl bg-surface-low p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <dt className="text-on-surface-variant">{t('date')}</dt>
        <dd className="font-mono-tabular flex flex-wrap items-center gap-1.5 font-medium text-foreground">
          <LocalTime timestamp={range.from} precision="minute" />
          <span aria-hidden="true">–</span>
          <LocalTime timestamp={range.to} precision="minute" />
        </dd>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <dt className="text-on-surface-variant">{t('model')}</dt>
        <dd className="font-medium text-foreground">
          <bdi>{model ?? t('all')}</bdi>
        </dd>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <dt className="text-on-surface-variant">{t('exportPreviewRows')}</dt>
        <dd className="font-mono-tabular font-medium text-foreground">{rowCount}</dd>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <dt className="text-on-surface-variant">{t('exportPreviewCharge')}</dt>
        <dd className="font-mono-tabular font-medium text-foreground">
          <CreditAmount micro={chargeMicro} />
        </dd>
      </div>
    </dl>
  );
}

function exportModelsSummaryCsv(input: {
  models: readonly UsageModelSummary[];
  range: { from: string; to: string };
  shares: ReturnType<typeof modelUsageShares>;
}) {
  const csv = buildReconciliationCsv(
    ['model', 'requests', 'tokens', 'charge_credits', 'charge_micro', 'share_percent'],
    input.models.map((item) => [
      item.model,
      item.requests,
      item.tokens,
      formatMicroCreditsPlain(item.chargeMicro),
      item.chargeMicro,
      input.shares.percent(item).toFixed(2),
    ]),
  );
  downloadCsvFile(
    csv,
    buildExportFilename({
      scope: 'personal',
      report: 'by-model',
      from: input.range.from,
      to: input.range.to,
      timeZone: 'utc',
    }),
  );
}

function scopeOptionClass(active: boolean, disabled = false) {
  if (disabled) {
    return 'flex cursor-not-allowed items-center gap-3 rounded-2xl bg-surface-low p-3.5 text-sm opacity-50';
  }
  if (active) {
    return 'flex cursor-pointer items-center gap-3 rounded-2xl bg-card p-3.5 text-sm font-medium text-foreground ring-2 ring-brand-secondary';
  }
  return 'flex cursor-pointer items-center gap-3 rounded-2xl bg-surface-low p-3.5 text-sm text-foreground transition-colors hover:bg-surface-container';
}

function ExportScopeSelector({
  activeChoice,
  canExportModels,
  onSelect,
}: {
  activeChoice: ExportScopeOption;
  canExportModels: boolean;
  onSelect: (choice: ExportScopeOption) => void;
}) {
  const t = useTranslations('analytics.core');
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">{t('exportDialogTitle')}</legend>
      <label className={scopeOptionClass(activeChoice === 'logs')}>
        <input
          type="radio"
          name="usage-export-scope"
          value="logs"
          checked={activeChoice === 'logs'}
          onChange={() => onSelect('logs')}
        />
        <span>{t('exportLogsOption')}</span>
      </label>
      <label className={scopeOptionClass(activeChoice === 'models', !canExportModels)}>
        <input
          type="radio"
          name="usage-export-scope"
          value="models"
          checked={activeChoice === 'models'}
          disabled={!canExportModels}
          onChange={() => onSelect('models')}
        />
        <span>{t('exportModelsOption')}</span>
      </label>
    </fieldset>
  );
}

export function UsageExportDialog({
  open,
  onOpenChange,
  query,
  trendRange,
  totals,
  models,
  pendingExport,
  onExportLogs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: AnalyticsQuery;
  trendRange?: { from: string; to: string } | null;
  totals: UsageTotals;
  models: UsageModelSummary[] | null;
  pendingExport: boolean;
  onExportLogs: (filename: string, onSuccess: () => void) => Promise<void>;
}) {
  const t = useTranslations('analytics.core');
  const consoleT = useTranslations('console');
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale);
  const [choice, setChoice] = useState<ExportScopeOption>('logs');
  const modelList = models ?? [];
  const canExportModels = modelList.length > 0;
  const activeChoice: ExportScopeOption =
    choice === 'models' && canExportModels ? 'models' : 'logs';
  const shares = modelUsageShares(modelList);
  const exceedsLimit = activeChoice === 'logs' && BigInt(totals.requests) > 10000n;
  const previewRange =
    activeChoice === 'models' && trendRange ? trendRange : { from: query.from, to: query.to };
  const previewRows =
    activeChoice === 'models'
      ? format.format(modelList.length)
      : format.format(BigInt(totals.requests));
  const previewCharge =
    activeChoice === 'models' ? shares.totalCharge.toString() : totals.chargeMicro;

  function confirmExport() {
    if (activeChoice === 'models') {
      try {
        exportModelsSummaryCsv({
          models: modelList,
          range: previewRange,
          shares,
        });
        toast.add({ title: t('exportSuccess'), type: 'success' });
        onOpenChange(false);
      } catch {
        toast.add({ title: t('unavailable'), type: 'error' });
      }
      return;
    }

    const filename = buildExportFilename({
      scope: 'personal',
      report: 'token-records',
      from: query.from,
      to: query.to,
      timeZone: 'local',
    });
    void onExportLogs(filename, () => {
      toast.add({ title: t('exportSuccess'), type: 'success' });
      onOpenChange(false);
    });
  }

  return (
    <Dialog
      title={t('exportDialogTitle')}
      closeLabel={consoleT('keyPage.close')}
      headerBorder={false}
      open={open}
      onOpenChange={onOpenChange}
      size="compact"
    >
      <div className="space-y-5">
        <ExportScopeSelector
          activeChoice={activeChoice}
          canExportModels={canExportModels}
          onSelect={setChoice}
        />

        <ExportPreviewSummary
          range={previewRange}
          model={query.model}
          rowCount={previewRows}
          chargeMicro={previewCharge}
        />

        {exceedsLimit && (
          <div
            role="alert"
            className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
          >
            {t('exportLimitWarning')}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-1">
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            className="h-10 rounded-full px-4 text-[13px] font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
          >
            {consoleT('keyPage.cancel')}
          </Button>
          <Button
            disabled={pendingExport}
            onClick={confirmExport}
            className="h-10 rounded-full bg-inverse-surface px-5 text-[13px] font-semibold text-surface-lowest hover:opacity-90"
          >
            {t('exportConfirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
