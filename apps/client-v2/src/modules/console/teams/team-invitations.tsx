'use client';

import { useRef, useState, type RefObject } from 'react';
import { Button } from '../../../components/ui/button';
import { Badge } from '../../../components/ui/badge';
import { useLocalDateTime, useTranslations } from '../../../lib/i18n';
import { toast } from '../../../components/ui/toast';
import { teamFormText, type TeamData, type TeamInvitation } from './team-contract';
import { useTeamQuery, useTeamRefresh } from './team-query';
import type { TeamActions } from './team-operation';
import { TeamOperationDialog } from './team-operation-panel';
import { TeamPagination, TeamReadState, TeamStatusMessage, TeamTable } from './team-ui';

type Selection = TeamInvitation | 'new';

export function TeamInvitations({
  teamId,
  actions,
  canWrite,
}: {
  teamId: string;
  actions: TeamActions;
  canWrite: boolean;
}) {
  const t = useTranslations('teams');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<TeamInvitation | null>(null);
  const query = useTeamQuery('invitations', { teamId, page });
  const refresh = useTeamRefresh();
  const data = query.error ? undefined : query.data;
  const selected =
    data?.items.find((item) => item.invitation_id === dialog?.invitation_id) ?? dialog;
  return (
    <section className="space-y-4">
      {canWrite && <TeamSendInvitationButton teamId={teamId} actions={actions} />}
      {data ? (
        <>
          {data.page === 1 && !data.has_more && data.items.length === 0 ? (
            <TeamStatusMessage>{t('noSentInvitations')}</TeamStatusMessage>
          ) : (
            <InvitationTable items={data.items} canWrite={canWrite} onSelect={setDialog} />
          )}
          <TeamPagination page={page} hasMore={data.has_more} onChange={setPage} />
        </>
      ) : (
        <TeamReadState
          error={query.error}
          pending={query.isFetching}
          onRefresh={() => void query.refresh()}
        />
      )}
      {selected && canWrite && (
        <InvitationOperation
          selection={selected}
          teamId={teamId}
          actions={actions}
          onClose={() => setDialog(null)}
          onConflict={() => refresh(teamId)}
        />
      )}
    </section>
  );
}

export function TeamSendInvitationButton({
  teamId,
  actions,
}: {
  teamId: string;
  actions: TeamActions;
}) {
  const t = useTranslations('teams');
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const refresh = useTeamRefresh();
  return (
    <>
      <Button ref={trigger} onClick={() => setOpen(true)}>
        {t('sendInvite')}
      </Button>
      {open && (
        <InvitationOperation
          selection="new"
          teamId={teamId}
          actions={actions}
          onClose={() => setOpen(false)}
          onConflict={() => refresh(teamId)}
          finalFocus={trigger}
        />
      )}
    </>
  );
}

function InvitationTable({
  items,
  canWrite,
  onSelect,
}: {
  items: TeamData<'invitations'>['items'];
  canWrite: boolean;
  onSelect: (item: TeamInvitation) => void;
}) {
  const t = useTranslations('teams');
  const auth = useTranslations('auth');
  const formatDate = useLocalDateTime();
  return (
    <TeamTable
      empty={items.length === 0}
      columns={[auth('username'), t('userId'), t('status'), t('expires'), t('actions')]}
    >
      {items.map((item) => (
        <tr key={item.invitation_id}>
          <td>
            {item.target_username ? (
              <bdi className="font-medium text-foreground">{item.target_username}</bdi>
            ) : (
              '-'
            )}
          </td>
          <td>
            <bdi className="font-mono">{item.target_user_id}</bdi>
          </td>
          <td>
            <Badge>{t(item.status)}</Badge>
          </td>
          <td>
            <time dateTime={item.expires_at}>
              {formatDate(item.expires_at, { dateStyle: 'medium' })}
            </time>
          </td>
          <td>
            {item.status === 'pending' && item.version === '1' && canWrite && (
              <Button variant="outline" onClick={() => onSelect(item)}>
                {t('revokeInvite')}
              </Button>
            )}
          </td>
        </tr>
      ))}
    </TeamTable>
  );
}

function InvitationOperation({
  selection,
  teamId,
  actions,
  onClose,
  onConflict,
  finalFocus,
}: {
  selection: Selection;
  teamId: string;
  actions: TeamActions;
  onClose: () => void;
  onConflict: () => void;
  finalFocus?: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations('teams');
  const authText = useTranslations('auth');
  const refresh = useTeamRefresh();
  return (
    <TeamOperationDialog
      title={t(selection === 'new' ? 'sendInvite' : 'revokeInvite')}
      actions={actions}
      resource={selection === 'new' ? `invite:${teamId}` : `invitation:${selection.invitation_id}`}
      fields={[
        ...(selection === 'new'
          ? [{ name: 'username', label: authText('username'), caseSensitive: true }]
          : []),
        { name: 'reference', label: t('reference') },
      ]}
      onClose={onClose}
      onConflict={onConflict}
      finalFocus={finalFocus}
      prepare={(form, operationId) => {
        const reference = teamFormText(form, 'reference');
        if (selection === 'new') {
          const username = form.get('username');
          return {
            kind: 'invite',
            teamId,
            operationId,
            username: typeof username === 'string' ? username : '',
            reference,
          };
        }
        return {
          kind: 'revokeInvitation',
          teamId,
          operationId,
          invitationId: selection.invitation_id,
          version: '1',
          reference,
        };
      }}
      onDone={(receipt) => {
        onClose();
        refresh(receipt.teamId);
        toast.add({ title: t(selection === 'new' ? 'invitationSent' : 'saved'), type: 'success' });
      }}
    />
  );
}
