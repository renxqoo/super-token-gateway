import 'server-only';
import { isRecord } from '../../../lib/validation';
import { atomsToMicroCredits, microCreditsToAtoms } from '../../../lib/console-api/atoms';
import type { AuthResult } from '../../auth';
import type { ConsoleRequest } from './console-contract';
import { readConsoleAccountContext } from './personal-context.server';

export type AlertRuleKind = 'LOW_BALANCE' | 'DAILY_SPEND';

export interface AlertRuleSummary {
  id: string;
  kind: AlertRuleKind;
  thresholdUsd: string;
  enabled: boolean;
  webhookConfigured: boolean;
  lastTriggeredAt: string | null;
  createdAt: string | null;
}

export interface AlertDeliverySummary {
  id: string;
  ruleId: string;
  status: string;
  attempts: number;
  lastHttpStatus: number | null;
  deliveredAt: string | null;
  createdAt: string | null;
}

export interface AlertsSnapshot {
  billingAccountId: string;
  rules: AlertRuleSummary[];
  recentDeliveries: AlertDeliverySummary[];
}

export type ProviderSortPreference = 'default' | 'price' | 'latency' | 'throughput';

export interface AccountPreferencesSnapshot {
  billingAccountId: string;
  defaultProviderSort: ProviderSortPreference;
  allowedProviders: string[];
  ignoredProviders: string[];
  fallbackModels: string[];
  zdrOnly: boolean;
  gatewaySynced: boolean;
  updatedAt: string | null;
}

function formatAtomsToUsd(atoms: string): string {
  const micro = BigInt(atomsToMicroCredits(atoms, 'POINTS'));
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, '0').slice(0, 2);
  return `${whole}.${frac}`;
}

function usdStringToAtoms(usd: string): string | null {
  const cleaned = usd.trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(cleaned)) return null;
  const [wholePart, fracPart = ''] = cleaned.split('.');
  const micro = BigInt(wholePart ?? '0') * 1_000_000n + BigInt(fracPart.padEnd(6, '0').slice(0, 6));
  return microCreditsToAtoms(micro.toString(), 'POINTS');
}

function parseRule(value: unknown): AlertRuleSummary | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  const kind = value.kind === 'DAILY_SPEND' ? 'DAILY_SPEND' : 'LOW_BALANCE';
  const atoms = typeof value.thresholdAtoms === 'string' ? value.thresholdAtoms : '0';
  return {
    id: value.id,
    kind,
    thresholdUsd: formatAtomsToUsd(atoms),
    enabled: Boolean(value.enabled),
    webhookConfigured: Boolean(value.webhookConfigured),
    lastTriggeredAt: typeof value.lastTriggeredAt === 'string' ? value.lastTriggeredAt : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : null,
  };
}

function parseDelivery(value: unknown): AlertDeliverySummary | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.ruleId !== 'string')
    return null;
  return {
    id: value.id,
    ruleId: value.ruleId,
    status: typeof value.status === 'string' ? value.status : 'UNKNOWN',
    attempts: typeof value.attempts === 'number' ? value.attempts : 0,
    lastHttpStatus: typeof value.lastHttpStatus === 'number' ? value.lastHttpStatus : null,
    deliveredAt: typeof value.deliveredAt === 'string' ? value.deliveredAt : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : null,
  };
}

export async function readAlertsSnapshot(
  request: ConsoleRequest,
): Promise<AuthResult<AlertsSnapshot>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const result = await request({ path: `/api/v1/billing-accounts/${billingAccountId}/alerts` });
  if (!result.ok) return result;
  if (!isRecord(result.data)) return { ok: false, error: { kind: 'invalid-response' } };
  const rules = Array.isArray(result.data.rules)
    ? result.data.rules
        .map(parseRule)
        .filter((item: AlertRuleSummary | null): item is AlertRuleSummary => item !== null)
    : [];
  const recentDeliveries = Array.isArray(result.data.recent_deliveries)
    ? result.data.recent_deliveries
        .map(parseDelivery)
        .filter((item: AlertDeliverySummary | null): item is AlertDeliverySummary => item !== null)
    : [];
  return { ok: true, data: { billingAccountId, rules, recentDeliveries } };
}

