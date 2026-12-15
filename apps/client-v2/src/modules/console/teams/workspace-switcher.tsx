'use client';

import { useState } from 'react';
import { ChevronsUpDown } from 'lucide-react';
import { Menu } from '@base-ui/react/menu';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { Spinner } from '../../../components/ui/spinner';
import { cn } from '../../../lib/cn';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { Link, usePathname } from '../../../lib/navigation';
import { useOptionalConsoleAccount } from '../account';
import {
  getConsoleHref,
  getTeamConsoleHref,
  parseConsoleWorkspace,
  personalConsoleDashboardHref,
  type ParsedConsoleWorkspace,
} from '../routes';
import type { TeamData, TeamWorkspace } from './team-contract';
import { shortTeamId } from './team-navigation';
import { canReadWorkspaces, canReceiveInvitations, useTeamQuery } from './team-query';

function teamStatusBadgeClass(status: TeamWorkspace['status']) {
  if (status === 'suspended' || status === 'suspending') {
    return 'border border-amber-300/80 bg-amber-100 text-amber-900';
  }
  if (status === 'draft') {
    return 'bg-secondary text-secondary-foreground';
  }
  return 'bg-primary text-primary-foreground';
}

function teamAvatarTone(status?: TeamWorkspace['status']) {
  if (status === 'suspended' || status === 'suspending') {
    return 'border border-amber-300 bg-amber-100 text-amber-900';
  }
  return 'bg-primary text-primary-foreground';
}

function WorkspaceAvatar({
  isTeam,
  name,
  personalInitial,
  status,
}: {
  isTeam: boolean;
  name: string;
  personalInitial?: string;
  status?: TeamWorkspace['status'];
}) {
  const source = isTeam ? name : (personalInitial ?? name);
  const initial = Array.from(source.trim())[0]?.toUpperCase() ?? (isTeam ? 'T' : 'P');
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-lg text-xs font-semibold',
        isTeam ? teamAvatarTone(status) : 'bg-inverse-surface text-surface-lowest',
      )}
    >
      {initial}
    </span>
  );
}

function formatPendingBadge(
  received: ReturnType<typeof useTeamQuery<'received'>>,
  count: Intl.NumberFormat,
) {
  if (received.error || !received.data) return null;
  const pendingCount = received.data.items.filter((item) => item.status === 'pending').length;
  if (pendingCount <= 0) return null;
  return `${count.format(pendingCount)}${received.data.has_more ? '+' : ''}`;
}

function resolveActiveTeam(
  teamId: string | undefined,
  activeTeamQuery: ReturnType<typeof useTeamQuery<'workspace'>>,
  teamsData?: TeamData<'workspaces'>['teams'],
): TeamWorkspace | null {
  if (!teamId) return null;
  const direct = activeTeamQuery.error ? undefined : activeTeamQuery.data;
  return direct ?? teamsData?.items.find((item) => item.team_id === teamId) ?? null;
}

function useWorkspaceSwitcherState(workspace: ParsedConsoleWorkspace, page: number) {
  const consoleT = useTranslations('console');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);
  const teamId = workspace.kind === 'team' ? workspace.teamId : undefined;
  const capabilities = useTeamQuery('capabilities');
  const workspacesAllowed = canReadWorkspaces(capabilities);
  const workspaces = useTeamQuery('workspaces', { page }, workspacesAllowed);
  const invitationsAllowed = canReceiveInvitations(capabilities);
  const received = useTeamQuery('received', { page: 1 }, invitationsAllowed);
  const activeTeamQuery = useTeamQuery('workspace', { teamId }, !!teamId && workspacesAllowed);

  const teamsData =
    !workspaces.error && workspaces.data?.teams_available ? workspaces.data.teams : undefined;
  const activeTeam = resolveActiveTeam(teamId, activeTeamQuery, teamsData);
  const triggerName = teamId
    ? (activeTeam?.name ?? shortTeamId(teamId))
    : consoleT('personalSpace');

  return {
    teamsData,
    activeTeam,
    triggerName,
    pendingBadge: formatPendingBadge(received, count),
    loading: capabilities.isFetching || (workspacesAllowed && workspaces.isFetching),
    hasError: !!capabilities.error || !!workspaces.error,
    retry: () => void (capabilities.error ? capabilities.refresh() : workspaces.refresh()),
  };
}

