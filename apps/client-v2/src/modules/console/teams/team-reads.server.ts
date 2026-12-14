import 'server-only';
import { asText, atomsToMicroCredits, safeBigInt } from '../../../lib/console-api/atoms';
import {
  readConsoleAccountContext,
  type ConsoleOrgSummary,
  type ConsoleRequest,
} from '../service/server';
import type { AuthResult } from '../../auth';
import { isRecord } from '../../../lib/validation';
import type { TeamData, TeamRead, TeamReadInput } from './team-contract';
import {
  readEnterpriseMemberRequests,
  readEnterpriseUsageSummary,
  readEnterpriseUsageTrend,
} from './team-analytics-reads.server';
import {
  aggregateMemberAllocations,
  mapTeamInvStatus,
  mapTeamKeyItem,
  mapTeamMemberItem,
  mapTeamRole,
  mapTeamStatus,
  readTeamRows,
  resolveEnterpriseOrg,
  toTeamIso,
} from './team-reads-mappers.server';

export { resolveEnterpriseOrg };

interface ScopedContext {
  teamId: string;
  billingAccountId: string;
  currency: string;
  org: ConsoleOrgSummary;
  userId: string;
  input: TeamReadInput;
}

function readCapabilities(): Promise<AuthResult<TeamData<'capabilities'>>> {
  return Promise.resolve({
    ok: true,
    data: {
      enabled: true,
      workspace_read: true,
      funding: true,
      funding_history_read: true,
      member_account_read: true,
      invitations: true,
      key_management: true,
      enterprise_keys: true,
      enterprise_streaming: true,
      usage: true,
    },
  });
}

async function readWorkspaces(
  request: ConsoleRequest,
  input: TeamReadInput,
): Promise<AuthResult<TeamData<'workspaces'>>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const page = input.page ?? 1;
  const pageSize = 20;
  const enterprises = ctx.data.organizations.filter((o) => o.kind === 'ENTERPRISE');
  const slice = enterprises.slice((page - 1) * pageSize, page * pageSize);
  return {
    ok: true,
    data: {
      personal: { workspace_type: 'personal', team_id: null, role: 'owner' },
      teams_available: true,
      teams: {
        page,
        page_size: pageSize,
        has_more: page * pageSize < enterprises.length,
        items: slice.map((org) => ({
          workspace_type: 'team',
          team_id: org.org_id,
          name: org.name,
          role: mapTeamRole(org.role),
          status: mapTeamStatus(org.status),
        })),
      },
    },
  };
}

async function readReceived(
  request: ConsoleRequest,
  input: TeamReadInput,
): Promise<AuthResult<TeamData<'received'>>> {
  const page = input.page ?? 1;
  const pageSize = 20;
  const res = await request({
    path: '/api/v1/invitations/received',
    query: { limit: String(pageSize), offset: String((page - 1) * pageSize) },
  });
  if (!res.ok) return res;
  const rows = readTeamRows(res.data);
  return {
    ok: true,
    data: {
      page,
      page_size: pageSize,
      has_more: rows.length === pageSize,
      items: rows
        .filter((r) => typeof r.id === 'string' && typeof r.org_id === 'string')
        .map((r) => ({
          invitation_id: asText(r.id),
          team_id: asText(r.org_id),
          target_user_id: asText(r.email ?? r.org_name, 'member'),
          status: mapTeamInvStatus(r.status),
          version: '1',
          created_at: toTeamIso(r.created_at),
          expires_at: toTeamIso(r.expires_at),
        })),
    },
  };
}

async function readAccount(
  request: ConsoleRequest,
  ctx: ScopedContext,
): Promise<AuthResult<TeamData<'account'>>> {
  const walletRes = await request({
    path: `/api/v1/billing-accounts/${ctx.billingAccountId}/wallet`,
  });
  const wallet = walletRes.ok && isRecord(walletRes.data) ? walletRes.data : {};
  const myMemberId = ctx.org.member_id ?? ctx.userId;
  return {
    ok: true,
    data: {
      member_id: myMemberId,
      role: mapTeamRole(ctx.org.role),
      status: 'active',
      version: '1',
      account_provisioned: true,
      available_quota: atomsToMicroCredits(
        asText(wallet.self_member_available_atoms, '0'),
        ctx.currency,
      ),
      used_quota: atomsToMicroCredits(asText(wallet.self_member_spent_atoms, '0'), ctx.currency),
      held_quota: atomsToMicroCredits(asText(wallet.self_member_reserved_atoms, '0'), ctx.currency),
      team_id: ctx.teamId,
      team_status: mapTeamStatus(ctx.org.status),
      team_version: '1',
      quota_per_usd: '1000000',
    },
  };
}

