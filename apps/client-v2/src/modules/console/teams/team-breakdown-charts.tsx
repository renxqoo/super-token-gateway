'use client';

import type { ReactNode } from 'react';
import { Badge } from '../../../components/ui/badge';
import { cn } from '../../../lib/cn';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { Link } from '../../../lib/navigation';
import { isRecord } from '../../../lib/validation';
import { TeamCredit } from './team-ui';
import {
  formatRecordedTokenUsage,
  isTeamUsageMetrics,
  totalTokensOf,
  usageMetricOf,
  type TeamUsageMetric,
  type TeamUsageWithRecording,
} from './team-usage-buckets';

export interface RankedBreakdownRow extends TeamUsageWithRecording {
  id: string;
  label: string;
  color: string;
  basisPoints: number;
}

const pctOpts = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
function isRankedBreakdownRow(value: unknown): value is RankedBreakdownRow {
  return (
    isTeamUsageMetrics(value) &&
    'label' in value &&
    typeof value.label === 'string' &&
    'basisPoints' in value &&
    typeof value.basisPoints === 'number'
  );
}

export function BreakdownTooltip({
  active,
  payload,
  mono = false,
  metric = 'spend',
  recordsLabel,
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  mono?: boolean;
  metric?: TeamUsageMetric;
  recordsLabel?: string;
}) {
  const datum = payload?.[0]?.payload;
  if (!active || !isRecord(datum) || !isRankedBreakdownRow(datum.original)) return null;
  return (
    <BreakdownTooltipContent
      row={datum.original}
      mono={mono}
      metric={metric}
      recordsLabel={recordsLabel}
    />
  );
}

function BreakdownTooltipContent({
  row,
  mono,
  metric,
  recordsLabel,
}: {
  row: RankedBreakdownRow;
  mono: boolean;
  metric: TeamUsageMetric;
  recordsLabel?: string;
}) {
  const t = useTranslations('teams');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, pctOpts);
  const { recording } = row;
  const tokens = formatRecordedTokenUsage(row, count);
  return (
    <div className="space-y-1.5 rounded-xl border bg-background p-3 text-xs shadow-sm">
      <p
        className={cn(
          'max-w-56 truncate font-semibold text-foreground',
          mono && row.label === row.id && 'font-mono',
        )}
      >
        <bdi>{row.label}</bdi>
      </p>
      <dl className="space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">
            {recording ? t('memberActivity.recordedCharge') : t('charged')}
          </dt>
          <dd className="font-semibold text-foreground">
            {recording?.charge === false ? '-' : <TeamCredit value={row.charged_quota} />}
            {metric === 'spend' && ` (${percent.format(row.basisPoints / 10000)})`}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">
            {recording ? t('memberActivity.recordedTokens') : t('totalTokens')}
          </dt>
          <dd className="text-foreground">
            {tokens.total}
            {metric === 'tokens' && ` (${percent.format(row.basisPoints / 10000)})`}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">{t('inputTokens')}</dt>
          <dd className="text-preview-blue">{tokens.input}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">{t('outputTokens')}</dt>
          <dd className="text-preview-purple">{tokens.output}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-muted-foreground">{recordsLabel ?? t('records')}</dt>
          <dd className="text-foreground">
            {count.format(BigInt(row.record_count))}
            {metric === 'records' && ` (${percent.format(row.basisPoints / 10000)})`}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function RankedUsageDetails({
  item,
  metric,
  recordsLabel,
  count,
}: {
  item: RankedBreakdownRow;
  metric: TeamUsageMetric;
  recordsLabel?: string;
  count: Intl.NumberFormat;
}) {
  const t = useTranslations('teams');
  return (
    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
      {metric !== 'records' && (
        <span>
          {recordsLabel ?? t('records')}: {count.format(BigInt(item.record_count))}
        </span>
      )}
      {item.recording ? (
        <span>
          {t('memberActivity.recordedCharge')}{' '}
          {item.recording.charge ? <TeamCredit value={item.charged_quota} /> : '-'}
        </span>
      ) : (
        <span>
          {t('totalTokens')}: {count.format(totalTokensOf(item))} (
          <span className="text-preview-blue">{count.format(BigInt(item.input_tokens))}</span> /{' '}
          <span className="text-preview-purple">{count.format(BigInt(item.output_tokens))}</span>)
        </span>
      )}
    </div>
  );
}

export function RankedUsageList({
  items,
  usageHref,
  mono = false,
  showDot = false,
  metric = 'spend',
  modelHref,
  recordsLabel,
}: {
  items: readonly RankedBreakdownRow[];
  usageHref?: string;
  mono?: boolean;
  showDot?: boolean;
  metric?: TeamUsageMetric;
  modelHref?: (model: string) => string;
  recordsLabel?: string;
}) {
  const t = useTranslations('teams');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, pctOpts);

  return (
    <ul className="space-y-1">
      {items.map((item) => {
        const barWidth = item.basisPoints / 100;
        const href = modelHref?.(item.id) ?? (usageHref && `${usageHref}-${item.id}`);
        const title = mono && item.id !== item.label ? item.id : undefined;
        const row = (
          <>
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="flex min-w-0 items-center gap-2">
                {showDot && (
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: item.color }}
                    aria-hidden="true"
                  />
                )}
                <bdi
                  className={cn(
                    'truncate font-medium text-foreground',
                    mono && item.label === item.id && 'font-mono',
                  )}
                >
                  {item.label}
                </bdi>
              </span>
              <span className="shrink-0 tabular-nums">
                <span className="font-semibold text-foreground">
                  {metric === 'spend' ? (
                    <TeamCredit value={item.charged_quota} />
                  ) : (
                    <>
                      {count.format(usageMetricOf(item, metric))}{' '}
                      {metric === 'tokens' ? t('totalTokens') : (recordsLabel ?? t('records'))}
                    </>
                  )}
                </span>{' '}
                <span className="text-muted-foreground">
                  ({percent.format(item.basisPoints / 10000)})
                </span>
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full"
                style={{ width: `${barWidth}%`, backgroundColor: item.color }}
              />
            </div>
            <RankedUsageDetails
              item={item}
              metric={metric}
              recordsLabel={recordsLabel}
              count={count}
            />
          </>
        );
        return (
          <li key={item.id}>
            {href ? (
              <Link
                href={href}
                title={title}
                className="block rounded-xl px-2.5 py-2 transition-colors hover:bg-secondary focus-visible:bg-secondary"
              >
                {row}
              </Link>
            ) : (
              <div className="px-2.5 py-2" title={title}>
                {row}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function BreakdownCardHeader({
  title,
  count,
  usageHref,
  controls,
}: {
  title: string;
  count: number;
  usageHref?: string;
  controls?: ReactNode;
}) {
  const t = useTranslations('teams');
  const locale = useLocale();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <Badge className="min-h-5 bg-secondary px-2 py-0 text-[11px] font-medium text-secondary-foreground tabular-nums">
          {new Intl.NumberFormat(locale).format(count)}
        </Badge>
      </div>
      <div className="flex items-center gap-2">
        {controls}
        {usageHref && (
          <Link
            href={usageHref}
            className="text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {t('viewUsage')}
          </Link>
        )}
      </div>
    </div>
  );
}
