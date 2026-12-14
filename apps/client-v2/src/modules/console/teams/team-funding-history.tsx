'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { Input } from '../../../components/ui/input';
import { LocalTime } from '../../../components/ui/local-time';
import { Select } from '../../../components/ui/select';
import { toast } from '../../../components/ui/toast';
import { formatMicroCreditsPlain, formatMicroUsd } from '../../../lib/credits';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { buildExportFilename, buildReconciliationCsv, downloadCsvFile } from '../index';
import { teamFundingHistoryKinds } from './team-contract';
import { shortTeamId } from './team-navigation';
import { useTeamQuery } from './team-query';
import { TeamCredit, TeamPagination, TeamReadState, TeamStatusMessage, TeamTable } from './team-ui';

const fundingFilters = ['all', ...teamFundingHistoryKinds] as const;
type FundingKindFilter = (typeof fundingFilters)[number];
type FundingKind = (typeof teamFundingHistoryKinds)[number];

interface FundingExportItem {
  operation_id: string;
  team_id: string;
  kind: string;
  member_id?: string | null;
  amount_quota: string;
  reference: string;
  created_at: string;
}

function exportFundingHistoryCsv(input: {
  items: readonly FundingExportItem[];
  teamId: string;
  teamName?: string;
}) {
  const timestamps = input.items
    .map((item) => Date.parse(item.created_at))
    .filter((value) => Number.isFinite(value));
  const fallbackIso = new Date().toISOString();
  const fromIso =
    timestamps.length > 0 ? new Date(Math.min(...timestamps)).toISOString() : fallbackIso;
  const toIso =
    timestamps.length > 0 ? new Date(Math.max(...timestamps)).toISOString() : fallbackIso;
  const trimmedName = input.teamName?.trim();
  const filename = buildExportFilename({
    scope: trimmedName && trimmedName.length > 0 ? trimmedName : shortTeamId(input.teamId),
    report: 'credit-history',
    from: fromIso,
    to: toIso,
    timeZone: 'utc',
  });
  const csv = buildReconciliationCsv(
    [
      'operation_id',
      'team_id',
      'kind',
      'member_id',
      'amount_credits',
      'amount_micro',
      'reference',
      'created_at',
    ],
    input.items.map((item) => [
      item.operation_id,
      item.team_id,
      item.kind,
      item.member_id ?? '',
      formatMicroCreditsPlain(item.amount_quota),
      item.amount_quota,
      item.reference,
      item.created_at,
    ]),
  );
  downloadCsvFile(csv, filename);
}

function FundingSummaryStrip({
  totalCount,
  kindSubtotals,
}: {
  totalCount: number;
  kindSubtotals: readonly { kind: FundingKind; totalMicro: bigint }[];
}) {
  const t = useTranslations('teams');
  const analyticsCore = useTranslations('analytics.core');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-surface-subtle px-4 py-2.5 text-xs">
      <span className="text-muted-foreground">
        <strong className="text-foreground">
          {analyticsCore('pageSubtotal', { count: count.format(totalCount) })}
        </strong>
      </span>
      {kindSubtotals.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium text-foreground">
          {kindSubtotals.map((entry) => {
            const micro = entry.totalMicro.toString();
            return (
              <span key={entry.kind} className="inline-flex flex-wrap items-center gap-1.5">
                <span className="font-normal text-muted-foreground">{t(entry.kind)}:</span>
                <TeamCredit value={micro} />
                <span className="font-normal text-muted-foreground tabular-nums">
                  ({analyticsCore('usdEquivalent', { amount: formatMicroUsd(micro, locale) })})
                </span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function TeamFundingHistory({ teamId, teamName }: { teamId: string; teamName?: string }) {
  const t = useTranslations('teams');
  const auth = useTranslations('auth');
  const analyticsCore = useTranslations('analytics.core');
  const [page, setPage] = useState(1);
  const [kindFilter, setKindFilter] = useState<FundingKindFilter>('all');
  const [memberSearch, setMemberSearch] = useState('');
  const query = useTeamQuery('history', { teamId, page });
  const data = query.error ? undefined : query.data;
  if (!data)
    return (
      <TeamReadState
        error={query.error}
        pending={query.isFetching}
        onRefresh={() => void query.refresh()}
      />
    );
  if (data.page === 1 && !data.has_more && data.items.length === 0)
    return <TeamStatusMessage>{t('noFundingHistory')}</TeamStatusMessage>;

  const search = memberSearch.trim().toLowerCase();
  const filteredItems = data.items.filter((item) => {
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
    if (search && !(item.member_id ?? '').toLowerCase().includes(search)) return false;
    return true;
  });
  const kindSubtotals = teamFundingHistoryKinds
    .map((kind) => ({
      kind,
      totalMicro: filteredItems
        .filter((item) => item.kind === kind)
        .reduce((sum, item) => sum + BigInt(item.amount_quota), 0n),
    }))
    .filter((entry) => entry.totalMicro > 0n);

  function exportCsv() {
    if (filteredItems.length === 0) return;
    try {
      exportFundingHistoryCsv({ items: filteredItems, teamId, teamName });
      toast.add({ title: analyticsCore('exportSuccess'), type: 'success' });
    } catch {
      toast.add({ title: analyticsCore('unavailable'), type: 'error' });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            label={t('filterKind')}
            value={kindFilter}
            onValueChange={(value) => {
              const next = fundingFilters.find((kind) => kind === value);
              if (next) setKindFilter(next);
            }}
            options={fundingFilters.map((value) => ({
              value,
              label: t(value === 'all' ? 'allKinds' : value),
            }))}
          />
          <Input
            type="search"
            aria-label={t('searchMember')}
            placeholder={t('searchMember')}
            value={memberSearch}
            onChange={(event) => setMemberSearch(event.currentTarget.value)}
            className="h-10 w-full sm:w-64"
          />
        </div>
        <Button
          variant="outline"
          className="min-h-10 rounded-control px-3 text-xs"
          disabled={filteredItems.length === 0}
          onClick={exportCsv}
        >
          <Icon name="download" className="[&_svg]:size-3.5" />
          {t('exportFunding')} · {analyticsCore('pageSubtotal', { count: filteredItems.length })}
        </Button>
      </div>
      <FundingSummaryStrip totalCount={filteredItems.length} kindSubtotals={kindSubtotals} />
      <TeamTable
        columns={[
          t('actions'),
          auth('username'),
          t('memberId'),
          t('amount'),
          t('reference'),
          t('date'),
        ]}
        empty={filteredItems.length === 0}
      >
        {filteredItems.map((item) => (
          <tr key={item.operation_id}>
            <td>{t(item.kind)}</td>
            <td>
              {item.member_id && item.member_username ? (
                <bdi className="font-medium text-foreground">{item.member_username}</bdi>
              ) : (
                '-'
              )}
            </td>
            <td>
              <bdi className="font-mono">{item.member_id ?? '-'}</bdi>
            </td>
            <td>
              <TeamCredit value={item.amount_quota} />
            </td>
            <td>
              <bdi>{item.reference}</bdi>
            </td>
            <td>
              <LocalTime timestamp={item.created_at} />
            </td>
          </tr>
        ))}
      </TeamTable>
      <TeamPagination page={page} hasMore={data.has_more} onChange={setPage} />
    </div>
  );
}
