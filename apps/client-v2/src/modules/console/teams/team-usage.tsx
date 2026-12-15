'use client';

import { useEffect, useState } from 'react';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { Input } from '../../../components/ui/input';
import { LocalTime } from '../../../components/ui/local-time';
import { Table } from '../../../components/ui/table';
import { toast } from '../../../components/ui/toast';
import { cn } from '../../../lib/cn';
import { formatMicroCreditsPlain, formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import {
  buildExportFilename,
  buildReconciliationCsv,
  computePresetRange,
  downloadCsvFile,
  ReconciliationDateControls,
  type DateRangeSelection,
  type ReconciliationDatePreset,
} from '../index';
import type { TeamData } from './team-contract';
import { shortTeamId } from './team-navigation';
import { useTeamQuery } from './team-query';
import { rangeToUsageTimestamps, shareBasisPoints, totalTokensOf } from './team-usage-buckets';
import { TeamReports } from './team-reports';
import { TeamCredit, TeamReadState, TeamStatusMessage } from './team-ui';

type Totals = TeamData<'usage'>['summary'];
type UsageData = TeamData<'usage'>;

interface ExportOptions {
  teamId: string;
  kind: 'by-member' | 'by-model';
  teamName?: string;
}

const pctOpts = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
const grandTotalFooterClass =
  'border-t-2 border-border-strong bg-secondary/80 font-semibold text-foreground [&_td]:border-t-2 [&_td]:border-b-0 [&_td]:border-border-strong [&_td]:bg-secondary/80 [&_td]:font-semibold [&_td]:text-foreground [&_th]:border-t-2 [&_th]:border-b-0 [&_th]:border-border-strong [&_th]:bg-secondary/80 [&_th]:font-semibold [&_th]:text-foreground';

function unixToIso(unix: string) {
  return new Date(Number(unix) * 1000).toISOString();
}

function resolveScopeName(teamId: string, teamName?: string) {
  const trimmed = teamName?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : shortTeamId(teamId);
}

function buildUsageExportPayload(data: UsageData, options: ExportOptions) {
  const { teamId, kind, teamName } = options;
  const startIso = unixToIso(data.start_timestamp);
  const endIso = unixToIso(data.end_timestamp);
  const filename = buildExportFilename({
    scope: resolveScopeName(teamId, teamName),
    report: kind,
    from: startIso,
    to: endIso,
    timeZone: 'local',
  });
  const keyField = kind === 'by-member' ? 'member_id' : 'model';
  const tailFields =
    'record_count,input_tokens,output_tokens,total_tokens,charged_credits,charge_micro,share_percent,start_timestamp,end_timestamp'.split(
      ',',
    );
  const headers = ['team_id', keyField, ...tailFields];
  const rawRows = kind === 'by-member' ? data.by_member : data.by_model;
  const rows = rawRows.map((row) => [
    teamId,
    'member_id' in row ? row.member_id : row.model,
    row.record_count,
    row.input_tokens,
    row.output_tokens,
    totalTokensOf(row).toString(),
    formatMicroCreditsPlain(row.charged_quota),
    row.charged_quota,
    `${(shareBasisPoints(row, data.summary) / 100).toFixed(1)}%`,
    startIso,
    endIso,
  ]);
  return { filename, csv: buildReconciliationCsv(headers, rows) };
}

function TeamUsageReconciliationStrip({
  data,
  scopeName,
  onExport,
}: {
  data: UsageData;
  scopeName: string;
  onExport: (kind: 'by-member' | 'by-model') => void;
}) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  const { summary } = data;
  const startIso = unixToIso(data.start_timestamp);
  const endIso = unixToIso(data.end_timestamp);
  const usdText = analyticsCore('usdEquivalent', {
    amount: formatMicroUsd(summary.charged_quota, locale),
  });
  const microText = `(${count.format(BigInt(summary.charged_quota))} ${analyticsCore('rawMicro')})`;
  const metrics = [
    [t('records'), count.format(BigInt(summary.record_count)), 'text-foreground'],
    [t('inputTokens'), count.format(BigInt(summary.input_tokens)), 'text-preview-blue'],
    [t('outputTokens'), count.format(BigInt(summary.output_tokens)), 'text-preview-purple'],
    [t('totalTokens'), count.format(totalTokensOf(summary)), 'text-foreground'],
  ] as const;

  return (
    <div className="space-y-4 rounded-2xl border border-border-strong/60 bg-gradient-to-b from-surface-subtle to-secondary/70 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-border-strong/60 pb-3 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <Badge className="min-h-5 bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
            <bdi>{scopeName}</bdi>
          </Badge>
          <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground tabular-nums">
            <LocalTime timestamp={startIso} />
            <span aria-hidden="true">–</span>
            <LocalTime timestamp={endIso} />
          </span>
        </div>
        {summary.record_count !== '0' && (
          <div className="flex flex-wrap items-center gap-2">
            {(['by-member', 'by-model'] as const).map((kind) => (
              <Button
                key={kind}
                variant="outline"
                className="h-8 min-h-8 rounded-lg bg-background px-3 text-xs"
                disabled={(kind === 'by-member' ? data.by_member : data.by_model).length === 0}
                onClick={() => onExport(kind)}
              >
                <Icon name="download" className="[&_svg]:size-3.5" />
                {t(kind === 'by-member' ? 'exportByMember' : 'exportByModel')}
              </Button>
            ))}
          </div>
        )}
      </div>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {metrics.map(([label, value, tone]) => (
          <div key={label}>
            <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
            <dd className={cn('mt-1 text-lg font-semibold tabular-nums', tone)}>{value}</dd>
          </div>
        ))}
        <div>
          <dt className="text-[11px] font-medium text-muted-foreground">{t('charged')}</dt>
          <dd className="mt-1 text-lg font-semibold text-emerald-700 tabular-nums">
            <TeamCredit value={summary.charged_quota} />
          </dd>
          <dd className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
            <span>{usdText}</span> <span>{microText}</span>
          </dd>
        </div>
      </dl>
    </div>
  );
}

