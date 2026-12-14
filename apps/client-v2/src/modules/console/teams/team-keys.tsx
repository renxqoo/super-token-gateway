'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Badge } from '../../../components/ui/badge';
import { Input } from '../../../components/ui/input';
import { LocalTime } from '../../../components/ui/local-time';
import { Select } from '../../../components/ui/select';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import { useConsoleAccount } from '../account';
import { perpetualTeamKeyExpiry, type TeamKey } from './team-contract';
import type { TeamActions } from './team-operation';
import { TeamOperationDialog } from './team-operation-panel';
import { useTeamQuery, useTeamRefresh } from './team-query';
import { TeamPagination, TeamReadState, TeamTable } from './team-ui';

type TeamKeyStatusFilter = 'all' | TeamKey['status'];

function TeamKeyExpiry({ expiresAt }: { expiresAt: TeamKey['expires_at'] }) {
  const keys = useTranslations('console.keyPage');
  if (expiresAt === perpetualTeamKeyExpiry) return keys('noExpiry');
  return <LocalTime timestamp={new Date(Number(expiresAt) * 1000).toISOString()} />;
}

export function TeamKeys({
  teamId,
  actions,
  leader,
  canWrite = true,
}: {
  teamId: string;
  actions: TeamActions;
  leader: boolean;
  canWrite?: boolean;
}) {
  const t = useTranslations('teams');
  const keys = useTranslations('console.keyPage');
  const actor = useConsoleAccount();
  const refresh = useTeamRefresh();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TeamKeyStatusFilter>('all');
  const [selected, select] = useState<TeamKey | null>(null);
  const query = useTeamQuery('keys', { teamId, page });
  const data = query.error ? undefined : query.data;
  const key = data?.items.find((item) => item.key_id === selected?.key_id) ?? selected;
  const needle = search.trim().toLowerCase();
  const filtered = (data?.items ?? []).filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (needle && !item.name.toLowerCase().includes(needle)) return false;
    return true;
  });
  return (
    <section className="space-y-4">
      {!data && (
        <TeamReadState
          error={query.error}
          pending={query.isFetching}
          onRefresh={() => void query.refresh()}
        />
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              aria-label={keys('search')}
              placeholder={keys('searchPlaceholder')}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              className="h-10 w-full sm:max-w-xs"
            />
            <Select
              label={keys('filter')}
              value={statusFilter}
              onValueChange={(value) => {
                if (
                  value === 'all' ||
                  value === 'active' ||
                  value === 'expired' ||
                  value === 'revoked'
                )
                  setStatusFilter(value);
              }}
              options={[
                { value: 'all', label: keys('all') },
                { value: 'active', label: t('active') },
                { value: 'expired', label: t('expired') },
                { value: 'revoked', label: t('revoked') },
              ]}
            />
          </div>
          <TeamTable
            columns={[
              keys('name'),
              t('memberId'),
              keys('models'),
              t('status'),
              t('expires'),
              t('actions'),
            ]}
            empty={filtered.length === 0}
          >
            {filtered.map((item) => {
              const modelsList =
                item.models.length > 0 ? item.models.join(', ') : keys('modelModeAll');
              return (
                <tr key={item.key_id}>
                  <td>
                    <bdi>{item.name}</bdi>
                  </td>
                  <td>
                    <bdi className="font-mono">{item.member_id}</bdi>
                  </td>
                  <td>
                    <span
                      dir="ltr"
                      title={modelsList}
                      className="block max-w-xs truncate font-mono text-xs"
                    >
                      {modelsList}
                    </span>
                  </td>
                  <td>
                    <Badge>{t(item.status)}</Badge>
                  </td>
                  <td>
                    <TeamKeyExpiry expiresAt={item.expires_at} />
                  </td>
                  <td>
                    {canWrite &&
                      item.status !== 'revoked' &&
                      (leader || actor.id === item.login_user_id) && (
                        <Button variant="outline" onClick={() => select(item)}>
                          {t('revokeKey')}
                        </Button>
                      )}
                  </td>
                </tr>
              );
            })}
          </TeamTable>
          <TeamPagination page={page} hasMore={data.has_more} onChange={setPage} />
        </>
      )}
      {canWrite && key && key.status !== 'revoked' && (
        <TeamOperationDialog
          title={t('revokeKey')}
          resource={`key:revoke:${key.key_id}`}
          actions={actions}
          onClose={() => select(null)}
          onDone={() => {
            select(null);
            refresh(teamId);
            toast.add({ title: t('saved'), type: 'success' });
          }}
          onConflict={() => void query.refresh()}
          prepare={(_, operationId) => ({
            kind: 'revokeKey',
            teamId,
            keyId: key.key_id,
            version: key.version,
            operationId,
          })}
        >
          <p className="mb-3 text-sm text-muted-foreground">
            <bdi>{key.name}</bdi>
          </p>
        </TeamOperationDialog>
      )}
    </section>
  );
}
