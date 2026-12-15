'use client';

import { useId, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Card } from '../../../components/ui/card';
import {
  ChartContainer,
  ChartTooltip,
  useChartScale,
  type ChartConfig,
} from '../../../components/ui/chart';
import { LocalTime } from '../../../components/ui/local-time';
import { cn } from '../../../lib/cn';
import { isDecimalInteger } from '../../../lib/credits';
import { useLocale, useLocalDateTime, useTranslations } from '../../../lib/i18n';
import { isRecord } from '../../../lib/validation';
import type { AuthResult } from '../../auth';
import { useConsolePageMessages, ConsoleResourceError, CreditAmount } from '../index';
import { chartColors } from './chart-colors';
import type { UsageBucket, UsageTrend } from './core-analytics-contract';
import { buildTrendData, isDateLabel } from './trend-chart-data';

type TrendMetric = 'tokens' | 'spend';

function TooltipMetricDetails({
  point,
  metric,
  tone,
}: {
  point: Record<string, unknown>;
  metric: TrendMetric;
  tone: 'light' | 'dark';
}) {
  const t = useTranslations('analytics.core');
  const locale = useLocale();
  const valueTone =
    tone === 'dark' ? 'text-sky-300 dark:text-primary-foreground' : 'text-brand-secondary';
  const mutedTone =
    tone === 'dark' ? 'text-white/75 dark:text-primary-foreground/75' : 'text-on-surface-variant';
  if (metric === 'spend') {
    if (!isDecimalInteger(point.chargeMicro, true)) return null;
    return (
      <>
        <p className={cn('mt-1 font-semibold', valueTone)}>
          {t('charge')}: <CreditAmount micro={point.chargeMicro} />
        </p>
        {isDecimalInteger(point.requests) && (
          <p className={cn('mt-0.5', mutedTone)}>
            {t('requests')}: {new Intl.NumberFormat(locale).format(BigInt(point.requests))}
          </p>
        )}
      </>
    );
  }
  if (!isDecimalInteger(point.tokens)) return null;
  return (
    <p className={cn('mt-1 font-semibold', valueTone)}>
      {t('tokens')}: {new Intl.NumberFormat(locale).format(BigInt(point.tokens))}
    </p>
  );
}

function TrendTooltip({
  active,
  payload,
  label,
  metric,
  tone = 'light',
}: {
  active?: boolean;
  payload?: readonly { payload?: unknown }[];
  label?: unknown;
  metric: TrendMetric;
  tone?: 'light' | 'dark';
}) {
  const row = payload?.[0]?.payload;
  if (!active || !isRecord(row)) return null;
  const point = row.original;
  const boxClass =
    tone === 'dark'
      ? 'ambient-shadow rounded-xl bg-inverse-surface px-3.5 py-2 text-[11px] font-mono-tabular text-surface-lowest'
      : 'ambient-card rounded-xl bg-card px-3 py-2 text-[11px] font-mono-tabular text-foreground';
  const interval = isDateLabel(label) && (
    <p className="flex flex-wrap gap-1 font-semibold">
      <LocalTime timestamp={label} precision="minute" />
      {isDateLabel(row.end) && (
        <>
          <span aria-hidden="true">–</span>
          <LocalTime timestamp={row.end} precision="minute" />
        </>
      )}
    </p>
  );
  if (!isRecord(point)) {
    return (
      <div className={boxClass}>
        {interval}
        <p
          className={cn(
            'mt-1',
            tone === 'dark'
              ? 'text-white/70 dark:text-primary-foreground/70'
              : 'text-on-surface-variant',
          )}
        >
          -
        </p>
      </div>
    );
  }
  return (
    <div className={boxClass}>
      {interval}
      <TooltipMetricDetails point={point} metric={metric} tone={tone} />
    </div>
  );
}

