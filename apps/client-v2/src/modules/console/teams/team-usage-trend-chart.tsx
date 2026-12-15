'use client';

import { useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import {
  ChartContainer,
  ChartTooltip,
  useChartScale,
  type ChartConfig,
} from '../../../components/ui/chart';
import { Spinner } from '../../../components/ui/spinner';
import { useLocale, useLocalDateTime, useTranslations } from '../../../lib/i18n';
import type { AuthError } from '../../auth';
import type { TeamData } from './team-contract';
import { TeamReadState } from './team-ui';
import {
  localDayStart,
  tokenShareBasisPoints,
  totalTokensOf,
  type TeamUsageWithRecording,
} from './team-usage-buckets';
import { TeamTrendTooltip, type SeriesBucket } from './team-usage-trend-tooltip';

export type TrendMetric = 'tokens' | 'spend' | 'records';
type Granularity = TeamData<'usageTrend'>['granularity'] | 'local-day';
type TrendData = Pick<TeamData<'usageTrend'>, 'start_timestamp' | 'end_timestamp'> & {
  granularity: Granularity;
  summary: TeamUsageWithRecording;
  series: SeriesBucket[];
};

interface ChartDatum {
  key: string;
  startIso: string;
  endIso: string;
  inputTokens: number | null;
  outputTokens: number | null;
  spendCredits: number | null;
  records: number | null;
  original?: SeriesBucket;
}

const pctOpts = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;
const zeroUsage = { record_count: '0', charged_quota: '0', input_tokens: '0', output_tokens: '0' };

function unixToIso(unix: string) {
  return new Date(Number(unix) * 1000).toISOString();
}

function buildChartData(trend: TrendData): ChartDatum[] {
  const start = Number(trend.start_timestamp);
  const end = Number(trend.end_timestamp);
  const step = trend.granularity === 'hour' ? 3600 : 86400;
  const buckets = new Map(trend.series.map((bucket) => [bucket.start_timestamp, bucket]));
  const points: ChartDatum[] = [];
  for (let time = start; time < end;) {
    const next =
      trend.granularity === 'local-day'
        ? localDayStart(time, 1)
        : (Math.floor(time / step) + 1) * step;
    const key = String(time);
    const endTimestamp = String(Math.min(next, end));
    const original =
      buckets.get(key) ??
      (trend.granularity === 'local-day'
        ? undefined
        : { start_timestamp: key, end_timestamp: endTimestamp, ...zeroUsage });
    const metrics = original
      ? {
          inputTokens: original.recording?.input === false ? null : Number(original.input_tokens),
          outputTokens:
            original.recording?.output === false ? null : Number(original.output_tokens),
          spendCredits:
            original.recording?.charge === false
              ? null
              : Number(BigInt(original.charged_quota)) / 10000,
          records: Number(original.record_count),
        }
      : { inputTokens: null, outputTokens: null, spendCredits: null, records: null };
    points.push({
      key,
      startIso: unixToIso(key),
      endIso: unixToIso(endTimestamp),
      ...metrics,
      original,
    });
    time = next;
  }
  return points;
}

function TrendPlot({
  data,
  granularity,
  metric,
  recordsLabel,
  title,
}: {
  data: ChartDatum[];
  granularity: Granularity;
  metric: TrendMetric;
  recordsLabel: string;
  title: string;
}) {
  const t = useTranslations('teams');
  const scale = useChartScale();
  const locale = useLocale();
  const formatDate = useLocalDateTime();
  const compact = new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const byKey = new Map(data.map((item) => [item.key, item]));
  const formatTick = (value: unknown) => {
    const point = typeof value === 'string' ? byKey.get(value) : undefined;
    if (!point) return '';
    return (
      formatDate(
        point.startIso,
        granularity === 'hour'
          ? { hour: '2-digit', minute: '2-digit' }
          : { month: 'short', day: 'numeric' },
      ) ?? ''
    );
  };
  const config: ChartConfig = {
    input: { label: t('inputTokens'), color: 'var(--preview-blue)' },
    output: { label: t('outputTokens'), color: 'var(--preview-purple)' },
    spend: { label: t('charged'), color: 'var(--preview-green)' },
    records: { label: recordsLabel, color: 'var(--preview-amber)' },
  };

  if (metric === 'tokens') {
    return (
      <ChartContainer
        config={config}
        className="h-64 w-full aspect-auto"
        role="img"
        aria-label={title}
      >
        <BarChart data={data} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis
            height={30 * scale}
            dataKey="key"
            axisLine={false}
            tickLine={false}
            tickFormatter={formatTick}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            width={48 * scale}
            tickFormatter={(value: unknown) =>
              typeof value === 'number' ? compact.format(value) : ''
            }
          />
          <ChartTooltip content={<TeamTrendTooltip recordsLabel={recordsLabel} />} />
          <Bar
            dataKey="inputTokens"
            name={t('inputTokens')}
            stackId="tokens"
            fill="var(--color-input)"
            maxBarSize={36 * scale}
            isAnimationActive={false}
          />
          <Bar
            dataKey="outputTokens"
            name={t('outputTokens')}
            stackId="tokens"
            fill="var(--color-output)"
            radius={[4 * scale, 4 * scale, 0, 0]}
            maxBarSize={36 * scale}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartContainer>
    );
  }

  const isSpend = metric === 'spend';
  const dataKey = isSpend ? 'spendCredits' : 'records';
  const colorVar = isSpend ? 'var(--color-spend)' : 'var(--color-records)';
  const seriesName = isSpend ? t('charged') : recordsLabel;

  return (
    <ChartContainer
      config={config}
      className="h-64 w-full aspect-auto"
      role="img"
      aria-label={title}
    >
      <AreaChart data={data} accessibilityLayer>
        <CartesianGrid vertical={false} />
        <XAxis
          height={30 * scale}
          dataKey="key"
          axisLine={false}
          tickLine={false}
          tickFormatter={formatTick}
        />
        <YAxis
          axisLine={false}
          tickLine={false}
          width={48 * scale}
          tickFormatter={(value: unknown) =>
            typeof value === 'number' ? compact.format(value) : ''
          }
        />
        <ChartTooltip content={<TeamTrendTooltip recordsLabel={recordsLabel} />} />
        <Area
          dataKey={dataKey}
          name={seriesName}
          stroke={colorVar}
          fill={colorVar}
          fillOpacity={0.14}
          strokeWidth={2 * scale}
          dot={{ r: 3.5, fillOpacity: 1 }}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}

function TrendTokenShare({ summary }: { summary: TeamUsageWithRecording }) {
  const t = useTranslations('teams');
  const locale = useLocale();
  const totalTokens = totalTokensOf(summary);
  const percent = new Intl.NumberFormat(locale, pctOpts);
  const incomplete = summary.recording?.input === false || summary.recording?.output === false;
  const inputPct = incomplete
    ? '-'
    : percent.format(tokenShareBasisPoints(summary.input_tokens, totalTokens) / 10000);
  const outputPct = incomplete
    ? '-'
    : percent.format(tokenShareBasisPoints(summary.output_tokens, totalTokens) / 10000);
  return (
    <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2 rounded-full bg-[var(--preview-blue)]" aria-hidden="true" />
        {t('inputTokens')} ({inputPct})
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-2 rounded-full bg-[var(--preview-purple)]" aria-hidden="true" />
        {t('outputTokens')} ({outputPct})
      </span>
    </div>
  );
}

interface TrendChartRead {
  trend: TrendData | undefined;
  pending: boolean;
  error: AuthError | null;
  onRetry: () => void;
}

function TrendChartContent({
  trend,
  pending,
  error,
  onRetry,
  metric,
  recordsLabel,
  title,
}: TrendChartRead & { metric: TrendMetric; recordsLabel: string; title: string }) {
  const analyticsCore = useTranslations('analytics.core');
  const t = useTranslations('teams');
  if (error) return <TeamReadState error={error} pending={pending} onRefresh={onRetry} />;
  if (!trend)
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner aria-label={analyticsCore('loading')} />
      </div>
    );
  if (trend.series.length === 0)
    return (
      <div className="flex h-48 items-center justify-center rounded-xl border border-dashed bg-surface-subtle/60 px-4">
        <p className="text-sm text-muted-foreground" role="status">
          {t('noUsage')}
        </p>
      </div>
    );
  return (
    <TrendPlot
      data={buildChartData(trend)}
      granularity={trend.granularity}
      metric={metric}
      recordsLabel={recordsLabel}
      title={title}
    />
  );
}

export function TeamUsageTrendChart({
  recordsLabel: label,
  title: chartTitle,
  metricControl,
  ...read
}: TrendChartRead & {
  recordsLabel?: string;
  title?: string;
  metricControl?: { value: TrendMetric; onChange: (metric: TrendMetric) => void };
}) {
  const t = useTranslations('teams');
  const analytics = useTranslations('analytics');
  const analyticsCore = useTranslations('analytics.core');
  const [localMetric, setLocalMetric] = useState<TrendMetric>('tokens');
  const metric = metricControl?.value ?? localMetric;
  const selectMetric = metricControl?.onChange ?? setLocalMetric;
  const recordsLabel = label ?? t('records');
  const title = chartTitle ?? analytics('chart.title');
  const modes: { id: TrendMetric; label: string }[] = [
    { id: 'tokens', label: analyticsCore('chartTokens') },
    { id: 'spend', label: analyticsCore('chartSpend') },
    { id: 'records', label: recordsLabel },
  ];
  const { trend } = read;

  return (
    <Card className="space-y-4 p-5" role="region" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {trend && trend.series.length > 0 && metric === 'tokens' && (
            <TrendTokenShare summary={trend.summary} />
          )}
        </div>
        {!!trend?.series.length && (
          <div
            role="group"
            aria-label={title}
            className="inline-flex rounded-lg bg-secondary p-0.5"
          >
            {modes.map((item) => (
              <Button
                key={item.id}
                type="button"
                variant={metric === item.id ? 'default' : 'ghost'}
                aria-pressed={metric === item.id}
                onClick={() => selectMetric(item.id)}
                className="h-7 min-h-0 rounded-md px-2.5 py-1 text-xs"
              >
                {item.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <TrendChartContent {...read} metric={metric} recordsLabel={recordsLabel} title={title} />
    </Card>
  );
}
