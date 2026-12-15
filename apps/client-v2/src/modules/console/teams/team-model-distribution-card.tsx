'use client';

import { Pie, PieChart } from 'recharts';
import { Card } from '../../../components/ui/card';
import {
  ChartContainer,
  ChartTooltip,
  useChartScale,
  type ChartConfig,
} from '../../../components/ui/chart';
import { useTranslations } from '../../../lib/i18n';
import type { DateRangeSelection } from '../index';
import { getUsageReportHref } from '../routes';
import {
  BreakdownCardHeader,
  BreakdownTooltip,
  RankedUsageList,
  type RankedBreakdownRow,
} from './team-breakdown-charts';
import {
  compareUsageRows,
  shareBasisPoints,
  usageMetricOf,
  type TeamUsageMetrics,
  type TeamUsageWithRecording,
} from './team-usage-buckets';

const MODEL_PALETTE = [
  'var(--preview-blue)',
  'var(--preview-purple)',
  'var(--preview-green)',
  'var(--preview-amber)',
  'var(--chart-1)',
  'var(--chart-3)',
] as const;

export function TeamModelDistributionCard({
  usagePath,
  range,
  items,
  summary,
  metric = 'spend',
  recordsLabel,
}: {
  usagePath?: string;
  range?: DateRangeSelection;
  items: readonly (TeamUsageWithRecording & { model: string | null })[];
  summary: TeamUsageMetrics;
  metric?: 'spend' | 'records';
  recordsLabel?: string;
}) {
  const t = useTranslations('teams');
  const scale = useChartScale();
  const analytics = useTranslations('analytics');
  const usageHref =
    usagePath && range && getUsageReportHref(usagePath, range, { section: 'by-model' });
  const ranked: RankedBreakdownRow[] = items
    .toSorted((a, b) =>
      metric === 'spend'
        ? compareUsageRows(a, b)
        : Number(BigInt(b.record_count) - BigInt(a.record_count)),
    )
    .map((row, index) => ({
      ...row,
      id: row.model ?? '',
      label: row.model ?? t('memberActivity.modelUnknown'),
      color: index < 5 ? MODEL_PALETTE[index % MODEL_PALETTE.length] : 'var(--muted-foreground)',
      basisPoints: shareBasisPoints(row, summary, metric),
    }));
  const topRows = ranked.slice(0, 5);
  const pieData = ranked
    .filter((row) => usageMetricOf(row, metric) > 0n)
    .map((row) => ({
      name: row.label,
      value: Number(usageMetricOf(row, metric)) / (metric === 'spend' ? 10000 : 1),
      fill: row.color,
      original: row,
    }));
  const config: ChartConfig = Object.fromEntries(
    topRows.map((row, index) => [`model_${index}`, { label: row.label, color: row.color }]),
  );

  return (
    <Card className="overflow-hidden" role="region" aria-label={t('byModel')}>
      <BreakdownCardHeader title={t('byModel')} count={items.length} usageHref={usageHref} />
      {topRows.length === 0 ? (
        <p className="py-10 text-center text-xs text-muted-foreground">{t('empty')}</p>
      ) : (
        <div className="space-y-4 p-4">
          {pieData.length > 0 && (
            <ChartContainer
              config={config}
              className="h-44 w-full aspect-auto"
              role="img"
              aria-label={metric === 'records' ? t('byModel') : analytics('models.title')}
            >
              <PieChart>
                <ChartTooltip
                  content={<BreakdownTooltip metric={metric} recordsLabel={recordsLabel} />}
                />
                <Pie
                  data={pieData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={44 * scale}
                  outerRadius={70 * scale}
                  stroke="none"
                  isAnimationActive={false}
                />
              </PieChart>
            </ChartContainer>
          )}
          <RankedUsageList
            items={topRows}
            usageHref={usageHref}
            modelHref={
              usagePath && range
                ? (model) => getUsageReportHref(usagePath, range, { model, section: 'by-model' })
                : undefined
            }
            metric={metric}
            recordsLabel={recordsLabel}
            showDot
          />
        </div>
      )}
    </Card>
  );
}
