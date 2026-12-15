import 'server-only';
import type { AuthResult } from '../../auth';
import { isRecord } from '../../../lib/validation';
import type { ConsoleRequest } from './console-contract';

export interface ConsoleOrgSummary {
  org_id: string;
  slug: string;
  name: string;
  kind: 'PERSONAL' | 'ENTERPRISE';
  status: string;
  role: 'OWNER' | 'ADMIN' | 'FINANCE' | 'DEVELOPER' | 'VIEWER';
  member_id: string | null;
  default_billing_account_id: string | null;
  billing_currency: string | null;
  enterprise_managed: boolean;
}

export interface ConsoleAccountContext {
  userId: string;
  email: string;
  username: string | null;
  displayName: string;
  personalOrg: ConsoleOrgSummary;
  personalBillingAccountId: string;
  currency: string;
  organizations: ConsoleOrgSummary[];
}

const contextCache = new WeakMap<ConsoleRequest, Promise<AuthResult<ConsoleAccountContext>>>();

export function readConsoleAccountContext(
  request: ConsoleRequest,
): Promise<AuthResult<ConsoleAccountContext>> {
  const existing = contextCache.get(request);
  if (existing) return existing;
  const promise = loadConsoleAccountContext(request);
  contextCache.set(request, promise);
  return promise;
}

function parseOrgRole(raw: unknown): ConsoleOrgSummary['role'] {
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

function parseOrgSummary(row: unknown): ConsoleOrgSummary | null {
  if (!isRecord(row) || typeof row.org_id !== 'string') return null;
  return {
    org_id: row.org_id,
    slug: typeof row.slug === 'string' ? row.slug : '',
    name: typeof row.name === 'string' ? row.name : '',
    kind: row.kind === 'ENTERPRISE' ? 'ENTERPRISE' : 'PERSONAL',
    status: typeof row.status === 'string' ? row.status : 'ACTIVE',
    role: parseOrgRole(row.role),
    member_id: typeof row.member_id === 'string' ? row.member_id : null,
    default_billing_account_id:
      typeof row.default_billing_account_id === 'string' ? row.default_billing_account_id : null,
    billing_currency: typeof row.billing_currency === 'string' ? row.billing_currency : null,
    enterprise_managed: row.enterprise_managed === true,
  };
}

async function loadConsoleAccountContext(
  request: ConsoleRequest,
): Promise<AuthResult<ConsoleAccountContext>> {
  const res = await request({ path: '/api/v1/auth/me' });
  if (!res.ok) return res;
  if (!isRecord(res.data) || !isRecord(res.data.user) || !Array.isArray(res.data.organizations)) {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  const { user, organizations } = res.data;
  const orgs = organizations
    .map(parseOrgSummary)
    .filter((item): item is ConsoleOrgSummary => item !== null);
  const personal = orgs.find((o) => o.kind === 'PERSONAL') ?? orgs[0];
  if (!personal?.default_billing_account_id || typeof user.id !== 'string') {
    return { ok: false, error: { kind: 'business', message: 'Personal workspace unavailable' } };
  }
  return {
    ok: true,
    data: {
      userId: user.id,
      email: typeof user.email === 'string' ? user.email : '',
      username: typeof user.username === 'string' ? user.username : null,
      displayName: typeof user.display_name === 'string' ? user.display_name : '',
      personalOrg: personal,
      personalBillingAccountId: personal.default_billing_account_id,
      currency: personal.billing_currency ?? 'USD',
      organizations: orgs,
    },
  };
}
