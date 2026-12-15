'use client';

import { useState, type ComponentProps } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import { NewKeySecret } from '../keys';
import type { TeamMutation, TeamReceipt } from './team-contract';
import { useTeamOperation, useTeamPending, type TeamActions } from './team-operation';
import { TeamOperationPanel } from './team-operation-panel';
import { useTeamRefresh } from './team-query';

const labels: Record<TeamMutation['kind'], string> = {
  accept: 'accept',
  invite: 'sendInvite',
  revokeInvitation: 'revokeInvite',
  allocate: 'allocate',
  reclaim: 'reclaim',
  createKey: 'keys',
  revokeKey: 'revokeKey',
};

export function TeamPendingOperations({
  teamId,
  actions,
  keysOnly = false,
  finalFocus,
  onAccepted,
}: {
  teamId?: string;
  actions: TeamActions;
  keysOnly?: boolean;
  onAccepted?: (teamId: string) => void;
  finalFocus?: ComponentProps<typeof Dialog>['finalFocus'];
}) {
  const t = useTranslations('teams');
  const pending = useTeamPending(teamId).filter(
    ({ input }) => (input.kind === 'createKey' || input.kind === 'revokeKey') === keysOnly,
  );
  const [secret, setSecret] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const refresh = useTeamRefresh();
  const operation = pending.find((row) => row.resource === selected);
  if (pending.length === 0 && !secret) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {pending.map(({ resource, input }) => (
        <Button key={input.operationId} variant="outline" onClick={() => setSelected(resource)}>
          {t('handle')} · {t(labels[input.kind])}
        </Button>
      ))}
      {operation && (
        <PendingOperationDialog
          actions={actions}
          resource={operation.resource}
          finalFocus={finalFocus}
          onClose={() => setSelected(null)}
          onConflict={() => refresh(teamId)}
          onDone={(receipt) => {
            setSelected(null);
            if (operation.input.kind === 'accept') {
              refresh(receipt.teamId, true);
              if (!receipt.reused) onAccepted?.(receipt.teamId);
            } else refresh(teamId);
            if (receipt.secret) setSecret(receipt.secret);
            else if (operation.input.kind === 'createKey')
              toast.add({ title: t('secretUnavailable'), type: 'warning', timeout: 12000 });
            else
              toast.add({
                title: t(operation.input.kind === 'invite' ? 'invitationSent' : 'saved'),
                type: 'success',
              });
          }}
        />
      )}
      {secret && <NewKeySecret secret={secret} onClose={() => setSecret('')} />}
    </div>
  );
}

function PendingOperationDialog({
  actions,
  resource,
  finalFocus,
  onClose,
  onDone,
  onConflict,
}: {
  actions: TeamActions;
  resource: string;
  finalFocus?: ComponentProps<typeof Dialog>['finalFocus'];
  onClose: () => void;
  onDone: (receipt: TeamReceipt) => void;
  onConflict: () => void;
}) {
  const t = useTranslations('teams');
  const operation = useTeamOperation(actions, resource, { onDone, onConflict });
  return (
    <Dialog
      title={t('handle')}
      closeLabel={t('close')}
      open
      finalFocus={finalFocus}
      size="compact"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <TeamOperationPanel operation={operation} />
    </Dialog>
  );
}
