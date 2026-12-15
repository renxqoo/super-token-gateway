'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { computePresetRange } from '../index';
import { TeamMemberRequestTable } from './team-member-request-table';
import { TeamModelDistributionCard } from './team-model-distribution-card';
import type { TeamData } from './team-contract';
import {
  summarizeMemberRequests,
  type MemberRequest,
  type MemberRequestOutcome,
} from './team-member-activity';
import { useTeamQuery } from './team-query';
import { TeamCredit, TeamPagination, TeamReadState, TeamStatusMessage } from './team-ui';
import { rangeToUsageTimestamps, totalTokensOf } from './team-usage-buckets';
import { TeamUsageTrendChart, type TrendMetric } from './team-usage-trend-chart';

const periods = [
  { value: '7d', label: 'preset7d' },
  { value: '30d', label: 'preset30d' },
] as const;
type Period = (typeof periods)[number]['value'];

const outcomeColors = {
  completed: 'bg-emerald-500',
  pending: 'bg-amber-500',
  unsuccessful: 'bg-rose-500',
} as const;
const outcomes = ['completed', 'pending', 'unsuccessful'] as const;

function ActivityMetric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border bg-card p-3.5 shadow-card sm:p-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold break-words tabular-nums">{value}</dd>
    </div>
  );
}