function MetricModeToggle({
  activeMetric,
  variant,
  onSelect,
}: {
  activeMetric: TrendMetric;
  variant: 'area' | 'bar';
  onSelect: (mode: TrendMetric) => void;
}) {
  const t = useTranslations('analytics.core');
  const activeClass =
    variant === 'bar'
      ? 'bg-inverse-surface text-surface-lowest font-semibold'
      : 'bg-card text-brand-secondary font-semibold shadow-xs';
  return (
    <div
      role="group"
      aria-label={`${t('chartTokens')} / ${t('chartSpend')}`}
      className="inline-flex items-center rounded-xl bg-surface-low p-1"
    >
      {(['tokens', 'spend'] as const).map((mode) => {
        const selected = activeMetric === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(mode)}
            className={cn(
              'min-h-8 rounded-lg px-3 py-1 text-xs transition-colors',
              selected ? activeClass : 'font-medium text-on-surface-variant hover:text-foreground',
            )}
          >
            {t(mode === 'tokens' ? 'chartTokens' : 'chartSpend')}
          </button>
        );
      })}
    </div>
  );
}

function TrendCardHeader({
  heading,
  range,
  hasSeries,
  hasSpend,
  activeMetric,
  variant,
  onSelect,
}: {
  heading: string;
  range: UsageTrend['range'];
  hasSeries: boolean;
  hasSpend: boolean;
  activeMetric: TrendMetric;
  variant: 'area' | 'bar';
  onSelect: (metric: TrendMetric) => void;
}) {
  const t = useTranslations('analytics.core');
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-heading text-base font-semibold tracking-tight text-foreground">
            {heading}
          </h2>
          {range && (
            <p className="mt-0.5 flex flex-wrap gap-1.5 text-xs text-on-surface-variant">
              <LocalTime timestamp={range.from} precision="minute" />
              <span aria-hidden="true">–</span>
              <LocalTime timestamp={range.to} precision="minute" />
            </p>
          )}
        </div>
        {hasSpend && (
          <MetricModeToggle activeMetric={activeMetric} variant={variant} onSelect={onSelect} />
        )}
      </div>
      {hasSeries && (
        <div className="mb-3 flex items-center gap-4 text-xs text-on-surface-variant">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-brand-secondary" aria-hidden="true" />
            <span>{activeMetric === 'spend' ? t('charge') : t('tokens')}</span>
          </span>
        </div>
      )}
    </div>
  );
}

export function CoreUsageTrend({
  trend,
  onRetry,
  variant = 'area',
  defaultMetric = 'tokens',
}: {
  trend: AuthResult<UsageTrend>;
  onRetry: () => void;
  variant?: 'area' | 'bar';
  defaultMetric?: TrendMetric;
}) {
  const t = useTranslations('analytics.core');
  const copy = useConsolePageMessages();
  const [metric, setMetric] = useState<TrendMetric>(defaultMetric);
  const hasSeries = trend.ok && trend.data.series.length > 0;
  const hasSpend =
    hasSeries && trend.data.series.every((bucket) => isDecimalInteger(bucket.chargeMicro, true));
  const activeMetric: TrendMetric = hasSpend ? metric : 'tokens';

  let chart;
  if (!trend.ok) {
    chart = <ConsoleResourceError error={trend.error} onRetry={onRetry} />;
  } else if (!hasSeries) {
    chart = (
      <p className="py-12 text-center text-sm text-muted-foreground" role="status">
        {trend.data.range ? t('empty') : t('unavailable')}
      </p>
    );
  } else {
    chart = (
      <TrendChart
        series={trend.data.series}
        range={trend.data.range}
        metric={activeMetric}
        variant={variant}
      />
    );
  }
  const heading = copy.overview.activityTitle;
  return (
    <Card
      className="flex flex-col justify-between rounded-2xl border border-border p-4 shadow-xs sm:p-5"
      role="region"
      aria-label={t('trend')}
    >
      <TrendCardHeader
        heading={heading}
        range={trend.ok ? trend.data.range : null}
        hasSeries={hasSeries}
        hasSpend={hasSpend}
        activeMetric={activeMetric}
        variant={variant}
        onSelect={setMetric}
      />
      {chart}
    </Card>
  );
}

