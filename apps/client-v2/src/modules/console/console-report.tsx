'use client';

import { useState } from 'react';
import { Download, Search } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { LocalTime } from '../../components/ui/local-time';
import { Select } from '../../components/ui/select';
import { Table } from '../../components/ui/table';
import { toast } from '../../components/ui/toast';
import { formatMicroCreditsPlain } from '../../lib/credits';
import { useLocale, useTranslations } from '../../lib/i18n';
import { CreditAmount } from './credit-amount';
import { buildReconciliationCsv, downloadCsvFile } from './csv-export';
import { useConsolePageMessages } from './page-messages';

interface Column<T> {
  key: keyof T & string;
  label: string;
  format?: 'time' | 'credits' | 'count';
}

interface Facet<T> {
  key: keyof T & string;
  label: string;
  values: readonly string[];
}

export function ConsoleReport<T extends { id: string }>({
  title,
  emptyLabel,
  columns,
  rows,
  facet,
  file,
}: {
  title: string;
  emptyLabel?: string;
  columns: readonly Column<T>[];
  rows: readonly T[];
  facet?: Facet<T>;
  file?: string;
}) {
  const locale = useLocale();
  const { tools } = useConsolePageMessages();
  const t = useTranslations('analytics.core');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState('');
  const current = facet?.values.includes(selected) ? selected : '';
  const needle = search.trim().toLocaleLowerCase(locale);
  const filtered = rows.filter(
    (row) =>
      (!facet || !current || row[facet.key] === current) &&
      (!needle ||
        columns.some(({ key }) =>
          String(row[key] ?? '')
            .toLocaleLowerCase(locale)
            .includes(needle),
        )),
  );
  const numberFormat = new Intl.NumberFormat(locale);
  function cell(row: T, column: Column<T>) {
    const raw = row[column.key];
    if (raw == null || raw === '') return '-';
    const value = String(raw);
    if (column.format === 'time') return <LocalTime timestamp={value} />;
    if (column.format === 'credits') return <CreditAmount micro={value} />;
    return <bdi>{column.format === 'count' ? numberFormat.format(BigInt(value)) : value}</bdi>;
  }
  function exportRows(filename: string) {
    const headers = columns.flatMap(({ key, format }) =>
      format === 'credits' ? [key.replace(/Micro$/, 'Credits'), key] : [key],
    );
    const values = filtered.map((row) =>
      columns.flatMap(({ key, format }) => {
        const value = String(row[key] ?? '');
        return format === 'credits'
          ? [value ? formatMicroCreditsPlain(value) : '', value]
          : [value];
      }),
    );
    downloadCsvFile(buildReconciliationCsv(headers, values), filename);
  }
  return (
    <>
      {file && (
        <ReportToolbar
          search={search}
          onSearch={setSearch}
          facet={facet}
          selected={current}
          onSelect={setSelected}
          onExport={filtered.length > 0 ? () => exportRows(file) : undefined}
        />
      )}
      <Table className="[&_thead_th]:bg-surface-low/60 [&_thead_th]:font-sans [&_thead_th]:tracking-normal [&_thead_th]:normal-case">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr>
            {columns.map(({ key, label }) => (
              <th key={key} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {filtered.length === 0 && (
            <tr>
              <td className="h-32 text-center" colSpan={columns.length}>
                {needle || current ? t('empty') : (emptyLabel ?? tools.noRecords)}
              </td>
            </tr>
          )}
          {filtered.map((row) => (
            <tr key={row.id}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  className="max-w-80 text-foreground whitespace-normal wrap-anywhere"
                >
                  {cell(row, column)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}

function ReportToolbar({
  search,
  onSearch,
  facet,
  selected,
  onSelect,
  onExport,
}: {
  search: string;
  onSearch: (value: string) => void;
  facet?: { label: string; values: readonly string[] };
  selected: string;
  onSelect: (value: string) => void;
  onExport?: () => void;
}) {
  const t = useTranslations('analytics.core');
  const copy = useConsolePageMessages().tools;
  function download() {
    if (!onExport) return;
    try {
      onExport();
      toast.add({ title: t('exportSuccess'), type: 'success' });
    } catch {
      toast.add({ title: t('unavailable'), type: 'error' });
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 p-4 sm:px-5">
      <div className="relative min-w-0 grow basis-48 sm:max-w-xs">
        <Search
          aria-hidden
          className="absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={copy.search}
          placeholder={copy.search}
          maxLength={128}
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          className="h-9 w-full rounded-lg ps-9"
        />
      </div>
      {facet && (
        <Select
          label={facet.label}
          value={selected || '*'}
          disabled={facet.values.length === 0}
          className="min-h-9 max-w-full rounded-lg py-1.5"
          onValueChange={(value) => onSelect(value === '*' ? '' : value.slice(1))}
          options={[
            { label: `${facet.label} · ${t('all')}`, value: '*' },
            ...facet.values.map((label) => ({ label, value: `=${label}` })),
          ]}
        />
      )}
      {(search || selected) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onSearch('');
            onSelect('');
          }}
        >
          {t('resetFilters')}
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        className="ms-auto min-h-9 rounded-lg"
        disabled={!onExport}
        onClick={download}
      >
        <Download aria-hidden />
        {t('export')}
      </Button>
    </div>
  );
}
