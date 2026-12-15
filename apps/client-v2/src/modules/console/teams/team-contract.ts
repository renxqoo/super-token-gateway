import { z } from 'zod';
import { isUuid } from '../../../lib/validation';
import type { AuthResult } from '../../auth';

export const teamId = z.string().refine((value) => isUuid(value) && value === value.toLowerCase());
export const teamQuota = z
  .string()
  .regex(/^(0|[1-9]\d{0,15})$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 9007199254740991n));
const userId = z.string().min(1).max(254);
const username = z
  .string()
  .transform((value) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''))
  .refine(
    (value) =>
      value.length > 0 && Array.from(value).length <= 254 && !/[\p{Cc}\p{Cs}]/u.test(value),
  );
const optionalUsername = username.nullish().catch(null);
const version = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 9223372036854775807n));
const timestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));
const unix = z
  .string()
  .regex(/^[1-9]\d{0,11}$/)
  .refine((value) => Number(value) <= 253402300799);
export const perpetualTeamKeyExpiry = '0';
export const teamMemberRequestsPageSize = 100;
const name = z.string().min(1).max(400);
const teamStatus = z.enum(['draft', 'active', 'suspending', 'suspended']);
const role = z.enum(['team_leader', 'team_member']);
const quotaScale = z.literal('1000000');
const pageFields = {
  page: z.number().int().min(1).max(10000),
  page_size: z.number().int().min(1).max(100),
  has_more: z.boolean(),
};

const workspace = z.object({
  workspace_type: z.literal('team'),
  team_id: teamId,
  name,
  role,
  status: teamStatus,
});
const member = z.object({
  member_id: teamId,
  role,
  status: z.enum(['provisioning', 'active', 'suspended', 'removed']),
  version,
  account_provisioned: z.boolean(),
  available_quota: teamQuota.nullable(),
  used_quota: teamQuota.nullable(),
});
function validMember(value: z.infer<typeof member>) {
  return value.account_provisioned
    ? value.available_quota !== null && value.used_quota !== null
    : value.available_quota === null && value.used_quota === null;
}

export const teamInvitation = z.object({
  invitation_id: teamId,
  team_id: teamId,
  target_user_id: userId,
  status: z.enum(['pending', 'expired', 'accepted', 'revoked']),
  version,
  created_at: timestamp,
  expires_at: timestamp,
});

const key = z.object({
  key_id: teamId,
  team_id: teamId,
  member_id: teamId,
  login_user_id: userId,
  name: z.string().min(1),
  models: z.array(z.string()),
  expires_at: z.union([z.literal(perpetualTeamKeyExpiry), unix]),
  status: z.enum(['active', 'expired', 'revoked']),
  version,
});

const usageCounter = z.string().regex(/^(0|[1-9]\d*)$/);

export const teamUsageMetrics = z.object({
  record_count: usageCounter,
  charged_quota: usageCounter,
  input_tokens: usageCounter,
  output_tokens: usageCounter,
});

const memberDisplayName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\p{Cc}\p{Cs}\uFFFD]/u.test(value))
  .nullish()
  .catch(null);

const teamMemberFundingKinds = ['allocate', 'reclaim'] as const;
export const teamFundingHistoryKinds = ['grant', 'deduct', ...teamMemberFundingKinds] as const;
const fundOperation = z.object({
  operation_id: teamId,
  team_id: teamId,
  member_id: teamId.nullable(),
  kind: z.enum(['grant', ...teamMemberFundingKinds]),
  amount_quota: teamQuota,
  reference: z.string(),
  created_at: timestamp,
});

const requestTimestamp = z.iso.datetime({ offset: true });
const memberRequest = z.object({
  request_id: teamId,
  team_id: teamId,
  member_id: teamId,
  key_id: teamId.nullable(),
  model: z.string().min(1).max(200).nullable(),
  state: z.enum(['reserved', 'dispatched', 'succeeded', 'rejected', 'settled', 'released']),
  reserved_quota: teamQuota,
  charged_quota: teamQuota.nullable(),
  input_tokens: teamQuota.nullable(),
  output_tokens: teamQuota.nullable(),
  created_at: requestTimestamp,
  dispatched_at: requestTimestamp.nullable(),
  finalized_at: requestTimestamp.nullable(),
  quota_per_usd: quotaScale,
});
const memberRequestList = z
  .object({
    team_id: teamId,
    member_id: teamId,
    quota_per_usd: quotaScale,
    items: z.array(memberRequest).max(teamMemberRequestsPageSize),
    ...pageFields,
    start_timestamp: unix,
    end_timestamp: unix,
    timestamp_basis: z.literal('request_created_at'),
  })
  .refine(({ team_id, member_id, items, page_size, has_more, start_timestamp, end_timestamp }) => {
    const start = Number(start_timestamp) * 1000;
    const end = Number(end_timestamp) * 1000;
    return (
      start < end &&
      items.length <= page_size &&
      (!has_more || items.length === page_size) &&
      items.every((row) => {
        const created = Date.parse(row.created_at);
        return (
          row.team_id === team_id &&
          row.member_id === member_id &&
          created >= start &&
          created < end
        );
      })
    );
  });

