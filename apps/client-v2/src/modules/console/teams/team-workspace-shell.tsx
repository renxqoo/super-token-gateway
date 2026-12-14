'use client';

import type { ReactNode } from 'react';
import { Badge } from '../../../components/ui/badge';
import { Card } from '../../../components/ui/card';
import { Icon } from '../../../components/ui/icon';
import { cn } from '../../../lib/cn';
import { formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import type { TeamData, TeamWorkspace } from './team-contract';
import { shortTeamId } from './team-navigation';
import { useTeamQuery, useTeamWorkspace } from './team-query';
import { TeamCredit, TeamReadState, TeamStatusMessage, TeamUnavailable } from './team-ui';
import { quotaDistribution } from './team-usage-buckets';

export interface TeamWorkspaceContext {
  team: TeamWorkspace;
  capabilities: TeamData<'capabilities'>;
  account: ReturnType<typeof useTeamQuery<'account'>>;
  leader: boolean;
  memberActive: boolean;
  canAct: boolean;
}

function teamStatusBadgeTone(status: TeamWorkspace['status']) {
  if (status === 'suspended' || status === 'suspending') {
    return 'border-amber-600/25 bg-amber-500/10 text-warning';
  }
  if (status === 'draft') {
    return 'border-slate-500/25 bg-slate-500/10 text-muted-foreground';
  }
  return 'border-emerald-600/25 bg-emerald-500/10 text-success';
}

function TeamAmberNotice({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex items-start gap-2.5 rounded-xl border border-amber-300/70 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <Icon name="alert-triangle" className="mt-0.5 shrink-0 [&_svg]:size-4" />
      <span>{children}</span>
    </div>
  );
}

export function TeamWorkspaceShell({
  teamId,
  renderHeaderActions,
  children,
}: {
  teamId: string;
  renderHeaderActions?: (context: TeamWorkspaceContext) => ReactNode;
  children: (context: TeamWorkspaceContext) => ReactNode;
}) {
  const t = useTranslations('teams');
  const { team, capabilities, enabled, account, error, pending, refresh } =
    useTeamWorkspace(teamId);

  if (capabilities && !enabled) return <TeamUnavailable />;
  if (!team || !capabilities)
    return <TeamReadState error={error} pending={pending} onRefresh={() => void refresh()} />;

  const memberActive =
    !capabilities.member_account_read || (!account.error && account.data?.status === 'active');
  const leader = team.role === 'team_leader' && memberActive;
  const canAct = team.status === 'active' && memberActive;
  const context = { team, capabilities, account, leader, memberActive, canAct };

  return (
    <div className="min-w-0 space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <h1 className="min-w-0 text-[28px] leading-9 font-[550] tracking-[-1px] max-md:text-2xl wrap-anywhere">
              <bdi>{team.name}</bdi>
            </h1>
            <Badge
              className={cn(
                'shrink-0 gap-1.5 rounded-full border px-2.5 font-medium',
                teamStatusBadgeTone(team.status),
              )}
            >
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
              {t(team.status === 'draft' ? 'notProvisioned' : team.status)}
            </Badge>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t(team.role)}</span>
            <span aria-hidden="true">·</span>
            <bdi className="font-mono break-all">{team.team_id}</bdi>
          </p>
        </div>
        <div className="ms-auto empty:hidden">{renderHeaderActions?.(context)}</div>
      </header>
      {team.status === 'draft' && <TeamAmberNotice>{t('teamAwaitingProvision')}</TeamAmberNotice>}
      {(team.status === 'suspended' || team.status === 'suspending') && (
        <TeamAmberNotice>{t('frozenReadOnly')}</TeamAmberNotice>
      )}
      {children(context)}
    </div>
  );
}

function HeroMetric({ label, quota }: { label: string; quota: string | null }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-white/70">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">
        <TeamCredit value={quota} />
      </p>
    </div>
  );
}