function WorkspaceTrigger({
  collapsed,
  isTeam,
  triggerName,
  activeTeam,
}: {
  collapsed: boolean;
  isTeam: boolean;
  triggerName: string;
  activeTeam: TeamWorkspace | null;
}) {
  const consoleT = useTranslations('console');
  const teamsT = useTranslations('teams');
  const account = useOptionalConsoleAccount();
  const avatar = (
    <WorkspaceAvatar
      isTeam={isTeam}
      name={triggerName}
      personalInitial={account?.displayName ?? account?.username}
      status={activeTeam?.status}
    />
  );
  if (collapsed) {
    return (
      <Menu.Trigger
        aria-label={consoleT('switchWorkspace')}
        title={triggerName}
        className="mx-auto flex size-10 items-center justify-center rounded-xl bg-surface-low text-xs font-medium text-foreground transition-colors hover:bg-surface-container focus-visible:bg-surface-container"
      >
        {avatar}
      </Menu.Trigger>
    );
  }
  return (
    <Menu.Trigger
      aria-label={consoleT('switchWorkspace')}
      className="flex w-full items-center gap-2.5 rounded-xl bg-surface-low p-2.5 text-start text-xs transition-colors hover:bg-surface-container focus-visible:bg-surface-container"
    >
      {avatar}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold text-foreground">
          <bdi>{triggerName}</bdi>
        </span>
        {activeTeam ? (
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-on-surface-variant">
            <span>{teamsT(activeTeam.role)}</span>
            <Badge
              className={cn(
                'min-h-4 px-1.5 py-0 text-[10px] font-medium',
                teamStatusBadgeClass(activeTeam.status),
              )}
            >
              {teamsT(activeTeam.status === 'draft' ? 'notProvisioned' : activeTeam.status)}
            </Badge>
          </span>
        ) : (
          <span className="block truncate text-[11px] text-on-surface-variant">
            {account?.username ?? consoleT('switchWorkspace')}
          </span>
        )}
      </span>
      <ChevronsUpDown className="size-4 shrink-0 text-on-surface-variant" aria-hidden="true" />
    </Menu.Trigger>
  );
}

function WorkspaceTeamList({
  teamsData,
  page,
  activeTeamId,
  loading,
  hasError,
  onSelect,
  onPageChange,
  onRetry,
}: {
  teamsData?: TeamData<'workspaces'>['teams'];
  page: number;
  activeTeamId?: string;
  loading: boolean;
  hasError: boolean;
  onSelect: () => void;
  onPageChange: (page: number) => void;
  onRetry: () => void;
}) {
  const consoleT = useTranslations('console');
  const teamsT = useTranslations('teams');
  const authT = useTranslations('auth');
  const locale = useLocale();
  const count = new Intl.NumberFormat(locale);

  if (!teamsData) {
    if (hasError) {
      return (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-muted-foreground">
          <span>{teamsT('workspacesUnavailable')}</span>
          <Button
            type="button"
            variant="outline"
            className="h-7 min-h-7 px-2 text-xs"
            onClick={onRetry}
          >
            {authT('retry')}
          </Button>
        </div>
      );
    }
    if (loading) {
      return (
        <div className="flex justify-center py-2">
          <Spinner aria-label={teamsT('loading')} />
        </div>
      );
    }
    return (
      <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
        {teamsT('workspacesUnavailable')}
      </p>
    );
  }

  return (
    <>
      {teamsData.items.length === 0 && page === 1 && !teamsData.has_more && (
        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{teamsT('noTeams')}</p>
      )}
      {teamsData.items.map((team) => (
        <Menu.Item
          key={team.team_id}
          render={<Link href={getTeamConsoleHref(team.team_id, 'overview')} />}
          onClick={onSelect}
          className={cn(
            'flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-xs outline-none data-highlighted:bg-secondary',
            activeTeamId === team.team_id && 'bg-secondary',
          )}
        >
          <WorkspaceAvatar isTeam name={team.name} status={team.status} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <bdi className="truncate font-medium text-foreground">{team.name}</bdi>
              <bdi className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {shortTeamId(team.team_id)}
              </bdi>
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{teamsT(team.role)}</span>
              <Badge
                className={cn(
                  'min-h-4 px-1.5 py-0 text-[10px] font-medium',
                  teamStatusBadgeClass(team.status),
                )}
              >
                {teamsT(team.status === 'draft' ? 'notProvisioned' : team.status)}
              </Badge>
            </span>
          </span>
          {activeTeamId === team.team_id && (
            <Icon name="check" className="shrink-0 text-foreground [&_svg]:size-3.5" />
          )}
        </Menu.Item>
      ))}
      {(page > 1 || teamsData.has_more) && (
        <div className="flex items-center justify-between gap-2 border-t px-2 pt-1.5">
          <Button
            type="button"
            variant="ghost"
            className="h-7 min-h-7 px-2 text-xs"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
          >
            {consoleT('pagination.previous')}
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums">{count.format(page)}</span>
          <Button
            type="button"
            variant="ghost"
            className="h-7 min-h-7 px-2 text-xs"
            disabled={!teamsData.has_more || page >= 10000}
            onClick={() => onPageChange(page + 1)}
          >
            {consoleT('pagination.next')}
          </Button>
        </div>
      )}
    </>
  );
}