function renderMetricCells(row: Totals, basisPoints: number, locale: string) {
  const count = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, pctOpts);
  return (
    <>
      <td className="text-end tabular-nums">{count.format(BigInt(row.record_count))}</td>
      <td className="text-end tabular-nums">
        <TeamCredit value={row.charged_quota} />
      </td>
      <td className="text-end tabular-nums">{count.format(BigInt(row.input_tokens))}</td>
      <td className="text-end tabular-nums">{count.format(BigInt(row.output_tokens))}</td>
      <td className="text-end tabular-nums">{count.format(totalTokensOf(row))}</td>
      <td className="text-end tabular-nums">{percent.format(basisPoints / 10000)}</td>
    </>
  );
}

function UsageBreakdownCard({ kind, data }: { kind: 'member' | 'model'; data: UsageData }) {
  const t = useTranslations('teams');
  const locale = useLocale();
  const isMember = kind === 'member';
  const rows = isMember
    ? data.by_member.map((row) => ({
        key: row.member_id,
        label: row.display_name ?? row.member_id,
        metrics: row,
      }))
    : data.by_model.map((row) => ({ key: row.model, label: row.model, metrics: row }));
  const numericColumns = [
    t('records'),
    t('charged'),
    t('inputTokens'),
    t('outputTokens'),
    t('totalTokens'),
    `${t('charged')} · ${t('share')}`,
  ];

  return (
    <Card id={isMember ? 'by-member' : 'by-model'} className="scroll-mt-20 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-4">
        <h2 className="text-sm font-semibold text-foreground">
          {t(isMember ? 'byMember' : 'byModel')}
        </h2>
        <Badge className="min-h-5 bg-secondary px-2 py-0 text-[11px] font-medium text-secondary-foreground tabular-nums">
          {new Intl.NumberFormat(locale).format(rows.length)}
        </Badge>
      </div>
      <Table>
        <thead>
          <tr>
            <th scope="col">{t(isMember ? 'team_member' : 'modelId')}</th>
            {numericColumns.map((column) => (
              <th key={column} scope="col" className="text-end tabular-nums">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="py-8 text-center" colSpan={numericColumns.length + 1}>
                {t('empty')}
              </td>
            </tr>
          ) : (
            rows.map(({ key, label, metrics }) => (
              <tr
                key={key}
                id={isMember ? `by-member-${key}` : undefined}
                className="scroll-mt-20 target:bg-secondary"
              >
                <td>
                  <bdi className={isMember && key === label ? 'font-mono' : undefined}>{label}</bdi>
                </td>
                {renderMetricCells(metrics, shareBasisPoints(metrics, data.summary), locale)}
              </tr>
            ))
          )}
        </tbody>
        {rows.length > 0 && (
          <tfoot className={grandTotalFooterClass}>
            <tr>
              <th scope="row">{t('summaryTotal')}</th>
              {renderMetricCells(
                data.summary,
                shareBasisPoints(data.summary, data.summary),
                locale,
              )}
            </tr>
          </tfoot>
        )}
      </Table>
    </Card>
  );
}

function useUsageReportAnchor(hasRecords: boolean | undefined) {
  useEffect(() => {
    if (!hasRecords) return;
    const section = window.location.hash.slice(1);
    if (section.startsWith('by-member') || section === 'by-model')
      document.getElementById(section)?.scrollIntoView({ block: 'start' });
  }, [hasRecords]);
}

export function TeamUsage({
  teamId,
  now,
  teamName,
  initial,
}: {
  teamId: string;
  now: number;
  teamName?: string;
  initial?: { range?: DateRangeSelection; model?: string };
}) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const [preset, setPreset] = useState<ReconciliationDatePreset>(initial?.range ? 'custom' : '7d');
  const [range, setRange] = useState<DateRangeSelection>(
    () => initial?.range ?? computePresetRange('7d', 'local', now > 0 ? now * 1000 : Date.now()),
  );
  const [model, setModel] = useState(() => initial?.model ?? '');
  const [filter, setFilter] = useState(() => initial?.model ?? '');
  const query = useTeamQuery('usage', { teamId, ...rangeToUsageTimestamps(range), model: filter });
  const data = query.error ? undefined : query.data;
  const hasRecords = data?.has_records;
  useUsageReportAnchor(hasRecords);
  const resetFilter = () => {
    setModel('');
    setFilter('');
  };

  function exportReport(kind: 'by-member' | 'by-model') {
    if (!data) return;
    const { csv, filename } = buildUsageExportPayload(data, { teamId, kind, teamName });
    try {
      downloadCsvFile(csv, filename);
      toast.add({ title: analyticsCore('exportSuccess'), type: 'success' });
    } catch {
      toast.add({ title: analyticsCore('unavailable'), type: 'error' });
    }
  }

  return (
    <section className="space-y-4">
      <p className="text-sm text-muted-foreground">{t('usageDescription')}</p>
      <Card className="space-y-4 p-4 sm:p-5">
        <ReconciliationDateControls
          preset={preset}
          range={range}
          disabled={query.isFetching}
          onPresetChange={(nextPreset, nextRange) => {
            setPreset(nextPreset);
            setRange(nextRange);
          }}
          onRangeChange={setRange}
        />
        <form
          className="flex flex-wrap items-end gap-3 border-t pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            const nextModel = model.trim();
            if (nextModel === filter) void query.refresh();
            else setFilter(nextModel);
          }}
        >
          <label className="grid min-w-52 flex-1 gap-1.5 text-xs sm:max-w-xs">
            <span className="font-medium text-muted-foreground">{t('modelId')}</span>
            <Input
              aria-label={t('modelId')}
              placeholder={t('modelId')}
              value={model}
              maxLength={200}
              className="h-9"
              onChange={(event) => setModel(event.currentTarget.value)}
            />
          </label>
          <Button type="submit" variant="outline" className="h-9 min-h-9 px-4">
            {t('apply')}
          </Button>
          {filter && (
            <Button
              type="button"
              variant="ghost"
              className="h-9 min-h-9 px-3 text-xs"
              onClick={resetFilter}
            >
              {analyticsCore('resetFilters')}
            </Button>
          )}
        </form>
      </Card>
      {!data && (
        <TeamReadState
          error={query.error}
          pending={query.isFetching}
          onRefresh={() => void query.refresh()}
        />
      )}
      {data && (
        <TeamUsageReconciliationStrip
          data={data}
          scopeName={resolveScopeName(teamId, teamName)}
          onExport={exportReport}
        />
      )}
      {data && !hasRecords && <TeamStatusMessage>{t('noUsage')}</TeamStatusMessage>}
      {data && hasRecords && (
        <div className="space-y-4">
          <UsageBreakdownCard kind="member" data={data} />
          <UsageBreakdownCard kind="model" data={data} />
        </div>
      )}
      {data && <TeamReports key={teamId} />}
    </section>
  );
}
