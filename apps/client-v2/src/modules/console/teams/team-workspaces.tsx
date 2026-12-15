'use client';

import { useState, type ReactNode } from 'react';
import { Users } from 'lucide-react';
import { CopyButton } from '../../../components/ui/copy-button';
import { Card } from '../../../components/ui/card';
import { Button } from '../../../components/ui/button';
import { Badge } from '../../../components/ui/badge';
import { useTranslations } from '../../../lib/i18n';
import { useOptionalConsoleAccount } from '../account';
import { useConsolePageMessages, ConsolePageHeading } from '../index';
import type { TeamData, TeamWorkspace as Team } from './team-contract';
import { preferredTeamWorkspace, shortTeamId } from './team-navigation';
import type { TeamActions } from './team-operation';
import { canReadWorkspaces, canReceiveInvitations, useTeamQuery } from './team-query';
import { TeamReceivedInvitations } from './team-received-invitations';
import { EnterpriseApplyCard, type EnterpriseApplicationActions } from './enterprise-apply-card';
import { TeamPagination, TeamReadState, TeamStatusMessage, TeamUnavailable } from './team-ui';
import { TeamWorkspace } from './team-workspace';

export function TeamWorkspaces({
  actions,
  now,
  enterpriseActions,
}: {
  actions: TeamActions;
  now: number;
  enterpriseActions?: EnterpriseApplicationActions;
}) {
  const t = useTranslations('teams');
  const [page, setPage] = useState(1);
  const [selectedId, select] = useState<string | null>(null);
  const capabilities = useTeamQuery('capabilities');
  const canRead = canReadWorkspaces(capabilities);
  const canReceive = canReceiveInvitations(capabilities);
  const query = useTeamQuery('workspaces', { page }, canRead);
  const teams = query.data?.teams_available ? query.data.teams : undefined;
  let content: ReactNode;
  let emptyState: ReactNode;

  if (capabilities.error || !capabilities.data)
    content = (
      <TeamReadState
        error={capabilities.error}
        pending={capabilities.isFetching}
        onRefresh={() => void capabilities.refresh()}
      />
    );
  else if (canRead && (query.error || !query.data))
    content = (
      <TeamReadState
        error={query.error}
        pending={query.isFetching}
        onRefresh={() => void query.refresh()}
      />
    );
  else if (!canRead || !teams) content = <TeamUnavailable messageKey="workspacesUnavailable" />;
  else if (!selectedId && teams.page === 1 && !teams.has_more && teams.items.length === 0)
    emptyState = <EmptyTeamWorkspaces canReceive={canReceive} />;
  else
    content = (
      <TeamWorkspaceList
        actions={actions}
        now={now}
        data={teams}
        selectedId={selectedId}
        onSelect={select}
        onPageChange={(nextPage) => {
          select(null);
          setPage(nextPage);
        }}
      />
    );

  return (
    <div className="space-y-5">
      <ConsolePageHeading title={t('workspaces')} />
      {content}
      {canReceive ? (
        <TeamReceivedInvitations
          actions={actions}
          emptyState={emptyState}
          onAccepted={(id) => {
            setPage(1);
            select(id);
          }}
        />
      ) : (
        emptyState
      )}
      <EnterpriseApplyCard enterpriseActions={enterpriseActions} />
    </div>
  );
}

function EmptyTeamWorkspaces({ canReceive }: { canReceive: boolean }) {
  const t = useTranslations('teams');
  const copy = useConsolePageMessages().teams;
  const username = useOptionalConsoleAccount()?.username;
  const canShare = canReceive && !!username;
  return (
    <Card className="flex min-w-0 flex-col items-start gap-4 rounded-2xl border border-border bg-card p-5 shadow-xs sm:flex-row sm:items-center sm:p-6">
      <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-low text-on-surface-variant">
        <Users className="size-5" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1 space-y-1" role="status">
        <h2 className="font-heading text-base font-semibold text-foreground">{t('noTeams')}</h2>
        {canShare && (
          <p className="max-w-xl text-sm leading-6 text-muted-foreground">{copy.invitationHint}</p>
        )}
      </div>
      {canShare && (
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl bg-surface-low p-1 sm:w-auto sm:max-w-[45%]">
          <bdi className="min-w-0 px-2 font-mono text-sm wrap-anywhere">{username}</bdi>
          <CopyButton
            value={username}
            label={copy.copyUsername}
            copiedLabel={t('copied')}
            failedLabel={t('copyFailed')}
            className="ms-auto min-h-9 max-w-full justify-center wrap-anywhere rounded-lg border border-border bg-card text-foreground shadow-xs hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
        </div>
      )}
    </Card>
  );
}

function TeamWorkspaceList({
  actions,
  now,
  data,
  selectedId,
  onSelect,
  onPageChange,
}: {
  actions: TeamActions;
  now: number;
  data: TeamData<'workspaces'>['teams'];
  selectedId: string | null;
  onSelect: (teamId: string) => void;
  onPageChange: (page: number) => void;
}) {
  const t = useTranslations('teams');
  const { page } = data;
  const teamId = selectedId ?? preferredTeamWorkspace(data.items)?.team_id;
  const selectedOnPage = data.items.some((team) => team.team_id === teamId);
  const showPicker = data.items.length > (selectedOnPage ? 1 : 0) || data.has_more || page > 1;
  const pagination = <TeamPagination page={page} hasMore={data.has_more} onChange={onPageChange} />;
  if (!teamId)
    return (
      <>
        <TeamStatusMessage>{t('empty')}</TeamStatusMessage>
        {pagination}
      </>
    );
  const workspace = <TeamWorkspace key={teamId} teamId={teamId} actions={actions} now={now} />;
  if (!showPicker) return workspace;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <aside aria-label={t('workspaces')} className="min-w-0">
        <TeamPicker teams={data.items} selectedId={teamId} onSelect={onSelect} />
        {pagination}
      </aside>
      {workspace}
    </div>
  );
}

function TeamPicker({
  teams,
  selectedId,
  onSelect,
}: {
  teams: Team[];
  selectedId: string;
  onSelect: (teamId: string) => void;
}) {
  const t = useTranslations('teams');
  return (
    <Card className="ambient-card flex gap-2 overflow-x-auto rounded-[22px] border-0 p-2 lg:grid lg:max-h-[65dvh] lg:overflow-y-auto">
      {teams.map((team) => (
        <Button
          key={team.team_id}
          variant="ghost"
          aria-pressed={team.team_id === selectedId}
          onClick={() => onSelect(team.team_id)}
          className="grid min-w-36 max-w-52 shrink-0 justify-items-start gap-1.5 rounded-2xl px-3.5 py-2.5 text-start hover:bg-surface-low aria-pressed:bg-surface-low lg:w-full lg:min-w-0 lg:max-w-none"
        >
          <bdi className="block max-w-full truncate" title={team.name}>
            {team.name}
          </bdi>
          <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {t(team.role)}
            <Badge>{t(team.status)}</Badge>
          </span>
          <bdi title={team.team_id} className="font-mono text-xs text-muted-foreground">
            {shortTeamId(team.team_id)}
          </bdi>
        </Button>
      ))}
    </Card>
  );
}
