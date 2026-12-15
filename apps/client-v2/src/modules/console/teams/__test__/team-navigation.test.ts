import { expect, test } from 'vitest';
import type { TeamData, TeamWorkspace } from '../team-contract';
import { teamSectionAccess } from '../team-navigation';

const team: TeamWorkspace = {
  workspace_type: 'team',
  team_id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
  name: 'North Studio',
  status: 'active',
  role: 'team_leader',
};

const capabilities: TeamData<'capabilities'> = {
  enabled: true,
  workspace_read: true,
  funding: true,
  funding_history_read: true,
  member_account_read: true,
  invitations: true,
  key_management: true,
  enterprise_keys: true,
  enterprise_streaming: false,
  usage: true,
};

function leaderSections(status: 'active' | 'suspended') {
  const access = teamSectionAccess(team, capabilities, {
    team_id: team.team_id,
    team_status: 'active',
    team_version: '1',
    member_id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',
    role: 'team_leader',
    status,
    version: '2',
    account_provisioned: true,
    available_quota: '1500000',
    used_quota: '300000',
    quota_per_usd: '1000000',
  });
  return Object.entries(access)
    .filter(([, allowed]) => allowed)
    .map(([section]) => section);
}

test('an active leader can reach credit allocation, invitations and team usage', () => {
  expect(leaderSections('active')).toEqual(
    expect.arrayContaining(['members', 'invitations', 'usage', 'history']),
  );
});

test('a suspended leader can reach their own credits and cannot reach leader-only sections', () => {
  expect(leaderSections('suspended').toSorted()).toEqual(['overview']);
});

test('an ordinary team member sees their credits when the Gateway exposes their account', () => {
  const member: TeamWorkspace = { ...team, role: 'team_member' };
  expect(teamSectionAccess(member, capabilities)).toMatchObject({ overview: true, usage: false });
  expect(teamSectionAccess(member, { ...capabilities, member_account_read: false }).overview).toBe(
    false,
  );
});

test('a confirmed team leader can use the report while the separate member-account read is unavailable', () => {
  expect(teamSectionAccess(team, { ...capabilities, member_account_read: false }).usage).toBe(true);
});
