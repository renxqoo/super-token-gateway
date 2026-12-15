import 'server-only';
import { atomsToMicroCredits, microCreditsToAtoms } from '../../../lib/console-api/atoms';
import { readConsoleAccountContext, type ConsoleRequest } from '../service/server';
import type { AuthResult } from '../../auth';
import type {
  CoreKey,
  CoreKeyStatus,
  CreatedCoreKey,
  KeyModelModality,
  KeyModelOption,
  CreateKeyInput,
  UpdateKeyInput,
  KeysQuery,
  KeysPageData,
} from './core-keys-contract';
import {
  isKeyRecord,
  isKeyID,
  validCreateKey,
  validUpdateKey,
  validKeysQuery,
} from './core-key-validation';

function readStr(row: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = row[key];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return null;
}

function deriveStatus(row: Record<string, unknown>, now: number): CoreKeyStatus {
  const revokedAt = readStr(row, 'revokedAt', 'revoked_at');
  if (revokedAt) return 'revoked';
  if (row.enabled === false) return 'disabled';
  const expiresAt = readStr(row, 'expiresAt', 'expires_at');
  if (expiresAt && Date.parse(expiresAt) <= now) return 'expired';
  const spendLimit = readStr(row, 'spendLimitAtoms', 'spend_limit_atoms');
  const spent = readStr(row, 'spentAtoms', 'spent_atoms');
  if (spendLimit && spent && BigInt(spendLimit) > 0n && BigInt(spent) >= BigInt(spendLimit)) {
    return 'exhausted';
  }
  return 'active';
}

function readConsoleKey(value: unknown, currency: string, now = Date.now()): CoreKey | null {
  if (!isKeyRecord(value) || !isKeyID(value.id) || typeof value.name !== 'string') return null;
  const prefix = readStr(value, 'keyPrefix', 'key_prefix') ?? '';
  const spendLimit = readStr(value, 'spendLimitAtoms', 'spend_limit_atoms');
  const spent = readStr(value, 'spentAtoms', 'spent_atoms');
  const reserved = readStr(value, 'reservedAtoms', 'reserved_atoms');
  return {
    id: value.id,
    name: value.name,
    maskedKey: prefix ? `${prefix}••••••••••` : null,
    enabled: value.enabled !== false,
    createdAt: readStr(value, 'createdAt', 'created_at'),
    expiresAt: readStr(value, 'expiresAt', 'expires_at'),
    revokedAt: readStr(value, 'revokedAt', 'revoked_at'),
    budgetMicro: spendLimit ? atomsToMicroCredits(spendLimit, currency) : null,
    spentMicro: spent ? atomsToMicroCredits(spent, currency) : '0',
    reservedMicro: reserved ? atomsToMicroCredits(reserved, currency) : null,
    models: Array.isArray(value.models)
      ? value.models.filter((item): item is string => typeof item === 'string')
      : [],
    status: deriveStatus(value, now),
  };
}

function inferModality(operations: string[]): KeyModelModality | undefined {
  if (operations.some((op) => op === 'videos' || op === 'video' || op.startsWith('videos.'))) {
    return 'video';
  }
  if (
    operations.some(
      (op) => op === 'images' || op === 'image_edits' || op === 'image' || op.startsWith('images.'),
    )
  ) {
    return 'image';
  }
  if (
    operations.some(
      (op) =>
        op === 'speech' ||
        op === 'transcription' ||
        op === 'translation' ||
        op === 'music' ||
        op.startsWith('audio.'),
    )
  ) {
    return 'audio';
  }
  if (operations.length > 0 && operations.every((op) => op === 'embeddings')) return 'embedding';
  return operations.length > 0 ? 'text' : undefined;
}

