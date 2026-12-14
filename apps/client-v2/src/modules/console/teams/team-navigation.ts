import type { TeamData, TeamSection, TeamWorkspace } from './team-contract';

export function shortTeamId(id: string) {
  return id.slice(-8);
}

export function preferredTeamWorkspace(teams: readonly TeamWorkspace[]) {
  return teams.find((team) => team.role === 'team_leader' && team.status === 'active') ?? teams[0];
}

export function teamSectionAccess(
  team: TeamWorkspace,
  capabilities: TeamData<'capabilities'>,
  account?: TeamData<'account'>,
) {
  const leader = team.role === 'team_leader' && (!account || account.status === 'active');
  return {
    overview: capabilities.member_account_read,
    members: leader && team.status === 'active' && capabilities.funding,
    invitations: leader && team.status === 'active' && capabilities.invitations,
    usage: leader && capabilities.usage,
    history: leader && capabilities.funding_history_read,
  } satisfies Record<TeamSection, boolean>;
}