async function readFunds(
  request: ConsoleRequest,
  ctx: ScopedContext,
): Promise<AuthResult<TeamData<'funds'>>> {
  const walletRes = await request({
    path: `/api/v1/billing-accounts/${ctx.billingAccountId}/wallet`,
  });
  if (!walletRes.ok) return walletRes;
  const wallet = isRecord(walletRes.data) ? walletRes.data : {};
  const poolAtoms = safeBigInt(
    wallet.assignable_atoms ?? wallet.available_atoms ?? wallet.balance_atoms ?? '0',
  );
  const membersAvailAtoms = safeBigInt(wallet.member_available_atoms ?? '0');
  const membersUsedAtoms = safeBigInt(wallet.member_spent_atoms ?? '0');
  const poolMicro = atomsToMicroCredits(poolAtoms, ctx.currency);
  const membersAvailMicro = atomsToMicroCredits(membersAvailAtoms, ctx.currency);
  return {
    ok: true,
    data: {
      team_id: ctx.teamId,
      quota_per_usd: '1000000',
      pool_available_quota: poolMicro,
      members_available_quota: membersAvailMicro,
      total_available_quota: (BigInt(poolMicro) + BigInt(membersAvailMicro)).toString(),
      members_used_quota: atomsToMicroCredits(membersUsedAtoms, ctx.currency),
    },
  };
}

async function readMembers(
  request: ConsoleRequest,
  ctx: ScopedContext,
): Promise<AuthResult<TeamData<'members'>>> {
  const page = ctx.input.page ?? 1;
  const pageSize = 20;
  const [membersRes, allocsRes] = await Promise.all([
    request({ path: `/api/v1/orgs/${ctx.teamId}/members` }),
    request({
      path: `/api/v1/billing-accounts/${ctx.billingAccountId}/member-allocations`,
      query: { limit: '200', offset: '0' },
    }),
  ]);
  if (!membersRes.ok) return membersRes;
  const members = readTeamRows(membersRes.data);
  const quotas = aggregateMemberAllocations(allocsRes.ok ? readTeamRows(allocsRes.data) : []);
  const slice = members.slice((page - 1) * pageSize, page * pageSize);
  return {
    ok: true,
    data: {
      page,
      page_size: pageSize,
      has_more: page * pageSize < members.length,
      team_id: ctx.teamId,
      items: slice.map((m) =>
        mapTeamMemberItem(m, { teamId: ctx.teamId, quotas, currency: ctx.currency }),
      ),
    },
  };
}

async function readInvitations(
  request: ConsoleRequest,
  ctx: ScopedContext,
): Promise<AuthResult<TeamData<'invitations'>>> {
  const page = ctx.input.page ?? 1;
  const pageSize = 20;
  const res = await request({ path: `/api/v1/orgs/${ctx.teamId}/invitations` });
  if (!res.ok) return res;
  const rows = readTeamRows(res.data);
  const slice = rows.slice((page - 1) * pageSize, page * pageSize);
  return {
    ok: true,
    data: {
      page,
      page_size: pageSize,
      has_more: page * pageSize < rows.length,
      team_id: ctx.teamId,
      items: slice.map((r) => ({
        invitation_id: asText(r.id),
        team_id: ctx.teamId,
        target_user_id: asText(r.email, 'member'),
        target_username: typeof r.email === 'string' ? r.email : null,
        status: mapTeamInvStatus(r.status),
        version: '1',
        created_at: toTeamIso(r.created_at),
        expires_at: toTeamIso(r.expires_at),
      })),
    },
  };
}

