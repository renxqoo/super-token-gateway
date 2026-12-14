'use client';

import { QueryReadError, readQueryResult, useAccountQueryScope } from '../../../lib/query';
import { useConsoleQuery } from '../account/query';
import { teamReadSchema, type TeamData, type TeamRead, type TeamReadInput } from './team-contract';

export function useTeamQuery<R extends TeamRead>(
  kind: R,
  input: TeamReadInput = {},
  enabled = true,
) {
  const { owner } = useAccountQueryScope();
  const prefix = kind === 'workspace' || input.teamId ? input.teamId : null;
  const refreshManually = kind === 'usage' || kind === 'usageTrend' || kind === 'memberRequests';
  return useConsoleQuery<TeamData<R>>({
    queryKey: ['teams', owner?.issuer, owner?.id, prefix, kind, input],
    enabled: enabled && !!owner?.issuer,
    gcTime: 0,
    staleTime: kind === 'capabilities' ? 30000 : 0,
    refetchOnWindowFocus: refreshManually ? false : undefined,
    refetchOnReconnect: refreshManually ? false : undefined,
    queryFn: ({ signal }) => {
      if (!owner?.issuer) throw new QueryReadError({ kind: 'aborted' });
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined && value !== '') search.set(key, String(value));
      }
      const query = search.toString();
      return readQueryResult(`/api/console/teams/${kind}${query ? `?${query}` : ''}`, {
        signal,
        retry: refreshManually ? false : undefined,
        init: { headers: { 'X-OneAster-Owner': owner.id, 'X-OneAster-Issuer': owner.issuer } },
        parse: (value) => teamReadSchema(kind).parse(value),
      });
    },
  });
}

export function canReadWorkspaces(capabilities: ReturnType<typeof useTeamQuery<'capabilities'>>) {
  return !capabilities.error && !!capabilities.data?.enabled && capabilities.data.workspace_read;
}

export function canReceiveInvitations(
  capabilities: ReturnType<typeof useTeamQuery<'capabilities'>>,
) {
  return !capabilities.error && !!capabilities.data?.enabled && capabilities.data.invitations;
}

export function useTeamWorkspace(teamId?: string) {
  const capabilities = useTeamQuery('capabilities', {}, !!teamId);
  const enabled = canReadWorkspaces(capabilities);
  const workspace = useTeamQuery('workspace', { teamId }, !!teamId && enabled);
  const team = workspace.error ? undefined : workspace.data;
  const account = useTeamQuery(
    'account',
    { teamId },
    !!team && !!capabilities.data?.member_account_read && enabled,
  );
  return {
    capabilities: capabilities.error ? undefined : capabilities.data,
    team,
    account,
    enabled,
    error: capabilities.error ?? workspace.error,
    pending: capabilities.isFetching || workspace.isFetching,
    refresh: capabilities.error ? capabilities.refresh : workspace.refresh,
  };
}

export function useTeamRefresh() {
  const scope = useAccountQueryScope();
  return (teamId?: string, received = teamId === undefined) => {
    if (!scope.capture()() || !scope.owner) return;
    const { id, issuer } = scope.owner;
    void scope.client.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey.includes('teams') &&
        queryKey.includes(id) &&
        queryKey.includes(issuer) &&
        (queryKey.includes('workspaces') ||
          (teamId !== undefined && queryKey.includes(teamId)) ||
          (received && queryKey.includes('received'))),
    });
  };
}