export const teamReads = {
  capabilities: z.object({
    enabled: z.boolean(),
    workspace_read: z.boolean(),
    funding: z.boolean(),
    funding_history_read: z.boolean(),
    member_account_read: z.boolean(),
    invitations: z.boolean(),
    key_management: z.boolean(),
    enterprise_keys: z.boolean(),
    enterprise_streaming: z.boolean(),
    usage: z.boolean(),
  }),
  workspaces: z.object({
    personal: z.object({
      workspace_type: z.literal('personal'),
      team_id: z.null(),
      role: z.literal('owner'),
    }),
    teams_available: z.boolean(),
    teams: z.object({ ...pageFields, items: z.array(workspace) }),
  }),
  workspace,
  account: member
    .extend({
      held_quota: teamQuota.nullable().optional(),
      team_id: teamId,
      team_status: teamStatus,
      team_version: version,
      quota_per_usd: quotaScale,
    })
    .refine(
      (value) =>
        validMember(value) &&
        (value.held_quota === undefined ||
          (value.account_provisioned ? value.held_quota !== null : value.held_quota === null)),
    ),
  funds: z.object({
    team_id: teamId,
    quota_per_usd: quotaScale,
    pool_available_quota: teamQuota,
    members_available_quota: teamQuota,
    total_available_quota: teamQuota,
    members_used_quota: teamQuota,
  }),
  members: z.object({
    ...pageFields,
    team_id: teamId,
    items: z.array(member.extend({ display_name: memberDisplayName }).refine(validMember)),
  }),
  invitations: z.object({
    ...pageFields,
    team_id: teamId,
    items: z.array(teamInvitation.extend({ target_username: optionalUsername })),
  }),
  received: z.object({ ...pageFields, items: z.array(teamInvitation) }),
  keys: z.object({ ...pageFields, team_id: teamId, items: z.array(key) }),
  history: z.object({
    ...pageFields,
    team_id: teamId,
    items: z.array(
      fundOperation.extend({
        kind: z.enum(teamFundingHistoryKinds),
        member_username: optionalUsername,
      }),
    ),
  }),
  memberRequests: memberRequestList,
  usage: z.object({
    team_id: teamId,
    team_status: teamStatus,
    team_version: version,
    start_timestamp: unix,
    end_timestamp: unix,
    quota_per_usd: quotaScale,
    source: z.strictObject({
      name: z.literal('enterprise_settlement_receipts'),
      ledger: z.literal(true),
      refunds_included: z.literal(false),
      completeness: z.literal('successful_dispatch_results_only'),
    }),
    has_records: z.boolean(),
    time_series: z.boolean(),
    summary: teamUsageMetrics,
    by_model: z.array(teamUsageMetrics.extend({ model: z.string().min(1).max(200) })),
    by_member: z.array(
      teamUsageMetrics.extend({ member_id: teamId, display_name: memberDisplayName }),
    ),
  }),
  usageTrend: z.object({
    team_id: teamId,
    start_timestamp: unix,
    end_timestamp: unix,
    granularity: z.enum(['hour', 'day']),
    summary: teamUsageMetrics,
    series: z.array(
      teamUsageMetrics.extend({
        start_timestamp: unix,
        end_timestamp: unix,
      }),
    ),
  }),
};

export type TeamRead = keyof typeof teamReads;
export type TeamData<R extends TeamRead> = z.infer<(typeof teamReads)[R]>;
export interface TeamReadInput {
  teamId?: string;
  page?: number;
  size?: number;
  start?: string;
  end?: string;
  model?: string;
}
export type TeamMember = TeamData<'members'>['items'][number];
export type TeamInvitation = z.infer<typeof teamInvitation>;
export type TeamKey = z.infer<typeof key>;
export type TeamWorkspace = z.infer<typeof workspace>;