function RequestOutcomes({
  counts,
  total,
}: {
  counts: Record<MemberRequestOutcome, number>;
  total: number;
}) {
  const t = useTranslations('teams.memberActivity');
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  return (
    <Card className="space-y-3 p-4 sm:p-5" role="region" aria-label={t('outcomes')}>
      <h3 className="text-sm font-semibold">{t('outcomes')}</h3>
      <div
        className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-secondary"
        aria-hidden="true"
      >
        {outcomes.map((outcome) =>
          counts[outcome] ? (
            <span
              key={outcome}
              className={outcomeColors[outcome]}
              style={{ flex: counts[outcome] / total }}
            />
          ) : null,
        )}
      </div>
      <dl className="grid gap-2 sm:grid-cols-3">
        {outcomes.map((outcome) => (
          <div key={outcome} className="flex items-center justify-between gap-2 text-xs">
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className={`size-2 shrink-0 rounded-full ${outcomeColors[outcome]}`}
                aria-hidden="true"
              />
              {t(outcome)}
            </dt>
            <dd className="font-semibold tabular-nums">{number.format(counts[outcome])}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function RecentMemberRequests({
  requests,
  requestedPage,
  onPageChange,
}: {
  requests: readonly MemberRequest[];
  requestedPage: number;
  onPageChange: (page: number) => void;
}) {
  const t = useTranslations('teams');
  const pageSize = 8;
  const page = Math.min(requestedPage, Math.ceil(requests.length / pageSize));
  return (
    <Card className="min-w-0 overflow-hidden" role="region" aria-label={t('memberActivity.recent')}>
      <h3 className="px-4 py-3.5 text-sm font-semibold sm:px-5">{t('memberActivity.recent')}</h3>
      <TeamMemberRequestTable requests={requests.slice((page - 1) * pageSize, page * pageSize)} />
      {requests.length > pageSize && (
        <div className="px-4 pb-3 sm:px-5">
          <TeamPagination
            page={page}
            hasMore={page * pageSize < requests.length}
            onChange={onPageChange}
          />
        </div>
      )}
    </Card>
  );
}

function MemberActivityData({
  data,
  onRefresh,
  trendMetric,
  onTrendMetricChange,
  recentPage,
  onRecentPageChange,
}: {
  data: TeamData<'memberRequests'>;
  onRefresh: () => void;
  trendMetric: TrendMetric;
  onTrendMetricChange: (metric: TrendMetric) => void;
  recentPage: number;
  onRecentPageChange: (page: number) => void;
}) {
  const t = useTranslations('teams');
  const number = new Intl.NumberFormat(useLocale());
  const activity = summarizeMemberRequests(data);
  const { summary } = activity;
  return (
    <>
      {data.has_more && (
        <TeamStatusMessage>
          {t('memberActivity.limited', { count: number.format(data.items.length) })}
        </TeamStatusMessage>
      )}
      <dl className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <ActivityMetric
          label={t('memberActivity.requests')}
          value={number.format(data.items.length)}
        />
        <ActivityMetric
          label={t('memberActivity.recordedCharge')}
          value={summary.recording.charge ? <TeamCredit value={summary.charged_quota} /> : '-'}
        />
        <ActivityMetric
          label={t('memberActivity.recordedTokens')}
          value={
            summary.recording.input && summary.recording.output
              ? number.format(totalTokensOf(summary))
              : '-'
          }
        />
        <ActivityMetric
          label={t('memberActivity.models')}
          value={number.format(activity.modelCount)}
        />
      </dl>
      {data.items.length === 0 ? (
        <TeamStatusMessage>{t('noUsage')}</TeamStatusMessage>
      ) : (
        <>
          <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
            <div className="grid min-w-0 gap-3">
              <TeamUsageTrendChart
                trend={{
                  start_timestamp: data.start_timestamp,
                  end_timestamp: data.end_timestamp,
                  granularity: 'local-day',
                  summary,
                  series: activity.series,
                }}
                recordsLabel={t('memberActivity.requests')}
                title={t('memberActivity.trend')}
                metricControl={{ value: trendMetric, onChange: onTrendMetricChange }}
                pending={false}
                error={null}
                onRetry={onRefresh}
              />
              <RequestOutcomes counts={activity.outcomes} total={data.items.length} />
            </div>
            <TeamModelDistributionCard
              items={activity.byModel}
              summary={summary}
              metric="records"
              recordsLabel={t('memberActivity.requests')}
            />
          </div>
          <RecentMemberRequests
            requests={data.items}
            requestedPage={recentPage}
            onPageChange={onRecentPageChange}
          />
        </>
      )}
    </>
  );
}

export function TeamMemberActivityPanel({ teamId, now }: { teamId: string; now: number }) {
  const t = useTranslations('teams.memberActivity');
  const core = useTranslations('analytics.core');
  const [selection, setSelection] = useState(() => ({
    period: '7d' as Period,
    range: computePresetRange('7d', 'local', now > 0 ? now * 1000 : Date.now()),
  }));
  const [trendMetric, setTrendMetric] = useState<TrendMetric>('records');
  const [recentPage, setRecentPage] = useState(1);
  const { start, end } = rangeToUsageTimestamps(selection.range);
  const query = useTeamQuery('memberRequests', { teamId, start, end });
  const data = query.error ? undefined : query.data;
  function selectPeriod(period: Period) {
    const range = computePresetRange(period, 'local');
    const timestamps = rangeToUsageTimestamps(range);
    if (timestamps.start === start && timestamps.end === end) {
      void query.refresh();
    } else {
      if (period !== selection.period) setRecentPage(1);
      setSelection({ period, range });
    }
  }
  return (
    <section className="grid min-w-0 gap-3.5" aria-label={t('title')}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <h2 className="text-base font-semibold">{t('title')}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex gap-0.5 rounded-lg bg-secondary p-0.5"
            role="group"
            aria-label={t('title')}
          >
            {periods.map((period) => (
              <Button
                key={period.value}
                type="button"
                variant={selection.period === period.value ? 'default' : 'ghost'}
                aria-pressed={selection.period === period.value}
                className="h-8 min-h-8 px-2.5 text-xs"
                onClick={() => selectPeriod(period.value)}
              >
                {core(period.label)}
              </Button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-9 min-h-9 px-3 text-xs"
            disabled={query.isFetching}
            onClick={() => selectPeriod(selection.period)}
          >
            <Icon name="refresh" className="[&_svg]:size-3.5" />
            {core('refresh')}
          </Button>
        </div>
      </div>
      {data ? (
        <MemberActivityData
          data={data}
          onRefresh={() => selectPeriod(selection.period)}
          trendMetric={trendMetric}
          onTrendMetricChange={setTrendMetric}
          recentPage={recentPage}
          onRecentPageChange={setRecentPage}
        />
      ) : (
        <TeamReadState
          error={query.error}
          pending={query.isFetching}
          onRefresh={() => void query.refresh()}
        />
      )}
    </section>
  );
}
