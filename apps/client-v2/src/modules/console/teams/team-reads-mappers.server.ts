import 'server-only';
import { isRecord } from '../../../lib/validation';
import { asText, atomsToMicroCredits, safeBigInt } from '../../../lib/console-api/atoms';
import {
  readConsoleAccountContext,
  type ConsoleOrgSummary,
  type ConsoleRequest,
} from '../service/server';
import type { AuthResult } from '../../auth';
import { perpetualTeamKeyExpiry } from './team-contract';

export function mapTeamRole(role: string): 'team_leader' | 'team_member' {
  return role === 'OWNER' || role === 'ADMIN' || role === 'FINANCE' ? 'team_leader' : 'team_member';
}

export function mapTeamStatus(status: string): 'draft' | 'active' | 'suspending' | 'suspended' {
  const s = status.toLowerCase();
  if (s === 'suspended') return 'suspended';
  if (s === 'draft') return 'draft';
  return 'active';
}

export function readTeamRows(raw: unknown): Array<Record<string, unknown>> {
  if (!isRecord(raw)) return [];
  if (Array.isArray(raw.items)) return raw.items.filter(isRecord);
  if (Array.isArray(raw.data)) return raw.data.filter(isRecord);
  return [];
}

export function toTeamIso(raw: unknown): string {
  if (typeof raw === 'string' && Number.isFinite(Date.parse(raw))) {
    return new Date(raw).toISOString();
  }
  return new Date().toISOString();
}

export function mapTeamInvStatus(raw: unknown): 'pending' | 'expired' | 'accepted' | 'revoked' {
  const s = asText(raw).toUpperCase();
  if (s === 'ACCEPTED') return 'accepted';
  if (s === 'REVOKED' || s === 'DECLINED') return 'revoked';
  if (s === 'EXPIRED') return 'expired';
  return 'pending';
}

function parseDetailRole(raw: unknown): ConsoleOrgSummary['role'] {
  if (
    raw === 'OWNER' ||
    raw === 'ADMIN' ||
    raw === 'FINANCE' ||
    raw === 'DEVELOPER' ||
    raw === 'VIEWER'
  ) {
    return raw;
  }
  return 'VIEWER';
}

function buildOrgFromDetail(
  teamId: string,
  data: Record<string, unknown>,
  billingAccountId: string,
): ConsoleOrgSummary {
  return {
    org_id: teamId,
    slug: asText(data.slug),
    name: asText(data.name),
    kind: data.kind === 'ENTERPRISE' ? 'ENTERPRISE' : 'PERSONAL',
    status: asText(data.status, 'ACTIVE'),
    role: parseDetailRole(data.role),
    member_id: typeof data.member_id === 'string' ? data.member_id : null,
    default_billing_account_id: billingAccountId,
    billing_currency: typeof data.billing_currency === 'string' ? data.billing_currency : 'USD',
    enterprise_managed: data.enterprise_managed === true,
  };
}

export async function resolveEnterpriseOrg(
  request: ConsoleRequest,
  teamId: string,
): Promise<
  AuthResult<{ org: ConsoleOrgSummary; billingAccountId: string; currency: string; userId: string }>
> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const found = ctx.data.organizations.find((o) => o.org_id === teamId);
  if (found?.default_billing_account_id) {
    return {
      ok: true,
      data: {
        org: found,
        billingAccountId: found.default_billing_account_id,
        currency: found.billing_currency ?? 'USD',
        userId: ctx.data.userId,
      },
    };
  }
  const detail = await request({ path: `/api/v1/orgs/${teamId}` });
  if (!detail.ok) return detail;
  if (!isRecord(detail.data) || typeof detail.data.default_billing_account_id !== 'string') {
    return { ok: false, error: { kind: 'business', httpStatus: 404 } };
  }
  const billingAccountId = detail.data.default_billing_account_id;
  const org = buildOrgFromDetail(teamId, detail.data, billingAccountId);
  return {
    ok: true,
    data: {
      org,
      billingAccountId,
      currency: org.billing_currency ?? 'USD',
      userId: ctx.data.userId,
    },
  };
}

function deriveTeamKeyStatus(revoked: boolean, expired: boolean): 'revoked' | 'expired' | 'active' {
  if (revoked) return 'revoked';
  return expired ? 'expired' : 'active';
}

export function mapTeamKeyItem(
  k: Record<string, unknown>,
  ctx: { teamId: string; fallbackMemberId: string; userId: string },
) {
  const rawExp = k.expiresAt ?? k.expires_at;
  const expMs = typeof rawExp === 'string' ? Date.parse(rawExp) : NaN;
  const revoked = Boolean(k.revokedAt ?? k.revoked_at);
  const expired = Number.isFinite(expMs) && expMs <= Date.now();
  return {
    key_id: asText(k.id),
    team_id: ctx.teamId,
    member_id: asText(k.enterpriseMemberId ?? k.enterprise_member_id, ctx.fallbackMemberId),
    login_user_id: asText(k.createdBy ?? k.created_by, ctx.userId),
    name: asText(k.name, 'API Key'),
    models: Array.isArray(k.models)
      ? k.models.filter((m): m is string => typeof m === 'string')
      : [],
    expires_at: Number.isFinite(expMs) ? String(Math.floor(expMs / 1000)) : perpetualTeamKeyExpiry,
    status: deriveTeamKeyStatus(revoked, expired),
    version: '1',
  };
}

function readMemberDisplayName(m: Record<string, unknown>): string | null {
  if (typeof m.display_name === 'string' && m.display_name.trim()) return m.display_name.trim();
  return typeof m.email === 'string' ? m.email : null;
}

export function aggregateMemberAllocations(
  rows: Array<Record<string, unknown>>,
): Map<string, Record<string, unknown>> {
  const totals = new Map<string, { avail: bigint; spent: bigint }>();
  for (const row of rows) {
    if (typeof row.member_id !== 'string') continue;
    const prev = totals.get(row.member_id) ?? { avail: 0n, spent: 0n };
    prev.avail += safeBigInt(row.available_atoms ?? '0');
    prev.spent += safeBigInt(row.spent_atoms ?? row.consumed_atoms ?? '0');
    totals.set(row.member_id, prev);
  }
  const map = new Map<string, Record<string, unknown>>();
  for (const [memberId, sum] of totals) {
    map.set(memberId, {
      available_atoms: sum.avail.toString(),
      spent_atoms: sum.spent.toString(),
    });
  }
  return map;
}

export function mapTeamMemberItem(
  m: Record<string, unknown>,
  ctx: { teamId: string; quotas: Map<string, Record<string, unknown>>; currency: string },
) {
  const mid = asText(m.scope_id ?? m.member_id ?? m.user_id, ctx.teamId);
  const q = ctx.quotas.get(mid);
  return {
    member_id: mid,
    role: mapTeamRole(asText(m.role, 'VIEWER')),
    status: 'active' as const,
    version: '1',
    account_provisioned: true,
    available_quota: q ? atomsToMicroCredits(asText(q.available_atoms, '0'), ctx.currency) : '0',
    used_quota: q
      ? atomsToMicroCredits(asText(q.spent_atoms ?? q.consumed_atoms, '0'), ctx.currency)
      : '0',
    display_name: readMemberDisplayName(m),
  };
}
