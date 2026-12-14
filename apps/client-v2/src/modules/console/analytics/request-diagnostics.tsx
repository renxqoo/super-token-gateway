'use client';

import { useState } from 'react';
import { Search, X } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { Table } from '../../../components/ui/table';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages, CreditAmount } from '../index';
import {
  filterDiagnostics,
  groupDiagnosticsByModel,
  summarizeDiagnostics,
  type DiagnosticRecord,
} from './diagnostics';

const views = ['requests', 'model'] as const;
type View = (typeof views)[number];

function diagnosticFormat(locale: string) {
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return {
    percent: (value: number | null | undefined) => (value == null ? '-' : percent.format(value)),
    duration: (value: number | null | undefined) =>
      value == null ? '-' : `${number.format(value)} ms`,
    count: (value: number | bigint | null) => (value == null ? '-' : number.format(value)),
  };
}

export function DiagnosticFields({ record }: { record: DiagnosticRecord }) {
  const locale = useLocale();
  const copy = useConsolePageMessages().tools;
  const t = useTranslations('analytics');
  const k = useTranslations('console.keyPage');
  const details = record.diagnostics;
  const fields = [
    [t('core.execution'), details?.outcome ? t(`status.${details.outcome}`) : '-'],
    [k('credential'), details?.key?.name],
    [copy.ttft, diagnosticFormat(locale).duration(details?.firstTokenMs)],
    [copy.errorCode, details?.errorCode],
    [copy.reason, details?.reason],
  ];
  return (
    <dl className="space-y-2.5 rounded-2xl bg-surface-low p-4 text-xs">
      {fields.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-4">
          <dt className="shrink-0 text-on-surface-variant">{label}</dt>
          <dd className="min-w-0 text-end font-medium wrap-anywhere">
            <bdi>{value ?? '-'}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function RequestDiagnostics({
  items,
  onSelectRecord,
}: {
  items: readonly DiagnosticRecord[];
  onSelectRecord: (record: DiagnosticRecord) => void;
}) {
  const locale = useLocale();
  const { tools: copy, keys } = useConsolePageMessages();
  const t = useTranslations('analytics.core');
  const a = useTranslations('analytics');
  const [view, setView] = useState<View>('requests');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [model, setModel] = useState<string>();
  const filtered = filterDiagnostics(items, { search, status, model });
  const summary = summarizeDiagnostics(filtered);
  const fmt = diagnosticFormat(locale);
  const labels: Record<View, string> = {
    requests: a('usage.requests'),
    model: t('model'),
  };
  const metrics = [
    [copy.mean, fmt.duration(summary.mean)],
    [a('metrics.success'), fmt.percent(summary.success)],
    [copy.ttft, fmt.duration(summary.firstToken)],
    [copy.cache, fmt.percent(summary.cache)],
    [t('input'), fmt.count(summary.input)],
    [t('output'), fmt.count(summary.output)],
  ];
  return (
    <>
      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={copy.diagnostics}
            className="flex max-w-full flex-wrap gap-1 rounded-xl bg-surface-low p-1"
          >
            {views.map((id) => (
              <Button
                size="sm"
                variant="ghost"
                key={id}
                className="rounded-lg px-3 font-medium aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm"
                onClick={() => {
                  setView(id);
                  setModel(undefined);
                }}
                aria-pressed={view === id}
              >
                {labels[id]}
              </Button>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">
            {keys.pageStatus} · {fmt.count(filtered.length)}
          </span>
        </div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 xl:grid-cols-6">
          {metrics.map(([label, value]) => (
            <div key={label} className="min-w-0 border-s-2 border-divider ps-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums wrap-anywhere">
                <bdi>{value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 grow basis-48 sm:max-w-xs">
            <Search
              aria-hidden
              className="absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
            />
            <Input
              type="search"
              placeholder={`${copy.search} · ${t('requestId')} / ${t('model')}`}
              aria-label={copy.search}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              maxLength={128}
              className="h-9 w-full rounded-lg ps-9"
            />
          </div>
          <Select
            label={t('execution')}
            value={status}
            onValueChange={setStatus}
            className="min-h-9 max-w-full rounded-lg py-1.5"
            options={[
              { value: 'all', label: a('filters.allStatuses') },
              { value: 'success', label: a('status.success') },
              { value: 'error', label: a('status.error') },
            ]}
          />
          {model !== undefined && (
            <Button variant="secondary" size="sm" onClick={() => setModel(undefined)}>
              <bdi className="break-all">{model}</bdi>
              <X aria-hidden />
            </Button>
          )}
          {(model !== undefined || search !== '' || status !== 'all') && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setModel(undefined);
                setSearch('');
                setStatus('all');
              }}
            >
              {t('resetFilters')}
            </Button>
          )}
        </div>
      </div>
      <DiagnosticTable
        view={view}
        filtered={filtered}
        onSelectRecord={onSelectRecord}
        onDrilldown={(next) => {
          setModel(next);
          setView('requests');
        }}
      />
    </>
  );
}

function DiagnosticTable({
  view,
  filtered,
  onSelectRecord,
  onDrilldown,
}: {
  view: View;
  filtered: readonly DiagnosticRecord[];
  onSelectRecord: (item: DiagnosticRecord) => void;
  onDrilldown: (model: string) => void;
}) {
  const locale = useLocale();
  const copy = useConsolePageMessages().tools;
  const fmt = diagnosticFormat(locale);
  const t = useTranslations('analytics.core');
  const a = useTranslations('analytics');
  const keyLabel = useTranslations('console.keyPage')('credential');
  const groups = view === 'requests' ? [] : groupDiagnosticsByModel(filtered);
  const columns =
    view === 'requests'
      ? [
          t('requestId'),
          t('model'),
          t('execution'),
          t('duration'),
          copy.ttft,
          keyLabel,
          copy.errorCode,
          t('details'),
        ]
      : [
          t('model'),
          copy.requests,
          copy.mean,
          a('metrics.success'),
          copy.ttft,
          t('charge'),
          copy.health,
          copy.availability,
          t('viewLogs'),
        ];
  return (
    <Table className="[&_thead_th]:bg-surface-low/60 [&_thead_th]:font-sans [&_thead_th]:tracking-normal [&_thead_th]:normal-case [&_td]:tabular-nums">
      <caption className="sr-only">{copy.diagnostics}</caption>
      <thead>
        <tr>
          {columns.map((label) => (
            <th key={label} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(view === 'requests' ? filtered : groups).length === 0 && (
          <tr>
            <td className="h-28 text-center" colSpan={columns.length}>
              {t('empty')}
            </td>
          </tr>
        )}
        {view === 'requests'
          ? filtered.map((item) => {
              const info = item.diagnostics;
              return (
                <tr key={item.id}>
                  <td className="font-code text-xs">
                    <bdi>{item.requestId ?? '-'}</bdi>
                  </td>
                  <td className="font-medium text-foreground">
                    <bdi>{item.model ?? '-'}</bdi>
                  </td>
                  <td>{info?.outcome ? a(`status.${info.outcome}`) : '-'}</td>
                  <td>{fmt.duration(item.durationMs)}</td>
                  <td>{fmt.duration(info?.firstTokenMs)}</td>
                  <td>
                    <bdi>{info?.key?.name ?? '-'}</bdi>
                  </td>
                  <td>
                    <bdi>{info?.errorCode ?? '-'}</bdi>
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-brand-secondary"
                      onClick={() => onSelectRecord(item)}
                    >
                      {t('details')}
                    </Button>
                  </td>
                </tr>
              );
            })
          : groups.map((row) => (
              <tr key={row.model}>
                <td className="font-medium text-foreground">
                  <bdi>{row.model}</bdi>
                </td>
                <td>{fmt.count(row.requests)}</td>
                <td>{fmt.duration(row.mean)}</td>
                <td>{fmt.percent(row.success)}</td>
                <td>{fmt.duration(row.firstToken)}</td>
                <td>
                  {row.charge === null ? '-' : <CreditAmount micro={row.charge.toString()} />}
                </td>
                <td>{row.service?.health ?? '-'}</td>
                <td>{fmt.percent(row.service?.availability)}</td>
                <td>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-brand-secondary"
                    onClick={() => onDrilldown(row.model)}
                  >
                    {t('viewLogs')}
                  </Button>
                </td>
              </tr>
            ))}
      </tbody>
    </Table>
  );
}
