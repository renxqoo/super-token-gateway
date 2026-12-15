'use client';

import { useRef, useState, type ReactNode } from 'react';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { LocalTime } from '../../../components/ui/local-time';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import type { TeamInvitation } from './team-contract';
import { useTeamPending, type TeamActions } from './team-operation';
import { TeamOperationDialog } from './team-operation-panel';
import { TeamPendingOperations } from './team-pending-operations';
import { useTeamQuery, useTeamRefresh } from './team-query';
import { TeamPagination, TeamReadState, TeamTable } from './team-ui';

export function TeamReceivedInvitations({
  actions,
  onAccepted,
  emptyState = null,
}: {
  emptyState?: ReactNode;
  actions: TeamActions;
  onAccepted: (teamId: string) => void;
}) {
  const t = useTranslations('teams');
  const [page, setPage] = useState(1);
  const [selected, select] = useState<TeamInvitation | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const query = useTeamQuery('received', { page });
  const pending = useTeamPending();
  const refresh = useTeamRefresh();
  const data = query.error ? undefined : query.data;

  const empty = data?.page === 1 && !data.has_more && data.items.length === 0;
  if (empty && pending.length === 0 && !selected) return emptyState;
  return (
    <section aria-label={t('received')} className="min-w-0 space-y-3">
      <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">
        {t('received')}
      </h2>
      <TeamPendingOperations actions={actions} finalFocus={heading} onAccepted={onAccepted} />
      {data && !empty && (
        <>
          <TeamTable
            columns={[t('teamId'), t('status'), t('expires'), t('actions')]}
            empty={data.items.length === 0}
          >
            {data.items.map((invitation) => (
              <tr key={invitation.invitation_id}>
                <td>
                  <bdi className="font-mono">{invitation.team_id}</bdi>
                </td>
                <td>
                  <Badge>{t(invitation.status)}</Badge>
                </td>
                <td>
                  <LocalTime timestamp={invitation.expires_at} precision="minute" />
                </td>
                <td>
                  {invitation.status === 'pending' && invitation.version === '1' && (
                    <Button
                      variant="outline"
                      disabled={query.fetchStatus !== 'idle'}
                      onClick={() => {
                        focusHeading.current = false;
                        select(invitation);
                      }}
                    >
                      {t('accept')}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </TeamTable>
          <TeamPagination page={page} hasMore={data.has_more} onChange={setPage} />
        </>
      )}
      {!data && (
        <TeamReadState
          error={query.error}
          pending={query.isFetching}
          onRefresh={() => void query.refresh()}
        />
      )}
      {selected && (
        <TeamOperationDialog
          title={t('accept')}
          actions={actions}
          resource={`accept:${selected.invitation_id}`}
          finalFocus={() => (focusHeading.current ? heading.current : true)}
          onClose={() => select(null)}
          onConflict={(error) => {
            void query.refresh();
            if (error.httpStatus !== 409) return;
            focusHeading.current = true;
            select(null);
            toast.add({ title: t('conflict'), type: 'error' });
          }}
          prepare={(_, operationId) => ({
            kind: 'accept',
            invitationId: selected.invitation_id,
            version: '1',
            operationId,
            reference: operationId,
          })}
          onDone={(receipt) => {
            focusHeading.current = true;
            select(null);
            if (!receipt.reused) onAccepted(receipt.teamId);
            refresh(receipt.teamId, true);
            toast.add({ title: t('saved'), type: 'success' });
          }}
        >
          <p className="mb-3 text-sm text-muted-foreground">
            {t('teamId')} <bdi className="font-mono break-all">{selected.team_id}</bdi>
          </p>
        </TeamOperationDialog>
      )}
    </section>
  );
}
