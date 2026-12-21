import type { QuotaGuard } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { ApiKeySpendWindow } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { verifier } from "@gateway/runtime";
import type { SQL } from "bun";

export type AuthenticatedApiKey = {
  readonly id: string;
  readonly organizationId: string;
  readonly keyHash: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly allowedModels: readonly string[] | null;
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
  key_hash: string;
  key_prefix: string;
  name: string;
  allowed_models: string[] | null;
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
  readonly record: AuthenticatedApiKey | null;
  readonly expiresAtMs: number;
};

export type ApiKeyCache = {
  get(keyHash: string): Promise<AuthenticatedApiKey | null>;
  invalidate(keyHash: string): void;
  clear(): void;
};

export function createApiKeyCache(db: SQL, ttlMs = 30_000, maxEntries = 10_000): ApiKeyCache {
  const entries = new Map<string, CacheEntry>();

  function setEntry(keyHash: string, record: AuthenticatedApiKey | null, nowMs: number): void {
    if (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(keyHash, { record, expiresAtMs: nowMs + ttlMs });
  }

  return {
    async get(keyHash: string): Promise<AuthenticatedApiKey | null> {
      const nowMs = Date.now();
      const cached = entries.get(keyHash);
      if (cached && cached.expiresAtMs > nowMs) {
        return cached.record;
      }
      const [row] = await db<ApiKeyRow[]>`
        SELECT
          k.id,
          k.organization_id,
          k.key_hash,
          k.key_prefix,
          k.name,
          k.allowed_models,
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
        WHERE k.key_hash = ${keyHash}
      `;
      if (!row) {
        setEntry(keyHash, null, nowMs);
        return null;
      }
      const expiresAtMs = row.expires_at ? Date.parse(row.expires_at) : null;
      const record: AuthenticatedApiKey = {
        id: row.id,
        organizationId: row.organization_id,
        keyHash: row.key_hash,
        keyPrefix: row.key_prefix,
        name: row.name,
        allowedModels: Array.isArray(row.allowed_models) ? row.allowed_models : null,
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
      setEntry(keyHash, record, nowMs);
      return record;
    },
    invalidate(keyHash: string): void {
      entries.delete(keyHash);
    },
    clear(): void {
      entries.clear();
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
  if (record.expiresAtMs !== null && record.expiresAtMs <= Date.now()) {
    throw new GatewayError(401, "api_key_expired", "API key has expired");
  }
  if (record.orgDisabled) {
    throw new GatewayError(403, "organization_disabled", "Organization is disabled");
  }
  return record;
}

export function assertModelAllowed(apiKey: AuthenticatedApiKey, publicModelId: string): void {
  if (
    apiKey.allowedModels !== null &&
    apiKey.allowedModels.length > 0 &&
    !apiKey.allowedModels.includes(publicModelId)
  ) {
    throw new GatewayError(
      403,
      "model_not_allowed",
      `API key is not permitted to access model ${publicModelId}`,
    );
  }
}
