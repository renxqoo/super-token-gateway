'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { ButtonLink } from '../../../components/ui/button-link';
import { Card } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { LocalTime } from '../../../components/ui/local-time';
import { formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import {
  computePresetRange,
  ReconciliationDateControls,
  type DateRangeSelection,
  type ReconciliationDatePreset,
} from '../index';
import { getTeamConsoleHref, getUsageReportHref } from '../routes';
import { TeamModelDistributionCard } from './team-model-distribution-card';
import { TeamMemberActivityPanel } from './team-member-activity-panel';
import { TeamMemberComparisonCard } from './team-member-comparison-card';
import type { TeamData } from './team-contract';
import type { TeamActions } from './team-operation';
import { TeamPendingOperations } from './team-pending-operations';
import { useTeamQuery } from './team-query';
import { TeamCredit, TeamReadState } from './team-ui';
import { rangeToUsageTimestamps, tokenShareBasisPoints, totalTokensOf } from './team-usage-buckets';
import { TeamUsageTrendChart } from './team-usage-trend-chart';
import {
  TeamFundsPoolBar,
  TeamMemberAccountSummary,
  TeamWorkspaceShell,
  type TeamWorkspaceContext,
} from './team-workspace-shell';

const heroPrimaryButtonClass =
  'h-9 min-h-9 rounded-control border-transparent bg-white px-3.5 py-1.5 text-xs font-medium text-[#191919] hover:border-transparent hover:bg-neutral-200 focus-visible:bg-neutral-200';
const heroSecondaryButtonClass =
  'h-9 min-h-9 rounded-control border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-medium text-white hover:border-white/30 hover:bg-white/20 focus-visible:bg-white/20';
const pctOpts = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 } as const;

function unixToIso(unix: string) {
  return new Date(Number(unix) * 1000).toISOString();
}

function buildQuickActionLinks(teamId: string, context: TeamWorkspaceContext) {
  const { team, capabilities, leader } = context;
  const showBilling =
    capabilities.funding_history_read || capabilities.funding || capabilities.member_account_read;
  const showMembers =
    leader && team.status === 'active' && (capabilities.funding || capabilities.invitations);
  return {
    showMembers,
    showBilling,
    showKeys: capabilities.key_management,
    showUsage: leader && capabilities.usage,
    teamId,
  };
}

function OverviewHeroActions({
  teamId,
  context,
}: {
  teamId: string;
  context: TeamWorkspaceContext;
}) {
  const t = useTranslations('teams');
  const consoleT = useTranslations('console');
  const flags = buildQuickActionLinks(teamId, context);
  const links: { href: string; label: string }[] = [];
  if (flags.showMembers) {
    links.push({ href: getTeamConsoleHref(teamId, 'members'), label: consoleT('teamMembersNav') });
  }
  if (flags.showBilling) {
    links.push({ href: getTeamConsoleHref(teamId, 'billing'), label: consoleT('teamBillingNav') });
  }
  if (flags.showKeys) {
    links.push({ href: getTeamConsoleHref(teamId, 'keys'), label: t('keys') });
  }
  if (flags.showUsage) {
    links.push({ href: getTeamConsoleHref(teamId, 'usage'), label: t('viewUsage') });
  }
  if (links.length === 0) return null;
  return (
    <>
      {links.map((item, index) => (
        <ButtonLink
          key={item.href}
          variant={index === 0 ? 'default' : 'outline'}
          href={item.href}
          className={index === 0 ? heroPrimaryButtonClass : heroSecondaryButtonClass}
        >
          {item.label}
        </ButtonLink>
      ))}
    </>
  );
}

