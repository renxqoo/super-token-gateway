import 'server-only';
import type { ConsoleRequest } from '../service/server';
import { isRecord } from '../../../lib/validation';
import type { InvitationMutation, TeamOperationMode, TeamOperationResult } from './team-contract';

async function sendInvite(
  request: ConsoleRequest,
  input: Extract<InvitationMutation, { kind: 'invite' }>,
): Promise<TeamOperationResult> {
  const target = 'username' in input ? input.username.trim() : input.userId.trim();
  const res = await request({
    path: `/api/v1/orgs/${input.teamId}/invitations`,
    method: 'POST',
    body: { email: target, role: 'DEVELOPER' },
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

async function revokeInvite(
  request: ConsoleRequest,
  input: Extract<InvitationMutation, { kind: 'revokeInvitation' }>,
): Promise<TeamOperationResult> {
  const res = await request({
    path: `/api/v1/orgs/${input.teamId}/invitations/${input.invitationId}`,
    method: 'DELETE',
    idempotencyKey: input.operationId,
  });
  if (!res.ok) return res;
  return {
    ok: true,
    data: {
      operationId: input.operationId,
      teamId: input.teamId,
      resourceId: input.invitationId,
    },
  };
}

export async function writeInvitation(
  request: ConsoleRequest,
  input: InvitationMutation,
  _mode: TeamOperationMode,
): Promise<TeamOperationResult> {
  if (input.kind === 'invite') return sendInvite(request, input);
  if (input.kind === 'revokeInvitation') return revokeInvite(request, input);
  const res = await request({
    path: `/api/v1/invitations/by-id/${input.invitationId}/accept`,
    method: 'POST',
    idempotencyKey: input.operationId,
  });
  if (!res.ok) return res;
  const orgId =
    isRecord(res.data) && typeof res.data.org_id === 'string'
      ? res.data.org_id
      : input.invitationId;
  return {
    ok: true,
    data: { operationId: input.operationId, teamId: orgId, resourceId: input.invitationId },
  };
}
