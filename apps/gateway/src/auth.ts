import type { QuotaGuard } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { ApiKeySpendWindow } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { verifier } from "@gateway/runtime";
import type { SQL } from "bun";

export type AuthenticatedApiKey = {
  readonly id: string;
  readonly organizationId: string;
  readonly memberUserId: string | null;
  readonly memberSuspended: boolean;
  readonly customerGroupId: string | null;
  readonly keyHash: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly allowedModels: readonly string[] | null;
  readonly tags: readonly string[];
  readonly rpmLimit: number | null;
  readonly tpmLimit: bigint | null;
  readonly maxConcurrency: number | null;
  readonly spendLimitAtoms: bigint | null;
  readonly spendLimitWindow: ApiKeySpendWindow | null;
  readonly enabled: boolean;
  readonly expiresAtMs: number | null;
  readonly orgSettlementCurrency: SettlementCurrency;
  readonly orgMinBalanceAtoms: bigint;
  readonly orgMaxConcurrency: number;
  readonly orgDisabled: boolean;
};

type ApiKeyRow = {
  id: string;
  organization_id: string;
  member_user_id?: string | null;
  member_suspended?: boolean | null;
  customer_group_id?: string | null;
  key_hash: string;
  key_prefix: string;
  name: string;
  allowed_models: string[] | null;
  tags?: string[] | null;
  rpm_limit: number | null;
  tpm_limit: string | null;
  max_concurrency: number | null;
  spend_limit_atoms: string | null;
  spend_limit_window: ApiKeySpendWindow | null;
  enabled: boolean;
  expires_at: string | null;
  settlement_currency: SettlementCurrency;
  min_balance_atoms: string;
  org_max_concurrency: number;
  org_disabled: boolean;
};

type CacheEntry = {
  readonly record: AuthenticatedApiKey;
  readonly expiresAtMs: number;
};

export type ApiKeyCache = {
  get(keyHash: string): Promise<AuthenticatedApiKey | null>;
  invalidate(keyHash: string): void;
  clear(): void;
};

