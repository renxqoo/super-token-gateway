'use client';

import { useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Badge } from '../../../components/ui/badge';
import { toast } from '../../../components/ui/toast';
import { parseCreditInput } from '../../../lib/credits';
import { useTranslations } from '../../../lib/i18n';
import { teamFormText, type TeamData, type TeamMember } from './team-contract';
import { TeamSendInvitationButton } from './team-invitations';
import type { TeamActions } from './team-operation';
import { TeamOperationDialog } from './team-operation-panel';
import { useTeamQuery, useTeamRefresh } from './team-query';
import {
  TeamCredit,
  TeamMetrics,
  TeamPagination,
  TeamReadState,
  TeamStatusMessage,
  TeamTable,
} from './team-ui';

export function TeamMembers({
  teamId,
  actions,
  canWrite,
  canInvite,
}: {
  teamId: string;
  actions: TeamActions;
  canWrite: boolean;
  canInvite: boolean;
}) {
  const t = useTranslations('teams');
  const [page, setPage] = useState(1);
  const [selection, select] = useState<{ member: TeamMember; kind: 'allocate' | 'reclaim' } | null>(
    null,
  );
  const funds = useTeamQuery('funds', { teamId });
  const members = useTeamQuery('members', { teamId, page });
  const balance = funds.error ? undefined : funds.data;
  const list = members.error ? undefined : members.data;
  const current = list?.items.find((item) => item.member_id === selection?.member.member_id);
  return (
    <section className="space-y-4">
      {!balance && (
        <TeamReadState
          error={funds.error}
          pending={funds.isFetching}
          onRefresh={() => void funds.refresh()}
        />
      )}
      {balance && (
        <TeamMetrics
          entries={[
            { label: t('pool'), value: <TeamCredit value={balance.pool_available_quota} /> },
            {
              label: t('membersAvailable'),
              value: <TeamCredit value={balance.members_available_quota} />,
            },
            {
              label: t('totalAvailable'),
              value: <TeamCredit value={balance.total_available_quota} />,
            },
            { label: t('used'), value: <TeamCredit value={balance.members_used_quota} /> },
          ]}
        />
      )}
      {!list && (
        <TeamReadState
          error={members.error}
          pending={members.isFetching}
          onRefresh={() => void members.refresh()}
        />
      )}
      {list && (
        <>
          <MemberTable
            list={list}
            teamId={teamId}
            actions={actions}
            canInvite={canInvite}
            canWrite={canWrite}
            onSelect={select}
          />
          <TeamPagination page={page} hasMore={list.has_more} onChange={setPage} />
        </>
      )}
      {canWrite && selection && current?.status === 'active' && current.account_provisioned && (
        <MemberOperation
          actions={actions}
          teamId={teamId}
          member={current}
          kind={selection.kind}
          pool={balance?.pool_available_quota}
          onClose={() => select(null)}
        />
      )}
    </section>
  );
}

function MemberTable({
  list,
  teamId,
  actions,
  canInvite,
  canWrite,
  onSelect,
}: {
  list: TeamData<'members'>;
  teamId: string;
  actions: TeamActions;
  canInvite: boolean;
  canWrite: boolean;
  onSelect: (value: { member: TeamMember; kind: 'allocate' | 'reclaim' }) => void;
}) {
  const t = useTranslations('teams');
  const isCompleteList = list.page === 1 && !list.has_more;
  const showEmptyState = isCompleteList && list.items.length === 0;
  const showInvitation =
    canInvite &&
    isCompleteList &&
    list.items.every((item) => item.role !== 'team_member' || item.status === 'removed');
  return (
    <>
      {showInvitation && <TeamSendInvitationButton teamId={teamId} actions={actions} />}
      {showEmptyState && <TeamStatusMessage>{t('noMembers')}</TeamStatusMessage>}
      {!showEmptyState && (
        <TeamTable
          columns={[
            t('team_member'),
            t('role'),
            t('status'),
            t('available'),
            t('used'),
            t('actions'),
          ]}
          empty={list.items.length === 0}
        >
          {list.items.map((member) => (
            <tr key={member.member_id}>
              <td>
                {member.display_name && (
                  <bdi className="block font-medium text-foreground">{member.display_name}</bdi>
                )}
                <bdi className="font-mono">{member.member_id}</bdi>
              </td>
              <td>{t(member.role)}</td>
              <td>
                <Badge>{t(member.status)}</Badge>
              </td>
              <td>
                <TeamCredit value={member.available_quota} />
              </td>
              <td>
                <TeamCredit value={member.used_quota} />
              </td>
              <td>
                {canWrite && member.status === 'active' && member.account_provisioned && (
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      onClick={() => onSelect({ member, kind: 'allocate' })}
                    >
                      {t('allocate')}
                    </Button>
                    <Button variant="outline" onClick={() => onSelect({ member, kind: 'reclaim' })}>
                      {t('reclaim')}
                    </Button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </TeamTable>
      )}
    </>
  );
}

function MemberOperation({
  actions,
  teamId,
  member,
  kind,
  pool,
  onClose,
}: {
  actions: TeamActions;
  teamId: string;
  member: TeamMember;
  kind: 'allocate' | 'reclaim';
  pool?: string;
  onClose: () => void;
}) {
  const t = useTranslations('teams');
  const refresh = useTeamRefresh();
  return (
    <TeamOperationDialog
      actions={actions}
      title={t(kind)}
      resource={`${teamId}:${member.member_id}:${kind}`}
      fields={[
        { name: 'amount', label: t('amount'), inputMode: 'decimal' },
        { name: 'reference', label: t('reference'), maxLength: 200 },
      ]}
      onClose={onClose}
      onDone={() => {
        onClose();
        refresh(teamId);
        toast.add({ title: t('saved'), type: 'success' });
      }}
      onConflict={() => refresh(teamId)}
      prepare={(form, operationId) => {
        const micro = parseCreditInput(teamFormText(form, 'amount'));
        if (micro === null) return null;
        const digits = micro.padStart(5, '0');
        const amount = `${digits.slice(0, -4)}.${digits.slice(-4)}`;
        return {
          kind,
          teamId,
          operationId,
          memberId: member.member_id,
          amount,
          reference: teamFormText(form, 'reference'),
        };
      }}
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {t('memberId')} <bdi className="font-mono">{member.member_id}</bdi>
      </p>
      {(kind === 'reclaim' || pool !== undefined) && (
        <p className="mb-3 text-sm text-muted-foreground">
          {t('available')}{' '}
          <TeamCredit
            value={kind === 'allocate' && pool !== undefined ? pool : member.available_quota}
          />
        </p>
      )}
    </TeamOperationDialog>
  );
}