function OverviewBalances({ teamId, context }: { teamId: string; context: TeamWorkspaceContext }) {
  const actions = <OverviewHeroActions teamId={teamId} context={context} />;
  if (context.leader && context.capabilities.funding) {
    return <TeamFundsPoolBar teamId={teamId} variant="hero" actions={actions} />;
  }
  if (context.capabilities.member_account_read) {
    return (
      <TeamMemberAccountSummary
        account={context.account}
        variant="hero"
        teamName={context.team.name}
        actions={actions}
      />
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {context.leader && context.capabilities.usage && (
        <ButtonLink variant="outline" href={getTeamConsoleHref(teamId, 'usage')}>
          {context.team.name}
        </ButtonLink>
      )}
      {context.capabilities.key_management && (
        <ButtonLink variant="outline" href={getTeamConsoleHref(teamId, 'keys')}>
          {context.team.name}
        </ButtonLink>
      )}
    </div>
  );
}

export function TeamOverviewPage({
  teamId,
  now,
  actions,
}: {
  teamId: string;
  now: number;
  actions: TeamActions;
}) {
  return (
    <TeamWorkspaceShell teamId={teamId}>
      {(context) => (
        <div className="space-y-6">
          <TeamPendingOperations teamId={teamId} actions={actions} />
          <OverviewBalances teamId={teamId} context={context} />
          {context.team.role === 'team_member' && (
            <TeamMemberActivityPanel key={teamId} teamId={teamId} now={now} />
          )}
          {context.leader && context.capabilities.usage && (
            <OverviewUsageSection teamId={teamId} now={now} />
          )}
        </div>
      )}
    </TeamWorkspaceShell>
  );
}

function OverviewUsageKpis({ data }: { data: TeamData<'usage'> }) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, pctOpts);
  const { summary } = data;
  const totalTokens = totalTokensOf(summary);
  const inputBp = tokenShareBasisPoints(summary.input_tokens, totalTokens);
  const outputBp = tokenShareBasisPoints(summary.output_tokens, totalTokens);

  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <div className="rounded-2xl border bg-card p-4 shadow-card">
        <dt className="text-xs font-medium text-muted-foreground">{t('charged')}</dt>
        <dd className="mt-1.5 text-xl font-semibold tracking-[-0.02em] text-emerald-700 tabular-nums dark:text-emerald-400">
          <TeamCredit value={summary.charged_quota} />
        </dd>
        <dd className="mt-1 text-[11px] text-muted-foreground tabular-nums">
          {analyticsCore('usdEquivalent', {
            amount: formatMicroUsd(summary.charged_quota, locale),
          })}
        </dd>
      </div>
      <div className="rounded-2xl border bg-card p-4 shadow-card">
        <dt className="text-xs font-medium text-muted-foreground">{t('totalTokens')}</dt>
        <dd className="mt-1.5 text-xl font-bold tracking-[-0.02em] text-foreground tabular-nums">
          {count.format(totalTokens)}
        </dd>
        <dd className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          {totalTokens > 0n && (
            <>
              <span
                className="h-full bg-[var(--preview-blue)]"
                style={{ width: `${inputBp / 100}%` }}
              />
              <span
                className="h-full bg-[var(--preview-purple)]"
                style={{ width: `${outputBp / 100}%` }}
              />
            </>
          )}
        </dd>
      </div>
      <div className="rounded-2xl border bg-card p-4 shadow-card">
        <dt className="text-xs font-medium text-muted-foreground">{t('inputTokens')}</dt>
        <dd className="mt-1.5 text-xl font-semibold tracking-[-0.02em] text-preview-blue tabular-nums">
          {count.format(BigInt(summary.input_tokens))}
        </dd>
        <dd className="mt-1 text-[11px] text-muted-foreground tabular-nums">
          {t('share')}: {percent.format(inputBp / 10000)}
        </dd>
      </div>
      <div className="rounded-2xl border bg-card p-4 shadow-card">
        <dt className="text-xs font-medium text-muted-foreground">{t('outputTokens')}</dt>
        <dd className="mt-1.5 text-xl font-semibold tracking-[-0.02em] text-preview-purple tabular-nums">
          {count.format(BigInt(summary.output_tokens))}
        </dd>
        <dd className="mt-1 text-[11px] text-muted-foreground tabular-nums">
          {t('share')}: {percent.format(outputBp / 10000)}
        </dd>
      </div>
      <div className="rounded-2xl border bg-card p-4 shadow-card">
        <dt className="text-xs font-medium text-muted-foreground">{t('records')}</dt>
        <dd className="mt-1.5 text-xl font-semibold tracking-[-0.02em] text-foreground tabular-nums">
          {count.format(BigInt(summary.record_count))}
        </dd>
        <dd className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground tabular-nums">
          <span>
            {t('byModel')}: {count.format(data.by_model.length)}
          </span>
          <span>
            {t('byMember')}: {count.format(data.by_member.length)}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function useOverviewUsage(teamId: string, timestamps: { start: string; end: string }) {
  const usageQuery = useTeamQuery('usage', { teamId, ...timestamps });
  const canReadTrend =
    !usageQuery.error && !!usageQuery.data?.time_series && usageQuery.data.has_records;
  const trendQuery = useTeamQuery('usageTrend', { teamId, ...timestamps }, canReadTrend);
  const restrictedTrend =
    trendQuery.error?.kind === 'forbidden' ||
    trendQuery.error?.kind === 'unauthenticated' ||
    trendQuery.error?.kind === 'session-changed' ||
    trendQuery.error?.httpStatus === 409;
  const error = usageQuery.error ?? (restrictedTrend ? trendQuery.error : null);
  const data = error ? undefined : usageQuery.data;
  const trendData = trendQuery.error ? undefined : trendQuery.data;

  function refreshAll() {
    void usageQuery.refresh();
    if (canReadTrend) void trendQuery.refresh();
  }

  return { data, error, usageQuery, trendQuery, canReadTrend, trendData, refreshAll };
}

