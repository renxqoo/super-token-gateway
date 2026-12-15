'use client';

import type { ReactNode } from 'react';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { LocalTime } from '../../../components/ui/local-time';
import { Table } from '../../../components/ui/table';
import { toast } from '../../../components/ui/toast';
import { copyText } from '../../../lib/copy-text';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { CreditAmount } from '../index';
import { canFilterDashboardModel } from './core-analytics-query';
import type { RequestRecord } from './core-analytics-contract';

export const OPTIONAL_REQUEST_COLUMNS = [
  'input',
  'output',
  'totalTokens',
  'charge',
  'duration',
  'requestId',
] as const;

export type OptionalRequestColumn = (typeof OPTIONAL_REQUEST_COLUMNS)[number];

export interface VisibleRequestColumns {
  input: boolean;
  output: boolean;
  totalTokens: boolean;
  charge: boolean;
  duration: boolean;
  requestId: boolean;
}

export const DEFAULT_VISIBLE_REQUEST_COLUMNS: VisibleRequestColumns = {
  input: true,
  output: true,
  totalTokens: true,
  charge: true,
  duration: true,
  requestId: true,
};

export function computeTotalTokens(record: RequestRecord): string | null {
  if (record.inputTokens === null || record.outputTokens === null) return null;
  return (BigInt(record.inputTokens) + BigInt(record.outputTokens)).toString();
}

function ModelCell({
  model,
  unavailable,
  onSelectModel,
}: {
  model: string | null;
  unavailable: ReactNode;
  onSelectModel?: (model: string) => void;
}) {
  if (model === null) return unavailable;
  if (!onSelectModel || !canFilterDashboardModel(model)) {
    return (
      <span
        title={model}
        className="font-mono-tabular block max-w-44 truncate text-[12px] font-medium text-foreground"
      >
        <bdi>{model}</bdi>
      </span>
    );
  }
  return (
    <button
      type="button"
      title={model}
      className="font-mono-tabular block max-w-44 truncate text-start text-[12px] font-medium text-foreground transition-colors hover:text-brand-secondary"
      onClick={(event) => {
        event.stopPropagation();
        onSelectModel(model);
      }}
    >
      <bdi>{model}</bdi>
    </button>
  );
}

function RequestIdCell({
  requestId,
  label,
  unavailable,
  onCopy,
}: {
  requestId: string | null;
  label: string;
  unavailable: ReactNode;
  onCopy: (value: string) => void;
}) {
  if (requestId === null) return unavailable;
  return (
    <div className="inline-flex max-w-36 items-center gap-0.5">
      <code
        title={requestId}
        className="font-mono-tabular block truncate text-[11px] text-on-surface-variant"
        dir="ltr"
      >
        {requestId}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 min-h-7 shrink-0 rounded-md text-outline hover:bg-surface-low hover:text-foreground"
        aria-label={`${label}: ${requestId}`}
        onClick={(event) => {
          event.stopPropagation();
          onCopy(requestId);
        }}
      >
        <Icon name="copy" className="[&_svg]:size-3" />
      </Button>
    </div>
  );
}