const sensitiveNote =
  /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|bearer\s|\b(?:sk[-_]|oatk_)|\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|authorization|dsn)\s*[:=]|\beyJ[A-Za-z0-9_-]*\.|-----BEGIN)/i;
const reference = name
  .transform((value) => value.trim())
  .refine(
    (value) =>
      Array.from(value).length > 0 &&
      Array.from(value).length <= 200 &&
      !/[\p{Cc}\p{Cs}\uFFFD]/u.test(value) &&
      !sensitiveNote.test(value),
  );
const credits = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,11})\.\d{4}$/)
  .pipe(
    z.string().refine((value) => {
      const quota = BigInt(value.replace('.', ''));
      return quota > 0n && quota <= 9007199254740991n;
    }),
  );
const operation = z.object({ operationId: teamId });
const teamOperation = operation.extend({ teamId });
const transfer = teamOperation.extend({ memberId: teamId, amount: credits, reference });
const invite = teamOperation.extend({ kind: z.literal('invite'), reference });
const invitationChange = operation.extend({
  invitationId: teamId,
  version: z.literal('1'),
  reference,
});
const invitationMutation = z.union([
  invite.strict().extend({ username }),
  invite.strict().extend({ userId }),
  invitationChange.strict().extend({ kind: z.literal('revokeInvitation'), teamId }),
  invitationChange.strict().extend({ kind: z.literal('accept') }),
]);
const otherTeamMutation = z.discriminatedUnion('kind', [
  transfer.extend({ kind: z.literal('allocate') }),
  transfer.extend({ kind: z.literal('reclaim') }),
  teamOperation.extend({
    kind: z.literal('createKey'),
    name: z.string().trim().min(1),
    models: z.array(z.string()),
    expiresAt: z.union([z.literal('never'), z.string().regex(/^-?\d+$/)]).optional(),
  }),
  teamOperation.extend({ kind: z.literal('revokeKey'), keyId: teamId, version }),
]);
export const teamMutation = z.union([invitationMutation, otherTeamMutation]);
export type TeamMutation = z.input<typeof teamMutation>;
export type TeamWriteKind = TeamMutation['kind'];
export type InvitationMutation = z.infer<typeof invitationMutation>;
export type TeamOperationMode = 'new' | 'check' | 'repeat';

export function hasSensitiveTeamKeyInput(input: TeamMutation) {
  return (
    input.kind === 'createKey' &&
    (sensitiveNote.test(input.name) || input.models.some((model) => /^(?:sk-|oatk_)/.test(model)))
  );
}

export function isInvitationMutation(input: TeamMutation): input is InvitationMutation {
  return input.kind === 'invite' || input.kind === 'revokeInvitation' || input.kind === 'accept';
}

export interface TeamReceipt {
  operationId: string;
  teamId: string;
  resourceId: string;
  secret?: string;
  reused?: true;
}
export type TeamOperationResult = AuthResult<TeamReceipt> & { writeAttempted?: false };

const invitationReceipt = z.object({
  operation_id: teamId,
  reference: z.string(),
  invitation: teamInvitation,
  reused: z.boolean(),
});
export const teamReceipts = {
  funding: fundOperation,
  invitation: invitationReceipt.extend({
    kind: z.enum(['invite', 'revoke']),
    target_username: z.string().optional(),
  }),
  accept: invitationReceipt.extend({
    member: z.object({
      member_id: teamId,
      team_id: teamId,
      role: z.literal('team_member'),
      status: z.literal('active'),
      version: z.literal('1'),
    }),
    initial_quota: z.literal('0'),
  }),
  key: z.object({
    operation_id: teamId,
    kind: z.enum(['create', 'revoke']),
    reused: z.boolean(),
    key,
    secret: z.string().optional(),
  }),
};

const readSchemas: { [Kind in TeamRead]: z.ZodType<TeamData<Kind>> } = teamReads;

export function teamReadSchema<Kind extends TeamRead>(kind: Kind): z.ZodType<TeamData<Kind>> {
  return readSchemas[kind];
}

export function isTeamRead(kind: string): kind is TeamRead {
  return Object.hasOwn(teamReads, kind);
}

export function teamFormText(form: FormData, field: string) {
  const value = form.get(field);
  return typeof value === 'string' ? value.trim() : '';
}

export const teamSections = ['members', 'overview', 'invitations', 'usage', 'history'] as const;
export type TeamSection = (typeof teamSections)[number];