async function loadKeyModels(request: ConsoleRequest): Promise<AuthResult<KeyModelOption[]>> {
  const result = await request({
    path: '/api/v1/models',
    query: { include_all_operations: 'true' },
  });
  if (!result.ok) return result;
  if (!isKeyRecord(result.data) || !Array.isArray(result.data.items)) {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  const options: KeyModelOption[] = [];
  const seen = new Set<string>();
  for (const row of result.data.items) {
    if (!isKeyRecord(row) || typeof row.name !== 'string' || seen.has(row.name)) continue;
    seen.add(row.name);
    const ops = Array.isArray(row.operations)
      ? row.operations.filter((op): op is string => typeof op === 'string')
      : [];
    const modality = inferModality(ops);
    options.push({
      id: row.name,
      available: row.enabled !== false,
      ...(typeof row.provider_brand === 'string' && row.provider_brand
        ? { vendor: row.provider_brand }
        : {}),
      ...(typeof row.display_name === 'string' && row.display_name
        ? { displayName: row.display_name }
        : {}),
      ...(modality ? { modality } : {}),
    });
  }
  return { ok: true, data: options };
}

function buildListQuery(input: KeysQuery, page: number, size: number): Record<string, string> {
  const query: Record<string, string> = {
    limit: String(size),
    offset: String((page - 1) * size),
    include_spend: 'true',
  };
  if (input.search?.trim()) query.search = input.search.trim();
  if (input.status && input.status !== 'all') query.status = input.status;
  if (input.model?.trim()) query.model = input.model.trim();
  return query;
}

async function listKeys(
  request: ConsoleRequest,
  clock: () => number,
  input: KeysQuery,
): Promise<AuthResult<KeysPageData>> {
  if (!validKeysQuery(input)) return { ok: false, error: { kind: 'validation' } };
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const page = input.page ?? 1;
  const size = input.size ?? 20;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys`,
    query: buildListQuery(input, page, size),
  });
  if (!res.ok) return res;
  if (!isKeyRecord(res.data) || !Array.isArray(res.data.items)) {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  const now = clock();
  const items = res.data.items
    .map((item) => readConsoleKey(item, ctx.data.currency, now))
    .filter((item): item is CoreKey => item !== null);
  const total =
    typeof res.data.total === 'number' || typeof res.data.total === 'string'
      ? String(res.data.total)
      : String(items.length);
  return { ok: true, data: { items, total, page, size } };
}

function parseCreatedKey(raw: unknown, currency: string, now: number): AuthResult<CreatedCoreKey> {
  if (!isKeyRecord(raw) || typeof raw.key !== 'string') {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  const meta = readConsoleKey(raw, currency, now);
  if (!meta) return { ok: false, error: { kind: 'invalid-response' } };
  return {
    ok: true,
    data: { id: meta.id, secret: raw.key, maskedKey: meta.maskedKey, expiresAt: meta.expiresAt },
  };
}

async function createKey(
  request: ConsoleRequest,
  clock: () => number,
  input: CreateKeyInput,
): Promise<AuthResult<CreatedCoreKey>> {
  if (!validCreateKey(input, clock())) return { ok: false, error: { kind: 'validation' } };
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const spendLimitAtoms =
    input.budgetMicro != null && input.budgetMicro !== ''
      ? microCreditsToAtoms(input.budgetMicro, ctx.data.currency)
      : null;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys`,
    method: 'POST',
    body: {
      name: input.name.trim(),
      models: input.models ?? [],
      expires_at: input.expiresAt ?? null,
      spend_limit_atoms: spendLimitAtoms,
    },
  });
  return res.ok ? parseCreatedKey(res.data, ctx.data.currency, clock()) : res;
}

async function updateKey(
  request: ConsoleRequest,
  clock: () => number,
  { id, input }: { id: string; input: UpdateKeyInput },
): Promise<AuthResult<CoreKey>> {
  if (!isKeyID(id) || !validUpdateKey(input, clock())) {
    return { ok: false, error: { kind: 'validation' } };
  }
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name.trim();
  if (input.models !== undefined) body.models = input.models;
  if (input.expiresAt !== undefined) body.expires_at = input.expiresAt;
  if (input.budgetMicro !== undefined) {
    body.spend_limit_atoms =
      input.budgetMicro === null || input.budgetMicro === ''
        ? null
        : microCreditsToAtoms(input.budgetMicro, ctx.data.currency);
  }
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys/${id}`,
    method: 'PATCH',
    body,
  });
  if (!res.ok) return res;
  const key = readConsoleKey(res.data, ctx.data.currency, clock());
  return key ? { ok: true, data: key } : { ok: false, error: { kind: 'invalid-response' } };
}

async function setKeyEnabled(
  request: ConsoleRequest,
  clock: () => number,
  { id, enabled }: { id: string; enabled: boolean },
): Promise<AuthResult<CoreKey>> {
  if (!isKeyID(id) || typeof enabled !== 'boolean') {
    return { ok: false, error: { kind: 'validation' } };
  }
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys/${id}`,
    method: 'PATCH',
    body: { enabled },
  });
  if (!res.ok) return res;
  const key = readConsoleKey(res.data, ctx.data.currency, clock());
  return key ? { ok: true, data: key } : { ok: false, error: { kind: 'invalid-response' } };
}

async function revokeKey(request: ConsoleRequest, id: string): Promise<AuthResult<null>> {
  if (!isKeyID(id)) return { ok: false, error: { kind: 'validation' } };
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys/${id}`,
    method: 'DELETE',
  });
  return res.ok ? { ok: true, data: null } : res;
}

async function rotateKey(
  request: ConsoleRequest,
  clock: () => number,
  id: string,
): Promise<AuthResult<CreatedCoreKey>> {
  if (!isKeyID(id)) return { ok: false, error: { kind: 'validation' } };
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys/${id}/rotate`,
    method: 'POST',
  });
  return res.ok ? parseCreatedKey(res.data, ctx.data.currency, clock()) : res;
}

async function resetKeySpend(request: ConsoleRequest, id: string): Promise<AuthResult<null>> {
  if (!isKeyID(id)) return { ok: false, error: { kind: 'validation' } };
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const res = await request({
    path: `/api/v1/billing-accounts/${ctx.data.personalBillingAccountId}/api-keys/${id}/reset-spend`,
    method: 'POST',
  });
  return res.ok ? { ok: true, data: null } : res;
}

export function createKeysService(request: ConsoleRequest, clock: () => number = Date.now) {
  return {
    models: () => loadKeyModels(request),
    list: (input: KeysQuery = {}) => listKeys(request, clock, input),
    create: (input: CreateKeyInput) => createKey(request, clock, input),
    update: (id: string, input: UpdateKeyInput) => updateKey(request, clock, { id, input }),
    setEnabled: (id: string, enabled: boolean) => setKeyEnabled(request, clock, { id, enabled }),
    revoke: (id: string) => revokeKey(request, id),
    rotate: (id: string) => rotateKey(request, clock, id),
    resetSpend: (id: string) => resetKeySpend(request, id),
  };
}