export async function createAlertRule(
  request: ConsoleRequest,
  input: { kind: AlertRuleKind; thresholdUsd: string; webhookUrl?: string; enabled?: boolean },
): Promise<AuthResult<AlertRuleSummary>> {
  const atoms = usdStringToAtoms(input.thresholdUsd);
  if (!atoms) return { ok: false, error: { kind: 'validation' } };
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const webhook = input.webhookUrl?.trim() ? input.webhookUrl.trim() : null;
  const result = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/alerts`,
    method: 'POST',
    body: {
      kind: input.kind,
      threshold_atoms: atoms,
      webhook_url: webhook,
      enabled: input.enabled ?? true,
    },
  });
  if (!result.ok) return result;
  const parsed = parseRule(result.data);
  return parsed ? { ok: true, data: parsed } : { ok: false, error: { kind: 'invalid-response' } };
}

export async function updateAlertRule(
  request: ConsoleRequest,
  ruleId: string,
  input: { enabled?: boolean; thresholdUsd?: string; webhookUrl?: string | null },
): Promise<AuthResult<AlertRuleSummary>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const body: Record<string, unknown> = {};
  if (input.enabled !== undefined) body.enabled = input.enabled;
  if (input.thresholdUsd !== undefined) {
    const atoms = usdStringToAtoms(input.thresholdUsd);
    if (!atoms) return { ok: false, error: { kind: 'validation' } };
    body.threshold_atoms = atoms;
  }
  if (input.webhookUrl !== undefined) {
    body.webhook_url = input.webhookUrl?.trim() ? input.webhookUrl.trim() : null;
  }
  const result = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/alerts/${encodeURIComponent(ruleId)}`,
    method: 'PATCH',
    body,
  });
  if (!result.ok) return result;
  const parsed = parseRule(result.data);
  return parsed ? { ok: true, data: parsed } : { ok: false, error: { kind: 'invalid-response' } };
}

export async function deleteAlertRule(
  request: ConsoleRequest,
  ruleId: string,
): Promise<AuthResult<{ id: string }>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const result = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/alerts/${encodeURIComponent(ruleId)}`,
    method: 'DELETE',
  });
  return result.ok ? { ok: true, data: { id: ruleId } } : result;
}

export async function testAlertRule(
  request: ConsoleRequest,
  ruleId: string,
): Promise<AuthResult<{ deliveryId: string; status: string }>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const result = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/alerts/${encodeURIComponent(ruleId)}/test`,
    method: 'POST',
    body: {},
  });
  if (!result.ok) return result;
  const delivery =
    isRecord(result.data) && isRecord(result.data.delivery) ? result.data.delivery : null;
  return {
    ok: true,
    data: {
      deliveryId: typeof delivery?.id === 'string' ? delivery.id : '',
      status: typeof delivery?.status === 'string' ? delivery.status : 'RECORDED',
    },
  };
}

function readStringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
}

function parsePreferences(
  value: unknown,
  billingAccountId: string,
): AccountPreferencesSnapshot | null {
  if (!isRecord(value)) return null;
  const sort = value.default_provider_sort;
  const defaultProviderSort: ProviderSortPreference =
    sort === 'price' || sort === 'latency' || sort === 'throughput' ? sort : 'default';
  return {
    billingAccountId,
    defaultProviderSort,
    allowedProviders: readStringList(value.allowed_providers),
    ignoredProviders: readStringList(value.ignored_providers),
    fallbackModels: readStringList(value.fallback_models),
    zdrOnly: Boolean(value.zdr_only),
    gatewaySynced: Boolean(value.gateway_synced),
    updatedAt: typeof value.updated_at === 'string' ? value.updated_at : null,
  };
}

export async function readAccountPreferences(
  request: ConsoleRequest,
): Promise<AuthResult<AccountPreferencesSnapshot>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const result = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/preferences`,
  });
  if (!result.ok) return result;
  const parsed = parsePreferences(result.data, billingAccountId);
  return parsed ? { ok: true, data: parsed } : { ok: false, error: { kind: 'invalid-response' } };
}

export async function updateAccountPreferences(
  request: ConsoleRequest,
  input: {
    defaultProviderSort: ProviderSortPreference;
    allowedProviders: string[];
    ignoredProviders: string[];
    fallbackModels: string[];
    zdrOnly: boolean;
  },
): Promise<AuthResult<AccountPreferencesSnapshot>> {
  const ctx = await readConsoleAccountContext(request);
  if (!ctx.ok) return ctx;
  const billingAccountId = ctx.data.personalBillingAccountId;
  if (!billingAccountId) return { ok: false, error: { kind: 'invalid-response' } };
  const result = await request({
    path: `/api/v1/billing-accounts/${billingAccountId}/preferences`,
    method: 'PUT',
    body: {
      default_provider_sort: input.defaultProviderSort,
      allowed_providers: input.allowedProviders,
      ignored_providers: input.ignoredProviders,
      fallback_models: input.fallbackModels,
      zdr_only: input.zdrOnly,
    },
  });
  if (!result.ok) return result;
  const parsed = parsePreferences(result.data, billingAccountId);
  return parsed ? { ok: true, data: parsed } : { ok: false, error: { kind: 'invalid-response' } };
}