export function createApiKeyCache(
  db: SQL,
  ttlMs = 30_000,
  maxEntries = 10_000,
  negativeTtlMs = 5_000,
  maxNegativeEntries = 1_000,
): ApiKeyCache {
  const entries = new Map<string, CacheEntry>();
  const negativeCache = new Map<string, number>();

  function setPositive(keyHash: string, record: AuthenticatedApiKey, nowMs: number): void {
    negativeCache.delete(keyHash);
    if (entries.has(keyHash)) {
      entries.delete(keyHash);
    } else if (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(keyHash, { record, expiresAtMs: nowMs + ttlMs });
  }

  function setNegative(keyHash: string, nowMs: number): void {
    entries.delete(keyHash);
    if (negativeCache.has(keyHash)) {
      negativeCache.delete(keyHash);
    } else if (negativeCache.size >= maxNegativeEntries) {
      const oldest = negativeCache.keys().next().value;
      if (oldest !== undefined) negativeCache.delete(oldest);
    }
    negativeCache.set(keyHash, nowMs + negativeTtlMs);
  }

  return {
    async get(keyHash: string): Promise<AuthenticatedApiKey | null> {
      const nowMs = Date.now();
      const cached = entries.get(keyHash);
      if (cached) {
        if (cached.expiresAtMs > nowMs) return cached.record;
        entries.delete(keyHash);
      }
      const negExp = negativeCache.get(keyHash);
      if (negExp !== undefined) {
        if (negExp > nowMs) return null;
        negativeCache.delete(keyHash);
      }
      const [row] = await db<ApiKeyRow[]>`
        SELECT
          k.id,
          k.organization_id,
          k.member_user_id,
          COALESCE(m.suspended, false) AS member_suspended,
          o.customer_group_id,
          k.key_hash,
          k.key_prefix,
          k.name,
          k.allowed_models,
          k.tags,
          k.rpm_limit,
          k.tpm_limit::text,
          k.max_concurrency,
          k.spend_limit_atoms::text,
          k.spend_limit_window,
          k.enabled,
          to_char(k.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at,
          o.settlement_currency,
          o.min_balance_atoms::text,
          o.max_concurrency AS org_max_concurrency,
          o.disabled AS org_disabled
        FROM public.api_keys k
        JOIN public.organizations o ON o.id = k.organization_id
        LEFT JOIN public.org_members m
          ON m.organization_id = k.organization_id
          AND m.user_id = k.member_user_id
        WHERE k.key_hash = ${keyHash}
      `;
      if (!row) {
        setNegative(keyHash, nowMs);
        return null;
      }
      const expiresAtMs = row.expires_at ? Date.parse(row.expires_at) : null;
      const record: AuthenticatedApiKey = {
        id: row.id,
        organizationId: row.organization_id,
        memberUserId: row.member_user_id ?? null,
        memberSuspended: row.member_suspended === true,
        customerGroupId: row.customer_group_id ?? null,
        keyHash: row.key_hash,
        keyPrefix: row.key_prefix,
        name: row.name,
        allowedModels: Array.isArray(row.allowed_models) ? row.allowed_models : null,
        tags: Array.isArray(row.tags)
          ? row.tags.filter((item): item is string => typeof item === "string")
          : [],
        rpmLimit: row.rpm_limit,
        tpmLimit: row.tpm_limit !== null ? BigInt(row.tpm_limit) : null,
        maxConcurrency: row.max_concurrency,
        spendLimitAtoms: row.spend_limit_atoms !== null ? BigInt(row.spend_limit_atoms) : null,
        spendLimitWindow: row.spend_limit_window,
        enabled: row.enabled,
        expiresAtMs: expiresAtMs !== null && Number.isFinite(expiresAtMs) ? expiresAtMs : null,
        orgSettlementCurrency: row.settlement_currency,
        orgMinBalanceAtoms: BigInt(row.min_balance_atoms),
        orgMaxConcurrency: row.org_max_concurrency,
        orgDisabled: row.org_disabled,
      };
      setPositive(keyHash, record, nowMs);
      return record;
    },
    invalidate(keyHash: string): void {
      entries.delete(keyHash);
      negativeCache.delete(keyHash);
    },
    clear(): void {
      entries.clear();
      negativeCache.clear();
    },
  };
}

export function extractRawApiKey(headers: Headers, url?: URL): string | null {
  const authorization = headers.get("authorization")?.trim();
  if (authorization) {
    const match = /^bearer\s+(\S+)$/i.exec(authorization);
    if (match?.[1]) return match[1];
  }
  const anthropicKey = headers.get("x-api-key")?.trim();
  if (anthropicKey) return anthropicKey;
  const googleKey = headers.get("x-goog-api-key")?.trim();
  if (googleKey) return googleKey;
  const queryKey = url?.searchParams.get("key")?.trim();
  if (queryKey) return queryKey;
  return null;
}

export async function authenticateRequest(input: {
  headers: Headers;
  url?: URL | undefined;
  keyPepper: string;
  apiKeyCache: ApiKeyCache;
  quotaGuard: QuotaGuard;
  checkRevocationNow?: boolean | undefined;
  onApiKeyAuthenticated?: ((apiKeyId: string, nowMs: number) => void) | undefined;
  nowMs?: (() => number) | undefined;
}): Promise<AuthenticatedApiKey> {
  const rawKey = extractRawApiKey(input.headers, input.url);
  if (!rawKey) {
    throw new GatewayError(401, "missing_api_key", "Missing API key");
  }
  const keyHash = verifier(rawKey, input.keyPepper);
  if (input.checkRevocationNow) {
    const revoked = await input.quotaGuard.isKeyRevoked(keyHash);
    if (revoked) {
      input.apiKeyCache.invalidate(keyHash);
      throw new GatewayError(401, "invalid_api_key", "API key has been revoked");
    }
  }
  const record = await input.apiKeyCache.get(keyHash);
  if (!record || !record.enabled) {
    throw new GatewayError(401, "invalid_api_key", "Invalid or disabled API key");
  }
  const currentMs = input.nowMs ? input.nowMs() : Date.now();
  if (record.expiresAtMs !== null && record.expiresAtMs <= currentMs) {
    throw new GatewayError(401, "api_key_expired", "API key has expired");
  }
  if (record.orgDisabled) {
    throw new GatewayError(403, "organization_disabled", "Organization is disabled");
  }
  if (record.memberUserId !== null && record.memberSuspended) {
    throw new GatewayError(403, "member_suspended", "Organization member is suspended");
  }
  input.onApiKeyAuthenticated?.(record.id, currentMs);
  return record;
}

export function assertModelAllowed(apiKey: AuthenticatedApiKey, publicModelId: string): void {
  if (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(publicModelId)) {
    throw new GatewayError(
      403,
      "model_not_allowed",
      `API key is not permitted to access model ${publicModelId}`,
    );
  }
}