function RequestRow({
  item,
  cols,
  unavailable,
  formatInteger,
  requestIdLabel,
  detailsLabel,
  onCopyRequestId,
  onSelectModel,
  onSelectRecord,
}: {
  item: RequestRecord;
  cols: VisibleRequestColumns;
  unavailable: ReactNode;
  formatInteger: (value: string | null) => ReactNode;
  requestIdLabel: string;
  detailsLabel: string;
  onCopyRequestId: (value: string) => void;
  onSelectModel?: (model: string) => void;
  onSelectRecord?: (record: RequestRecord) => void;
}) {
  const totalTokens = computeTotalTokens(item);
  return (
    <tr
      className={
        onSelectRecord
          ? 'cursor-pointer transition-colors hover:bg-surface/60'
          : 'transition-colors hover:bg-surface/40'
      }
      onClick={onSelectRecord ? () => onSelectRecord(item) : undefined}
    >
      <td className="font-mono-tabular text-xs whitespace-nowrap text-on-surface-variant">
        {item.createdAt === null ? unavailable : <LocalTime timestamp={item.createdAt} />}
      </td>
      <td>
        <ModelCell model={item.model} unavailable={unavailable} onSelectModel={onSelectModel} />
      </td>
      {cols.input && (
        <td className="font-mono-tabular text-end text-[12px] text-on-surface-variant">
          {formatInteger(item.inputTokens)}
        </td>
      )}
      {cols.output && (
        <td className="font-mono-tabular text-end text-[12px] text-on-surface-variant">
          {formatInteger(item.outputTokens)}
        </td>
      )}
      {cols.totalTokens && (
        <td className="font-mono-tabular text-end text-[12px] font-medium text-foreground">
          {formatInteger(totalTokens)}
        </td>
      )}
      {cols.charge && (
        <td className="font-mono-tabular text-end text-[12px] font-semibold whitespace-nowrap text-foreground">
          {item.chargeMicro === null ? unavailable : <CreditAmount micro={item.chargeMicro} />}
        </td>
      )}
      {cols.duration && (
        <td className="font-mono-tabular text-end text-[12px] whitespace-nowrap text-on-surface-variant">
          {item.durationMs === null ? unavailable : `${item.durationMs} ms`}
        </td>
      )}
      {cols.requestId && (
        <td>
          <RequestIdCell
            requestId={item.requestId}
            label={requestIdLabel}
            unavailable={unavailable}
            onCopy={onCopyRequestId}
          />
        </td>
      )}
      <td className="sticky end-0 z-10 border-s border-border bg-card text-center whitespace-nowrap">
        <Button
          type="button"
          variant="ghost"
          disabled={!onSelectRecord}
          className="h-8 min-h-8 min-w-max rounded-lg max-md:min-h-10 px-2 text-xs font-semibold whitespace-nowrap text-brand-secondary hover:bg-transparent hover:underline"
          onClick={(event) => {
            event.stopPropagation();
            onSelectRecord?.(item);
          }}
        >
          {detailsLabel}
        </Button>
      </td>
    </tr>
  );
}

export function CoreRequestTable({
  items,
  visibleColumns = DEFAULT_VISIBLE_REQUEST_COLUMNS,
  onSelectModel,
  onSelectRecord,
}: {
  items: RequestRecord[];
  visibleColumns?: VisibleRequestColumns;
  onSelectModel?: (model: string) => void;
  onSelectRecord?: (record: RequestRecord) => void;
}) {
  const t = useTranslations('analytics.core');
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale);
  const unavailable = '-';
  const formatInteger = (value: string | null) =>
    value === null ? unavailable : format.format(BigInt(value));
  const optionalCount = OPTIONAL_REQUEST_COLUMNS.filter((column) => visibleColumns[column]).length;
  const totalCols = 3 + optionalCount;

  const feedback = useTranslations('cmsModel');
  async function handleCopyRequestId(value: string) {
    const copied = await copyText(value);
    toast.add({
      title: feedback(copied ? 'copied' : 'copyFailed'),
      type: copied ? 'success' : 'error',
    });
  }

  return (
    <Table className="[&_th]:px-3 [&_th]:py-2.5 [&_thead_th]:bg-surface-low [&_thead_th]:font-sans [&_thead_th]:text-xs [&_thead_th]:leading-tight [&_thead_th]:font-medium [&_thead_th]:tracking-normal [&_thead_th]:whitespace-nowrap [&_thead_th]:text-on-surface-variant [&_thead_th]:normal-case [&_td]:px-3 [&_td]:py-2.5 [&_tr>:first-child]:ps-5 [&_tr>:last-child]:pe-5">
      <caption className="sr-only">{t('requests')}</caption>
      <thead>
        <tr className="border-b border-surface-container">
          <th scope="col" className="ps-0 text-start">
            {t('localTime')}
          </th>
          <th scope="col" className="text-start">
            {t('model')}
          </th>
          {OPTIONAL_REQUEST_COLUMNS.map(
            (column) =>
              visibleColumns[column] && (
                <th
                  key={column}
                  scope="col"
                  className={column === 'requestId' ? 'text-start' : 'text-end'}
                >
                  {t(column)}
                </th>
              ),
          )}
          <th scope="col" className="sticky end-0 z-10 w-px border-s border-border text-center">
            {t('details')}
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-surface-container">
        {items.length === 0 ? (
          <tr>
            <td colSpan={totalCols} className="py-12 text-center">
              {t('empty')}
            </td>
          </tr>
        ) : (
          items.map((item) => (
            <RequestRow
              key={item.id}
              item={item}
              cols={visibleColumns}
              unavailable={unavailable}
              formatInteger={formatInteger}
              requestIdLabel={t('requestId')}
              detailsLabel={t('details')}
              onCopyRequestId={(value) => void handleCopyRequestId(value)}
              onSelectModel={onSelectModel}
              onSelectRecord={onSelectRecord}
            />
          ))
        )}
      </tbody>
    </Table>
  );
}