function OverviewUsageSection({ teamId, now }: { teamId: string; now: number }) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const [preset, setPreset] = useState<ReconciliationDatePreset>('7d');
  const [range, setRange] = useState<DateRangeSelection>(() =>
    computePresetRange('7d', 'local', now > 0 ? now * 1000 : Date.now()),
  );
  const timestamps = rangeToUsageTimestamps(range);
  const usagePath = getTeamConsoleHref(teamId, 'usage');
  const { data, error, usageQuery, trendQuery, canReadTrend, trendData, refreshAll } =
    useOverviewUsage(teamId, timestamps);

  return (
    <section className="space-y-4" aria-label={t('usage')}>
      <Card className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">{t('usage')}</h2>
            <p className="text-xs text-muted-foreground">{t('usageDescription')}</p>
            {data && (
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                <LocalTime timestamp={unixToIso(data.start_timestamp)} />
                <span aria-hidden="true">–</span>
                <LocalTime timestamp={unixToIso(data.end_timestamp)} />
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={usageQuery.isFetching}
              onClick={refreshAll}
              className="h-9 min-h-9 px-3 text-xs"
            >
              <Icon name="refresh" className="[&_svg]:size-3.5" />
              {analyticsCore('refresh')}
            </Button>
            <ButtonLink
              variant="outline"
              href={getUsageReportHref(usagePath, range)}
              className="h-9 min-h-9 px-3 text-xs"
            >
              {t('viewUsage')}
            </ButtonLink>
          </div>
        </div>
        <ReconciliationDateControls
          preset={preset}
          range={range}
          disabled={usageQuery.isFetching}
          onPresetChange={(nextPreset, nextRange) => {
            setPreset(nextPreset);
            setRange(nextRange);
          }}
          onRangeChange={setRange}
        />
      </Card>

      {!data ? (
        <TeamReadState error={error} pending={usageQuery.isFetching} onRefresh={refreshAll} />
      ) : (
        <>
          <OverviewUsageKpis data={data} />
          {canReadTrend && (
            <TeamUsageTrendChart
              trend={trendData}
              pending={trendQuery.isFetching}
              error={trendQuery.error}
              onRetry={() => void trendQuery.refresh()}
            />
          )}
          <div className="grid gap-4 xl:grid-cols-2">
            <TeamModelDistributionCard
              usagePath={usagePath}
              range={range}
              items={data.by_model}
              summary={data.summary}
            />
            <TeamMemberComparisonCard
              usageHref={getUsageReportHref(usagePath, range, { section: 'by-member' })}
              items={data.by_member}
              summary={data.summary}
            />
          </div>
        </>
      )}
    </section>
  );
}