function TrendChart({
  series,
  range,
  metric,
  variant,
}: {
  series: UsageBucket[];
  range: UsageTrend['range'];
  metric: TrendMetric;
  variant: 'area' | 'bar';
}) {
  const t = useTranslations('analytics.core');
  const formatDate = useLocalDateTime();
  const gradientId = useId();
  const scale = useChartScale();
  const config: ChartConfig =
    metric === 'spend'
      ? { spend: { label: t('charge'), color: chartColors.spend } }
      : { tokens: { label: t('tokens'), color: chartColors.input } };
  const data = buildTrendData(series, range);
  const seenLabels = new Set<string>();
  const ticks = data
    .map((point) => point.date)
    .filter((date) => {
      if (!isDateLabel(date)) return false;
      const label = formatDate(date, { month: 'short', day: 'numeric' }) ?? '';
      if (!label || seenLabels.has(label)) return false;
      seenLabels.add(label);
      return true;
    });

  const axisTick = { fontSize: 11 * scale, fill: 'var(--on-surface-variant)' };
  const formatTick = (value: unknown) =>
    isDateLabel(value) ? (formatDate(value, { month: 'short', day: 'numeric' }) ?? '') : '';

  if (variant === 'bar') {
    return (
      <ChartContainer
        config={config}
        className="mt-2 h-48 w-full aspect-auto"
        role="img"
        aria-label={t('trend')}
      >
        <BarChart data={data} accessibilityLayer>
          <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="var(--surface-container)" />
          <XAxis
            dataKey="date"
            ticks={ticks}
            axisLine={false}
            tickLine={false}
            minTickGap={24 * scale}
            height={30 * scale}
            tick={axisTick}
            tickFormatter={formatTick}
          />
          <YAxis axisLine={false} tickLine={false} width={42 * scale} tick={axisTick} />
          <ChartTooltip content={<TrendTooltip metric={metric} tone="dark" />} />
          <Bar
            dataKey={metric}
            name={metric === 'spend' ? t('charge') : t('tokens')}
            fill={`var(--color-${metric})`}
            radius={[6 * scale, 6 * scale, 0, 0]}
            maxBarSize={24 * scale}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartContainer>
    );
  }

  return (
    <ChartContainer
      config={config}
      className="mt-1 h-48 w-full aspect-auto"
      role="img"
      aria-label={t('trend')}
    >
      <AreaChart data={data} accessibilityLayer>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={`var(--color-${metric})`} stopOpacity={0.22} />
            <stop offset="100%" stopColor={`var(--color-${metric})`} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="var(--surface-container)" />
        <XAxis
          dataKey="date"
          ticks={ticks}
          axisLine={false}
          tickLine={false}
          minTickGap={24 * scale}
          height={30 * scale}
          tick={axisTick}
          tickFormatter={formatTick}
        />
        <YAxis axisLine={false} tickLine={false} width={42 * scale} tick={axisTick} />
        <ChartTooltip content={<TrendTooltip metric={metric} tone="light" />} />
        <Area
          type="monotone"
          dataKey={metric}
          name={metric === 'spend' ? t('charge') : t('tokens')}
          stroke={`var(--color-${metric})`}
          fill={`url(#${gradientId})`}
          strokeWidth={2.5 * scale}
          dot={{
            r: (data.length <= 10 ? 3.5 : 1.5) * scale,
            fill: 'var(--card)',
            stroke: 'var(--brand-secondary)',
            strokeWidth: 2 * scale,
          }}
          activeDot={{
            r: 4.5 * scale,
            fill: `var(--color-${metric})`,
            stroke: '#ffffff',
            strokeWidth: 2 * scale,
          }}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}