function HeroQuotaBar({
  items,
}: {
  items: readonly { key: string; label: string; micro: string | null; barClass: string }[];
}) {
  const locale = useLocale();
  const { total, segments } = quotaDistribution(items);
  if (total <= 0n) return null;
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return (
    <div className="space-y-2 border-t border-white/10 pt-4">
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/15">
        {segments.map((segment, index) =>
          segment.basisPoints > 0 ? (
            <div
              key={segment.key}
              className={cn('h-full transition-[width]', items[index].barClass)}
              style={{ width: `${segment.basisPoints / 100}%` }}
            />
          ) : null,
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-white/75 tabular-nums">
        {segments.map((segment, index) => (
          <span key={segment.key} className="inline-flex items-center gap-1.5">
            <span className={cn('size-2 rounded-full', items[index].barClass)} aria-hidden="true" />
            <span>{items[index].label}</span>
            <span className="font-medium text-white">
              {percent.format(segment.basisPoints / 10000)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

function CreditCard({ label, quota }: { label: string; quota: string | null }) {
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  return (
    <Card className="p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-medium tabular-nums">
        <TeamCredit value={quota} />
      </dd>
      {quota !== null && (
        <dd className="mt-0.5 text-xs text-muted-foreground tabular-nums">
          {analyticsCore('usdEquivalent', { amount: formatMicroUsd(quota, locale) })}
        </dd>
      )}
    </Card>
  );
}

export function TeamMemberAccountSummary({
  account,
  variant = 'cards',
  teamName,
  actions,
}: {
  account: ReturnType<typeof useTeamQuery<'account'>>;
  variant?: 'hero' | 'cards';
  teamName?: string;
  actions?: ReactNode;
}) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  const member = account.error ? undefined : account.data;
  if (!member)
    return (
      <TeamReadState
        error={account.error}
        pending={account.isFetching}
        onRefresh={() => void account.refresh()}
      />
    );
  if (!member.account_provisioned)
    return <TeamStatusMessage>{t('notProvisioned')}</TeamStatusMessage>;

  const heldQuota = member.held_quota ?? null;
  const heldLabel = analyticsCore('billingStates.reserved');
  const helpMessage = member.role === 'team_member' && member.available_quota === '0' && (
    <p className="text-sm text-muted-foreground">{t('teamBalanceHelp')}</p>
  );

  if (variant === 'hero') {
    return (
      <div className="space-y-3">
        <div className="space-y-3 rounded-2xl bg-gradient-to-br from-[#1b1b1e] to-[#26262a] dark:from-card dark:to-surface-container p-4 text-white shadow-card sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3.5">
            <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
              <div className="min-w-0">
                <p className="text-xs text-white/70">
                  {teamName ? `${t('available')} · ${teamName}` : t('available')}
                </p>
                <p className="mt-1 text-2xl leading-tight font-bold tracking-[-0.03em] tabular-nums">
                  <TeamCredit value={member.available_quota} />
                </p>
                {member.available_quota !== null && (
                  <p className="mt-1 text-xs text-white/70 tabular-nums">
                    {analyticsCore('usdEquivalent', {
                      amount: formatMicroUsd(member.available_quota, locale),
                    })}
                  </p>
                )}
              </div>
              <HeroMetric label={t('used')} quota={member.used_quota} />
              {heldQuota !== null && <HeroMetric label={heldLabel} quota={heldQuota} />}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          </div>
          <HeroQuotaBar
            items={[
              {
                key: 'used',
                label: t('used'),
                micro: member.used_quota,
                barClass: 'bg-emerald-400',
              },
              ...(heldQuota === null
                ? []
                : [{ key: 'held', label: heldLabel, micro: heldQuota, barClass: 'bg-amber-400' }]),
              {
                key: 'available',
                label: t('available'),
                micro: member.available_quota,
                barClass: 'bg-sky-400',
              },
            ]}
          />
        </div>
        {helpMessage}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <CreditCard label={t('available')} quota={member.available_quota} />
        <CreditCard label={t('used')} quota={member.used_quota} />
        {heldQuota !== null && <CreditCard label={heldLabel} quota={heldQuota} />}
        <Card className="p-4">
          <dt className="text-sm text-muted-foreground">{t('status')}</dt>
          <dd className="mt-1 text-xl font-medium">{t(member.status)}</dd>
        </Card>
        <Card className="p-4">
          <dt className="text-sm text-muted-foreground">{t('memberId')}</dt>
          <dd className="mt-1 text-xl font-medium">
            <bdi className="block break-all font-mono text-sm">{member.member_id}</bdi>
          </dd>
        </Card>
      </dl>
      {helpMessage}
    </div>
  );
}

export function TeamFundsPoolBar({
  teamId,
  variant = 'cards',
  actions,
}: {
  teamId: string;
  variant?: 'hero' | 'cards';
  actions?: ReactNode;
}) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  const funds = useTeamQuery('funds', { teamId });
  const data = funds.error ? undefined : funds.data;
  if (!data)
    return (
      <TeamReadState
        error={funds.error}
        pending={funds.isFetching}
        onRefresh={() => void funds.refresh()}
      />
    );

  if (variant === 'hero') {
    return (
      <div className="space-y-4 rounded-2xl bg-gradient-to-br from-[#1b1b1e] to-[#26262a] dark:from-card dark:to-surface-container p-5 text-white shadow-card sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div className="flex flex-wrap items-start gap-7">
            <div className="min-w-0">
              <p className="text-xs text-white/70">{t('totalAvailable')}</p>
              <p className="mt-1 text-[28px] leading-tight font-bold tracking-[-0.03em] tabular-nums">
                <TeamCredit value={data.total_available_quota} />
              </p>
              <p className="mt-1 text-xs text-white/70 tabular-nums">
                {analyticsCore('usdEquivalent', {
                  amount: formatMicroUsd(data.total_available_quota, locale),
                })}{' '}
                · <span className="font-mono">{shortTeamId(teamId)}</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-6 sm:gap-7">
              <HeroMetric label={t('pool')} quota={data.pool_available_quota} />
              <HeroMetric label={t('membersAvailable')} quota={data.members_available_quota} />
              <HeroMetric label={t('used')} quota={data.members_used_quota} />
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        <HeroQuotaBar
          items={[
            {
              key: 'used',
              label: t('used'),
              micro: data.members_used_quota,
              barClass: 'bg-emerald-400',
            },
            {
              key: 'members',
              label: t('membersAvailable'),
              micro: data.members_available_quota,
              barClass: 'bg-sky-400',
            },
            {
              key: 'pool',
              label: t('pool'),
              micro: data.pool_available_quota,
              barClass: 'bg-white/60',
            },
          ]}
        />
      </div>
    );
  }

  return (
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <CreditCard label={t('totalAvailable')} quota={data.total_available_quota} />
      <CreditCard label={t('pool')} quota={data.pool_available_quota} />
      <CreditCard label={t('membersAvailable')} quota={data.members_available_quota} />
      <CreditCard label={t('used')} quota={data.members_used_quota} />
    </dl>
  );
}
