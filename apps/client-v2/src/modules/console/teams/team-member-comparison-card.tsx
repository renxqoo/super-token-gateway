'use client';

import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import {
  ChartContainer,
  ChartTooltip,
  useChartScale,
  type ChartConfig,
} from '../../../components/ui/chart';
import { useLocale, useTranslations } from '../../../lib/i18n';
import {
  BreakdownCardHeader,
  BreakdownTooltip,
  RankedUsageList,
  type RankedBreakdownRow,
} from './team-breakdown-charts';
import type { TeamData } from './team-contract';
import {
  shareBasisPoints,
  shortMemberLabel,
  usageMetricOf,
  type TeamUsageMetric,
  type TeamUsageMetrics,
} from './team-usage-buckets';

export function TeamMemberComparisonCard({
  usageHref,
  items,
  summary,
}: {
  usageHref: string;
  items: TeamData<'usage'>['by_member'];
  summary: TeamUsageMetrics;
}) {
  const t = useTranslations('teams');
  const scale = useChartScale();
  const locale = useLocale();
  const [metric, setMetric] = useState<TeamUsageMetric>('tokens');
  const compact = new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const topRows: RankedBreakdownRow[] = items
    .toSorted((left, right) => {
      const a = usageMetricOf(left, metric);
      const b = usageMetricOf(right, metric);
      if (a === b) return left.member_id.localeCompare(right.member_id);
      return a > b ? -1 : 1;
    })
    .slice(0, 5)
    .map((row) => ({
      ...row,
      id: row.member_id,
      label: row.display_name ?? row.member_id,
      color: 'var(--primary)',
      basisPoints: shareBasisPoints(row, summary, metric),
    }));
  const chartData = topRows.map((row) => ({
    name: row.label === row.id ? shortMemberLabel(row.id) : row.label,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    spendCredits: Number(BigInt(row.charged_quota)) / 10000,
    original: row,
  }));
  const config: ChartConfig = {
    input: { label: t('inputTokens'), color: 'var(--preview-blue)' },
    output: { label: t('outputTokens'), color: 'var(--preview-purple)' },
    spend: { label: t('charged'), color: 'var(--preview-green)' },
  };
  const chartHeight = Math.max(140, chartData.length * 36 + 24);
  const axis = { axisLine: false, tickLine: false };
  const bar = { barSize: 18 * scale, isAnimationActive: false };
  const toggleControls = topRows.length > 0 && (
    <div
      role="group"
      aria-label={t('byMember')}
      className="inline-flex rounded-lg bg-secondary p-0.5"
    >
      {(['tokens', 'spend'] as const).map((mode) => (
        <Button
          key={mode}
          type="button"
          variant={metric === mode ? 'default' : 'ghost'}
          aria-pressed={metric === mode}
          onClick={() => setMetric(mode)}
          className="h-6 min-h-0 rounded-md px-2 py-0.5 text-[11px]"
        >
          {t(mode === 'tokens' ? 'totalTokens' : 'charged')}
        </Button>
      ))}
    </div>
  );

  return (
    <Card className="overflow-hidden" role="region" aria-label={t('byMember')}>
      <BreakdownCardHeader
        title={t('byMember')}
        count={items.length}
        usageHref={usageHref}
        controls={toggleControls}
      />
      {topRows.length === 0 ? (
        <p className="py-10 text-center text-xs text-muted-foreground">{t('empty')}</p>
      ) : (
        <div className="space-y-4 p-4">
          <ChartContainer
            config={config}
            className="w-full aspect-auto"
            style={{ height: chartHeight * scale }}
            role="img"
            aria-label={t('byMember')}
          >
            <BarChart data={chartData} layout="vertical" accessibilityLayer>
              <CartesianGrid horizontal={false} />
              <XAxis
                type="number"
                height={30 * scale}
                {...axis}
                tickFormatter={(value: unknown) =>
                  typeof value === 'number' ? compact.format(value) : ''
                }
              />
              <YAxis type="category" dataKey="name" width={80 * scale} {...axis} />
              <ChartTooltip content={<BreakdownTooltip mono metric={metric} />} />
              {metric === 'tokens' ? (
                <>
                  <Bar
                    dataKey="inputTokens"
                    name={t('inputTokens')}
                    stackId="memberTokens"
                    fill="var(--color-input)"
                    {...bar}
                  />
                  <Bar
                    dataKey="outputTokens"
                    name={t('outputTokens')}
                    stackId="memberTokens"
                    fill="var(--color-output)"
                    radius={[0, 4 * scale, 4 * scale, 0]}
                    {...bar}
                  />
                </>
              ) : (
                <Bar
                  dataKey="spendCredits"
                  name={t('charged')}
                  fill="var(--color-spend)"
                  radius={[0, 4 * scale, 4 * scale, 0]}
                  {...bar}
                />
              )}
            </BarChart>
          </ChartContainer>
          {metric === 'tokens' && (
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-[var(--preview-blue)]" aria-hidden="true" />
                {t('inputTokens')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full bg-[var(--preview-purple)]"
                  aria-hidden="true"
                />
                {t('outputTokens')}
              </span>
            </div>
          )}
          <RankedUsageList items={topRows} usageHref={usageHref} mono metric={metric} />
        </div>
      )}
    </Card>
  );
}
