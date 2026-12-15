import 'server-only';
import { asText } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import { readConsoleAccountContext, type ConsoleRequest } from '../service/server';
import { isRecord } from '../../../lib/validation';
import { supportReferenceQuerySchema } from './support-input';
import type { SupportPage, SupportReferenceOption } from './support-contract';

function extractRefRows(data: unknown): unknown[] {
  if (!isRecord(data)) return [];
  if (Array.isArray(data.items)) return data.items;
  return Array.isArray(data.data) ? data.data : [];
}

function mapReferenceOption(
  row: unknown,
  type: 'task' | 'request',
  search?: string,
): SupportReferenceOption | null {
  if (!isRecord(row)) return null;
  const rawId = type === 'task' ? (row.id ?? row.task_id) : (row.request_id ?? row.id);
  const id = asText(rawId).trim();
  if (!id || (search && !id.includes(search))) return null;
  const createdAt =
    typeof row.created_at === 'string' && Number.isFinite(Date.parse(row.created_at))
      ? new Date(row.created_at).toISOString()
      : undefined;
  return {
    type,
    id,
    ...(typeof row.model === 'string' && row.model ? { model: row.model } : {}),
    ...(typeof row.status === 'string' && row.status ? { status: row.status } : {}),
    ...(createdAt ? { created_at: createdAt } : {}),
  };
}

export async function readSupportReferences(
  request: ConsoleRequest,
  input: unknown,
): Promise<AuthResult<SupportPage<SupportReferenceOption>>> {
  const query = supportReferenceQuerySchema.safeParse(input);
  if (!query.success) {
    return { ok: false, error: { kind: 'validation', upstreamCode: 'support_invalid_input' } };
  }
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const { type, page, search } = query.data;
  const baId = ctx.data.personalBillingAccountId;
  const path =
    type === 'task'
      ? (`/api/v1/billing-accounts/${baId}/tasks` as const)
      : (`/api/v1/billing-accounts/${baId}/request-logs` as const);
  const res = await request({
    path,
    query: {
      limit: '20',
      offset: String((page - 1) * 20),
      ...(search && type === 'request' ? { request_id: search } : {}),
    },
  });
  if (!res.ok) return res;
  const items = extractRefRows(res.data)
    .map((row) => mapReferenceOption(row, type, search))
    .filter((item): item is SupportReferenceOption => item !== null);
  const total =
    isRecord(res.data) && typeof res.data.total === 'number' ? res.data.total : items.length;
  return { ok: true, data: { items, total, page, size: 20 } };
}