async function readKeys(
  request: ConsoleRequest,
  ctx: ScopedContext,
): Promise<AuthResult<TeamData<'keys'>>> {
  const page = ctx.input.page ?? 1;
  const pageSize = 20;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.billingAccountId}/api-keys`,
    query: {
      limit: String(pageSize),
      offset: String((page - 1) * pageSize),
      include_spend: 'true',
    },
  });
  if (!res.ok) return res;
  const rows = readTeamRows(res.data);
  const total = isRecord(res.data) && res.data.total != null ? Number(res.data.total) : rows.length;
  const fallbackMemberId = ctx.org.member_id ?? ctx.userId;
  return {
    ok: true,
    data: {
      page,
      page_size: pageSize,
      has_more: page * pageSize < total,
      team_id: ctx.teamId,
      items: rows.map((k) =>
        mapTeamKeyItem(k, { teamId: ctx.teamId, fallbackMemberId, userId: ctx.userId }),
      ),
    },
  };
}

async function readHistory(
  request: ConsoleRequest,
  ctx: ScopedContext,
): Promise<AuthResult<TeamData<'history'>>> {
  const page = ctx.input.page ?? 1;
  const pageSize = 20;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.billingAccountId}/member-allocations`,
    query: { limit: String(pageSize), offset: String((page - 1) * pageSize) },
  });
  if (!res.ok) return res;
  const rows = readTeamRows(res.data);
  return {
    ok: true,
    data: {
      page,
      page_size: pageSize,
      has_more: rows.length === pageSize,
      team_id: ctx.teamId,
      items: rows.map((r) => ({
        operation_id: asText(r.id),
        team_id: ctx.teamId,
        member_id: typeof r.member_id === 'string' ? r.member_id : null,
        kind: r.status === 'REVOKED' || Boolean(r.revoked_at) ? 'reclaim' : 'allocate',
        amount_quota: atomsToMicroCredits(asText(r.amount_atoms, '0'), ctx.currency),
        reference: asText(r.reason ?? r.external_ref),
        created_at: toTeamIso(r.created_at),
        member_username: typeof r.member_email === 'string' ? r.member_email : null,
      })),
    },
  };
}

function readWorkspaceInfo(ctx: ScopedContext): Promise<AuthResult<TeamData<'workspace'>>> {
  return Promise.resolve({
    ok: true,
    data: {
      workspace_type: 'team',
      team_id: ctx.org.org_id,
      name: ctx.org.name,
      role: mapTeamRole(ctx.org.role),
      status: mapTeamStatus(ctx.org.status),
    },
  });
}

type ScopedRead = Exclude<TeamRead, 'capabilities' | 'workspaces' | 'received'>;
type ScopedHandlerMap = {
  [K in ScopedRead]: (
    request: ConsoleRequest,
    ctx: ScopedContext,
  ) => Promise<AuthResult<TeamData<K>>>;
};

const scopedHandlers: ScopedHandlerMap = {
  workspace: (_request, ctx) => readWorkspaceInfo(ctx),
  account: readAccount,
  funds: readFunds,
  members: readMembers,
  invitations: readInvitations,
  keys: readKeys,
  history: readHistory,
  memberRequests: readEnterpriseMemberRequests,
  usageTrend: readEnterpriseUsageTrend,
  usage: readEnterpriseUsageSummary,
};

type GlobalHandlerMap = {
  [K in TeamRead]: (
    request: ConsoleRequest,
    input: TeamReadInput,
  ) => Promise<AuthResult<TeamData<K>>>;
};

function makeScopedDispatcher<K extends ScopedRead>(kind: K) {
  return async (
    request: ConsoleRequest,
    input: TeamReadInput,
  ): Promise<AuthResult<TeamData<K>>> => {
    const { teamId } = input;
    if (!teamId) return { ok: false, error: { kind: 'validation' } };
    const resolved = await resolveEnterpriseOrg(request, teamId);
    if (!resolved.ok) return resolved;
    return scopedHandlers[kind](request, { ...resolved.data, teamId, input });
  };
}

const allHandlers: GlobalHandlerMap = {
  capabilities: () => readCapabilities(),
  workspaces: readWorkspaces,
  received: readReceived,
  workspace: makeScopedDispatcher('workspace'),
  account: makeScopedDispatcher('account'),
  funds: makeScopedDispatcher('funds'),
  members: makeScopedDispatcher('members'),
  invitations: makeScopedDispatcher('invitations'),
  keys: makeScopedDispatcher('keys'),
  history: makeScopedDispatcher('history'),
  memberRequests: makeScopedDispatcher('memberRequests'),
  usageTrend: makeScopedDispatcher('usageTrend'),
  usage: makeScopedDispatcher('usage'),
};

export function readConsoleTeamResource<Kind extends TeamRead>(
  request: ConsoleRequest,
  kind: Kind,
  input: TeamReadInput,
): Promise<AuthResult<TeamData<Kind>>> {
  return allHandlers[kind](request, input);
}