export function WorkspaceSwitcher({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const consoleT = useTranslations('console');
  const teamsT = useTranslations('teams');
  const pathname = usePathname();
  const workspace = parseConsoleWorkspace(pathname);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const state = useWorkspaceSwitcherState(workspace, page);

  function selectLink() {
    setOpen(false);
    onNavigate?.();
  }

  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <WorkspaceTrigger
        collapsed={collapsed}
        isTeam={workspace.kind === 'team'}
        triggerName={state.triggerName}
        activeTeam={state.activeTeam}
      />
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="start" className="z-100">
          <Menu.Popup className="ambient-shadow grid max-h-[min(var(--available-height),calc(100dvh-1rem))] w-72 max-w-[min(320px,calc(100vw-32px))] auto-rows-max overflow-y-auto overscroll-contain gap-1 rounded-2xl bg-card p-2">
            <p className="px-2 py-1 text-[10px] font-medium tracking-[.12em] uppercase text-text-tertiary">
              {consoleT('switchWorkspace')}
            </p>
            <Menu.Item
              render={<Link href={personalConsoleDashboardHref} />}
              onClick={selectLink}
              className={cn(
                'flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-xs outline-none data-highlighted:bg-secondary',
                workspace.kind === 'personal' && 'bg-secondary',
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <WorkspaceAvatar isTeam={false} name={consoleT('personalSpace')} />
                <span className="truncate font-medium text-foreground">
                  {consoleT('personalSpace')}
                </span>
              </span>
              {workspace.kind === 'personal' && (
                <Icon name="check" className="shrink-0 text-foreground [&_svg]:size-3.5" />
              )}
            </Menu.Item>
            <p className="mt-1 px-2 py-1 text-[10px] font-medium tracking-[.12em] uppercase text-text-tertiary">
              {consoleT('teamSpaces')}
            </p>
            <WorkspaceTeamList
              teamsData={state.teamsData}
              page={page}
              activeTeamId={workspace.kind === 'team' ? workspace.teamId : undefined}
              loading={state.loading}
              hasError={state.hasError}
              onSelect={selectLink}
              onPageChange={setPage}
              onRetry={state.retry}
            />
            <div className="mt-1 border-t pt-1">
              <Menu.Item
                render={<Link href={getConsoleHref('teams')} />}
                onClick={selectLink}
                className="flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-xs outline-none data-highlighted:bg-secondary"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="grid size-7 shrink-0 place-items-center rounded-lg border border-blue-200 bg-blue-50 text-blue-700 dark:border-border dark:bg-surface-container dark:text-brand"
                  >
                    <Icon name="mail" className="[&_svg]:size-3.5" />
                  </span>
                  <span className="truncate font-medium text-foreground">{teamsT('received')}</span>
                </span>
                {state.pendingBadge && (
                  <Badge className="min-h-5 rounded-full bg-primary px-1.5 py-0 text-[10px] font-semibold text-primary-foreground tabular-nums">
                    {state.pendingBadge}
                  </Badge>
                )}
              </Menu.Item>
            </div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
