import 'server-only';
import { microCreditsToAtoms } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import type { ConsoleRequest } from '../service/server';
import { isRecord } from '../../../lib/validation';
import {
  teamId as teamIdSchema,
  teamMutation,
  hasSensitiveTeamKeyInput,
  isInvitationMutation,
  isTeamRead,
  type TeamData,
  type TeamMutation,
  type TeamOperationMode,
  type TeamOperationResult,
  type TeamRead,
  type TeamReadInput,
} from './team-contract';
import { writeInvitation } from './team-invitation.server';
import { readTeamQuery } from './team-read-range.server';
import { readConsoleTeamResource, resolveEnterpriseOrg } from './team-reads.server';

export { preferredTeamWorkspace } from './team-navigation';
export { parseTeamUsageLocation } from './team-read-range.server';

const paged = new Set<TeamRead>([
  'workspaces',
  'received',
  'members',
  'invitations',
  'keys',
  'history',
  'memberRequests',
]);

function validParameters(params: URLSearchParams, allowed: string[]) {
  for (const name of params.keys()) {
    if (!allowed.includes(name) || params.getAll(name).length !== 1) return false;
  }
  return true;
}

function allowedReadParameters(kind: TeamRead, scoped: boolean, hasPage: boolean) {
  const allowed: string[] = [];
  if (scoped) allowed.push('teamId');
  if (hasPage) allowed.push('page');
  if (kind === 'usage' || kind === 'usageTrend') allowed.push('start', 'end', 'model');
  if (kind === 'memberRequests') allowed.push('start', 'end', 'size');
  return allowed;
}

export function teamReadParameters(kind: string, params: URLSearchParams) {
  if (!isTeamRead(kind)) return null;
  const scoped = !['capabilities', 'workspaces', 'received'].includes(kind);
  const hasPage = paged.has(kind);
  if (!validParameters(params, allowedReadParameters(kind, scoped, hasPage))) return null;
  const id = teamIdSchema.safeParse(params.get('teamId'));
  if (scoped && !id.success) return null;
  const query = readTeamQuery(kind, params, hasPage);
  if (!query) return null;
  return {
    kind,
    input: {
      ...query,
      ...(id.success ? { teamId: id.data } : {}),
    },
  };
}

export function readTeam<Kind extends TeamRead>(
  request: ConsoleRequest,
  kind: Kind,
  input: TeamReadInput = {},
): Promise<AuthResult<TeamData<Kind>>> {
  return readConsoleTeamResource(request, kind, input);
}

async function allocateQuota(
  request: ConsoleRequest,
  input: Extract<TeamMutation, { kind: 'allocate' }>,
  target: { billingAccountId: string; currency: string },
): Promise<TeamOperationResult> {
  const amountAtoms = microCreditsToAtoms(input.amount.replace('.', ''), target.currency);
  const res = await request({
    path: `/api/v1/billing-accounts/${target.billingAccountId}/member-allocations`,
    method: 'POST',
    body: {
      operation_id: input.operationId,
      member_id: input.memberId,
      amount_atoms: amountAtoms,
      expires_at: null,
      reason: input.reference.trim() || 'Quota allocation',
    },
    idempotencyKey: input.operationId,
  });
  if (!res.ok) return res;
  const id =
    isRecord(res.data) && typeof res.data.id === 'string' ? res.data.id : input.operationId;
  return {
    ok: true,
    data: { operationId: input.operationId, teamId: input.teamId, resourceId: id },
  };
}

async function reclaimQuota(
  request: ConsoleRequest,
  input: Extract<TeamMutation, { kind: 'reclaim' }>,
  billingAccountId: string,
): Promise<TeamOperationResult> {
  const listRes = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/member-allocations`,
    query: { member_id: input.memberId, limit: '50' },
  });
  if (!listRes.ok) return listRes;
  const rows =
    isRecord(listRes.data) && Array.isArray(listRes.data.items)
      ? listRes.data.items.filter(isRecord)
      : [];
  const activeLot = rows.find((r) => !r.revoked_at && typeof r.id === 'string');
  const lotId = typeof activeLot?.id === 'string' ? activeLot.id : null;
  if (!lotId) {
    return {
      ok: false,
      error: { kind: 'business', message: 'No active quota allocation lot found to reclaim' },
    };
  }
  const revokeRes = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/member-allocations/${lotId}/revoke`,
    method: 'POST',
    body: {
      operation_id: input.operationId,
      reason: input.reference.trim() || 'Quota reclaim',
    },
    idempotencyKey: input.operationId,
  });
  if (!revokeRes.ok) return revokeRes;
  return {
    ok: true,
    data: { operationId: input.operationId, teamId: input.teamId, resourceId: lotId },
  };
}

async function createTeamKey(
  request: ConsoleRequest,
  input: Extract<TeamMutation, { kind: 'createKey' }>,
  billingAccountId: string,
): Promise<TeamOperationResult> {
  let expiresAt: string | null = null;
  if (input.expiresAt && input.expiresAt !== 'never') {
    const sec = Number(input.expiresAt);
    if (Number.isFinite(sec) && sec > 0) expiresAt = new Date(sec * 1000).toISOString();
  }
  const res = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/api-keys`,
    method: 'POST',
    body: { name: input.name, models: input.models, expires_at: expiresAt },
    idempotencyKey: input.operationId,
  });
  if (!res.ok) return res;
  if (!isRecord(res.data) || typeof res.data.id !== 'string') {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  return {
    ok: true,
    data: {
      operationId: input.operationId,
      teamId: input.teamId,
      resourceId: res.data.id,
      ...(typeof res.data.key === 'string' ? { secret: res.data.key } : {}),
    },
  };
}

async function executeTeamWrite(
  request: ConsoleRequest,
  raw: unknown,
  mode: TeamOperationMode,
): Promise<TeamOperationResult> {
  const parsed = teamMutation.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: { kind: 'validation' }, writeAttempted: false };
  }
  const input = parsed.data;
  if (hasSensitiveTeamKeyInput(input)) {
    return {
      ok: false,
      error: { kind: 'validation', upstreamCode: 'team_sensitive_key_input' },
      writeAttempted: false,
    };
  }
  if (isInvitationMutation(input)) return writeInvitation(request, input, mode);
  const resolved = await resolveEnterpriseOrg(request, input.teamId);
  if (!resolved.ok) return resolved;
  const { billingAccountId, currency } = resolved.data;
  if (input.kind === 'allocate')
    return allocateQuota(request, input, { billingAccountId, currency });
  if (input.kind === 'reclaim') return reclaimQuota(request, input, billingAccountId);
  if (input.kind === 'createKey') return createTeamKey(request, input, billingAccountId);
  const revokeKeyRes = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/api-keys/${input.keyId}`,
    method: 'DELETE',
    idempotencyKey: input.operationId,
  });
  if (!revokeKeyRes.ok) return revokeKeyRes;
  return {
    ok: true,
    data: { operationId: input.operationId, teamId: input.teamId, resourceId: input.keyId },
  };
}

export function writeTeam(
  request: ConsoleRequest,
  raw: unknown,
  mode: TeamOperationMode = 'new',
): Promise<TeamOperationResult> {
  return executeTeamWrite(request, raw, mode);
}

export function createTeamsService(request: ConsoleRequest) {
  return {
    read<Kind extends TeamRead>(
      kind: Kind,
      input: TeamReadInput = {},
    ): Promise<AuthResult<TeamData<Kind>>> {
      return readConsoleTeamResource(request, kind, input);
    },
    write: (raw: TeamMutation, mode: TeamOperationMode = 'new') =>
      executeTeamWrite(request, raw, mode),
  };
}
