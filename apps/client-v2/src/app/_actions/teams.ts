'use server';

import { runConsoleQuery } from '../../modules/console/service/server';
import { readAuthConfig } from '../../modules/auth/server';
import { writeTeam } from '../../modules/console/teams/server';
import type { TeamOperationResult } from '../../modules/console/teams';
import type { AuthResult } from '../../modules/auth';
import { gatewayURL } from '../../lib/gateway-url';
import { asText } from '../../lib/console-api/atoms';
import { isRecord } from '../../lib/validation';

export async function submitTeamOperation(
  owner: { id: string; issuer: string },
  input: unknown,
  repeat?: true,
): Promise<TeamOperationResult> {
  return runConsoleQuery(
    (request) => writeTeam(request, input, repeat === true ? 'repeat' : 'new'),
    true,
    owner,
  );
}

export async function readTeamOperation(owner: { id: string; issuer: string }, input: unknown) {
  return runConsoleQuery((request) => writeTeam(request, input, 'check'), false, owner);
}

export async function previewJoinTokenAction(
  token: string,
): Promise<AuthResult<{ org_name?: string; role?: string; email?: string; expires_at?: string }>> {
  const cfg = readAuthConfig();
  if (!cfg.ok) return { ok: false, error: cfg.error };
  try {
    const res = await fetch(gatewayURL(cfg.data.upstreamUrl, '/api/v1/invitations/preview'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token }),
      cache: 'no-store',
    });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok || !isRecord(data)) {
      const err = isRecord(data) && isRecord(data.error) ? data.error : null;
      return {
        ok: false,
        error: {
          kind: 'business',
          httpStatus: res.status,
          ...(typeof err?.message === 'string' ? { message: err.message } : {}),
        },
      };
    }
    return {
      ok: true,
      data: {
        ...(typeof data.org_name === 'string' ? { org_name: data.org_name } : {}),
        ...(typeof data.role === 'string' ? { role: data.role } : {}),
        ...(typeof data.email === 'string' ? { email: data.email } : {}),
        ...(typeof data.expires_at === 'string' ? { expires_at: data.expires_at } : {}),
      },
    };
  } catch {
    return { ok: false, error: { kind: 'network' } };
  }
}

export async function acceptJoinTokenAction(
  token: string,
): Promise<AuthResult<{ org_id?: string }>> {
  return runConsoleQuery(async (request) => {
    const res = await request({
      path: '/api/v1/invitations/accept',
      method: 'POST',
      body: { token },
    });
    if (!res.ok) return res;
    return {
      ok: true,
      data:
        isRecord(res.data) && typeof res.data.org_id === 'string'
          ? { org_id: res.data.org_id }
          : {},
    };
  }, true);
}

export interface EnterpriseApplicationSummary {
  id: string;
  company_name: string;
  status: string;
  contact_email: string | null;
  billing_currency: string;
  created_at: string;
  rejection_reason: string | null;
}

export async function listEnterpriseApplicationsAction(): Promise<
  AuthResult<EnterpriseApplicationSummary[]>
> {
  return runConsoleQuery(async (request) => {
    const res = await request({ path: '/api/v1/enterprise-applications' });
    if (!res.ok) return res;
    const raw = isRecord(res.data) && Array.isArray(res.data.items) ? res.data.items : [];
    return {
      ok: true,
      data: raw.filter(isRecord).map((row) => ({
        id: asText(row.id),
        company_name: asText(row.name ?? row.company_name),
        status: asText(row.status, 'PENDING'),
        contact_email: typeof row.applicant_email === 'string' ? row.applicant_email : null,
        billing_currency: asText(row.billing_currency ?? row.currency, 'USD'),
        created_at: asText(row.created_at),
        rejection_reason: typeof row.decision_reason === 'string' ? row.decision_reason : null,
      })),
    };
  }, false);
}

export async function createEnterpriseApplicationAction(input: {
  companyName: string;
  contactEmail: string;
  note?: string;
}): Promise<AuthResult<{ id: string }>> {
  return runConsoleQuery(async (request) => {
    const purpose = input.note?.trim()
      ? `${input.note.trim()} (Contact: ${input.contactEmail.trim()})`
      : `Enterprise workspace request (Contact: ${input.contactEmail.trim()})`;
    const res = await request({
      path: '/api/v1/enterprise-applications',
      method: 'POST',
      body: {
        id: crypto.randomUUID(),
        name: input.companyName.trim(),
        billing_currency: 'USD',
        purpose: purpose.slice(0, 500),
      },
    });
    if (!res.ok) return res;
    return {
      ok: true,
      data: { id: isRecord(res.data) && typeof res.data.id === 'string' ? res.data.id : '' },
    };
  }, true);
}
