import type { QuotaGuard } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { ApiKeySpendWindow, OrgMemberRole } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { inCidrs, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import { buildIpAllowlistError } from "./rate-limit-headers.ts";

export type AuthenticatedApiKey = {
  readonly id: string;
  readonly organizationId: string;
  readonly memberUserId: string | null;
  readonly memberRole?: OrgMemberRole | null | undefined;
  readonly memberSuspended: boolean;
  readonly memberUserDisabled?: boolean | undefined;
  readonly customerGroupId: string | null;
  readonly keyHash: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly allowedModels: readonly string[] | null;
  readonly allowedIpCidrs?: readonly string[] | undefined;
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
  readonly orgRpmLimit?: number | null | undefined;
  readonly orgTpmLimit?: bigint | null | undefined;
  readonly orgAllowedIpCidrs?: readonly string[] | undefined;
  readonly orgDisabled: boolean;
};

type ApiKeyRow = {
  id: string;
  organization_id: string;
  member_user_id?: string | null;
  member_role?: OrgMemberRole | null;
  member_suspended?: boolean | null;
  member_user_disabled?: boolean | null;
  customer_group_id?: string | null;
  key_hash: string;
  key_prefix: string;
  name: string;
  allowed_models: string[] | null;
  allowed_ip_cidrs?: string[] | null;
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
  org_rpm_limit?: number | null;
  org_tpm_limit?: string | null;
  org_allowed_ip_cidrs?: string[] | null;
  org_disabled: boolean;
};

type CacheEntry = {
  readonly record: AuthenticatedApiKey;
  readonly expiresAtMs: number;
};

type RawCacheEntry = {
  readonly keyPepper: string;
  readonly keyHash: string;
  readonly record: AuthenticatedApiKey;
  readonly expiresAtMs: number;
};

export type RawApiKeyLookupResult = {
  readonly keyHash: string;
  readonly record: AuthenticatedApiKey;
};

export type ApiKeyCache = {
  get(keyHash: string): Promise<AuthenticatedApiKey | null>;
  getByRawKey?(rawKey: string, keyPepper: string): RawApiKeyLookupResult | undefined;
  rememberRawKey?(
    rawKey: string,
    keyPepper: string,
    keyHash: string,
    record: AuthenticatedApiKey,
  ): void;
  invalidate(keyHash: string): void;
  clear(): void;
};

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function parseBearerToken(authorization: string): string | null {
  const len = authorization.length;
  if (len <= 7) return null;
  if (
    (authorization.charCodeAt(0) | 32) !== 98 ||
    (authorization.charCodeAt(1) | 32) !== 101 ||
    (authorization.charCodeAt(2) | 32) !== 97 ||
    (authorization.charCodeAt(3) | 32) !== 114 ||
    (authorization.charCodeAt(4) | 32) !== 101 ||
    (authorization.charCodeAt(5) | 32) !== 114
  ) {
    return null;
  }
  let i = 6;
  if (!isAsciiWhitespace(authorization.charCodeAt(i))) return null;
  while (i < len && isAsciiWhitespace(authorization.charCodeAt(i))) i++;
  if (i >= len) return null;
  for (let j = i; j < len; j++) {
    if (isAsciiWhitespace(authorization.charCodeAt(j))) return null;
  }
  return authorization.slice(i);
}

export function createApiKeyCache(
  db: SQL,
  ttlMs = 30_000,
  maxEntries = 10_000,
  negativeTtlMs = 5_000,
  maxNegativeEntries = 1_000,
): ApiKeyCache {
  const entries = new Map<string, CacheEntry>();
  const rawEntries = new Map<string, RawCacheEntry>();
  const rawKeyByHash = new Map<string, string>();
  const negativeCache = new Map<string, number>();
  const inFlight = new Map<string, Promise<AuthenticatedApiKey | null>>();
  const mruPromoteThreshold = Math.floor(maxEntries / 2);

  function deleteRawByHash(keyHash: string): void {
    const existingRaw = rawKeyByHash.get(keyHash);
    if (existingRaw !== undefined) {
      rawKeyByHash.delete(keyHash);
      rawEntries.delete(existingRaw);
    }
  }

  function setPositive(keyHash: string, record: AuthenticatedApiKey, nowMs: number): void {
    negativeCache.delete(keyHash);
    if (entries.has(keyHash)) {
      entries.delete(keyHash);
    } else if (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) {
        entries.delete(oldest);
        deleteRawByHash(oldest);
      }
    }
    entries.set(keyHash, { record, expiresAtMs: nowMs + ttlMs });
  }

  function setNegative(keyHash: string, nowMs: number): void {
    entries.delete(keyHash);
    deleteRawByHash(keyHash);
    if (negativeCache.has(keyHash)) {
      negativeCache.delete(keyHash);
    } else if (negativeCache.size >= maxNegativeEntries) {
      const oldest = negativeCache.keys().next().value;
      if (oldest !== undefined) negativeCache.delete(oldest);
    }
    negativeCache.set(keyHash, nowMs + negativeTtlMs);
  }

  function setRaw(
    rawKey: string,
    keyPepper: string,
    keyHash: string,
    record: AuthenticatedApiKey,
    expiresAtMs: number,
  ): void {
    const prevRawForHash = rawKeyByHash.get(keyHash);
    if (prevRawForHash !== undefined && prevRawForHash !== rawKey) {
      rawEntries.delete(prevRawForHash);
    }
    if (rawEntries.has(rawKey)) {
      rawEntries.delete(rawKey);
    } else if (rawEntries.size >= maxEntries) {
      const oldestRaw = rawEntries.keys().next().value;
      if (oldestRaw !== undefined) {
        const oldestEntry = rawEntries.get(oldestRaw);
        rawEntries.delete(oldestRaw);
        if (oldestEntry && rawKeyByHash.get(oldestEntry.keyHash) === oldestRaw) {
          rawKeyByHash.delete(oldestEntry.keyHash);
        }
      }
    }
    rawEntries.set(rawKey, { keyPepper, keyHash, record, expiresAtMs });
    rawKeyByHash.set(keyHash, rawKey);
  }

  return {
    getByRawKey(rawKey: string, keyPepper: string): RawApiKeyLookupResult | undefined {
      const cached = rawEntries.get(rawKey);
      if (!cached) return undefined;
      const nowMs = Date.now();
      if (cached.expiresAtMs <= nowMs) {
        rawEntries.delete(rawKey);
        if (rawKeyByHash.get(cached.keyHash) === rawKey) {
          rawKeyByHash.delete(cached.keyHash);
        }
        return undefined;
      }
      if (cached.keyPepper !== keyPepper) return undefined;
      if (rawEntries.size >= mruPromoteThreshold) {
        rawEntries.delete(rawKey);
        rawEntries.set(rawKey, cached);
      }
      return { keyHash: cached.keyHash, record: cached.record };
    },

    rememberRawKey(
      rawKey: string,
      keyPepper: string,
      keyHash: string,
      record: AuthenticatedApiKey,
    ): void {
      const existing = entries.get(keyHash);
      const expiresAtMs = existing ? existing.expiresAtMs : Date.now() + ttlMs;
      if (expiresAtMs <= Date.now()) return;
      setRaw(rawKey, keyPepper, keyHash, record, expiresAtMs);
    },

    async get(keyHash: string): Promise<AuthenticatedApiKey | null> {
      const nowMs = Date.now();
      const cached = entries.get(keyHash);
      if (cached) {
        if (cached.expiresAtMs > nowMs) {
          if (entries.size >= mruPromoteThreshold) {
            entries.delete(keyHash);
            entries.set(keyHash, cached);
          }
          return cached.record;
        }
        entries.delete(keyHash);
        deleteRawByHash(keyHash);
      }
      const negExp = negativeCache.get(keyHash);
      if (negExp !== undefined) {
        if (negExp > nowMs) return null;
        negativeCache.delete(keyHash);
      }
      const pending = inFlight.get(keyHash);
      if (pending) return pending;

      let flight: Promise<AuthenticatedApiKey | null> | undefined;
      flight = (async (): Promise<AuthenticatedApiKey | null> => {
        const [row] = await db<ApiKeyRow[]>`
          SELECT
            k.id,
            k.organization_id,
            k.member_user_id,
            m.role AS member_role,
            COALESCE(m.suspended, false) AS member_suspended,
            COALESCE(u.disabled, false) AS member_user_disabled,
            o.customer_group_id,
            k.key_hash,
            k.key_prefix,
            k.name,
            k.allowed_models,
            k.allowed_ip_cidrs,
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
            o.rpm_limit AS org_rpm_limit,
            o.tpm_limit::text AS org_tpm_limit,
            o.allowed_ip_cidrs AS org_allowed_ip_cidrs,
            o.disabled AS org_disabled
          FROM public.api_keys k
          JOIN public.organizations o ON o.id = k.organization_id
          LEFT JOIN public.org_members m
            ON m.organization_id = k.organization_id
            AND m.user_id = k.member_user_id
          LEFT JOIN public.users u
            ON u.id = k.member_user_id
          WHERE k.key_hash = ${keyHash}
        `;
        const completedAtMs = Date.now();
        if (!row) {
          if (inFlight.get(keyHash) === flight) {
            setNegative(keyHash, completedAtMs);
          }
          return null;
        }
        const expiresAtMs = row.expires_at ? Date.parse(row.expires_at) : null;
        const record: AuthenticatedApiKey = {
          id: row.id,
          organizationId: row.organization_id,
          memberUserId: row.member_user_id ?? null,
          memberRole: row.member_role ?? null,
          memberSuspended: row.member_suspended === true,
          memberUserDisabled: row.member_user_disabled === true,
          customerGroupId: row.customer_group_id ?? null,
          keyHash: row.key_hash,
          keyPrefix: row.key_prefix,
          name: row.name,
          allowedModels: Array.isArray(row.allowed_models) ? row.allowed_models : null,
          allowedIpCidrs: Array.isArray(row.allowed_ip_cidrs)
            ? row.allowed_ip_cidrs.filter((item): item is string => typeof item === "string")
            : [],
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
          orgRpmLimit: row.org_rpm_limit ?? null,
          orgTpmLimit:
            row.org_tpm_limit !== null && row.org_tpm_limit !== undefined
              ? BigInt(row.org_tpm_limit)
              : null,
          orgAllowedIpCidrs: Array.isArray(row.org_allowed_ip_cidrs)
            ? row.org_allowed_ip_cidrs.filter((item): item is string => typeof item === "string")
            : [],
          orgDisabled: row.org_disabled,
        };
        if (inFlight.get(keyHash) === flight) {
          setPositive(keyHash, record, completedAtMs);
        }
        return record;
      })();

      inFlight.set(keyHash, flight);
      try {
        return await flight;
      } finally {
        if (inFlight.get(keyHash) === flight) {
          inFlight.delete(keyHash);
        }
      }
    },

    invalidate(keyHash: string): void {
      entries.delete(keyHash);
      deleteRawByHash(keyHash);
      negativeCache.delete(keyHash);
      inFlight.delete(keyHash);
    },

    clear(): void {
      entries.clear();
      rawEntries.clear();
      rawKeyByHash.clear();
      negativeCache.clear();
      inFlight.clear();
    },
  };
}

export function extractRawApiKey(headers: Headers, url?: URL, requestUrl?: string): string | null {
  const authorization = headers.get("authorization")?.trim();
  if (authorization) {
    const bearer = parseBearerToken(authorization);
    if (bearer) return bearer;
  }
  const anthropicKey = headers.get("x-api-key")?.trim();
  if (anthropicKey) return anthropicKey;
  const googleKey = headers.get("x-goog-api-key")?.trim();
  if (googleKey) return googleKey;
  if (url) {
    const queryKey = url.searchParams.get("key")?.trim();
    if (queryKey) return queryKey;
    return null;
  }
  if (requestUrl && requestUrl.includes("?")) {
    try {
      const queryKey = new URL(requestUrl).searchParams.get("key")?.trim();
      if (queryKey) return queryKey;
    } catch {}
  }
  return null;
}

export async function authenticateRequest(input: {
  headers: Headers;
  url?: URL | undefined;
  requestUrl?: string | undefined;
  keyPepper: string;
  apiKeyCache: ApiKeyCache;
  quotaGuard: QuotaGuard;
  checkRevocationNow?: boolean | undefined;
  onApiKeyAuthenticated?: ((apiKeyId: string, nowMs: number) => void) | undefined;
  nowMs?: (() => number) | undefined;
}): Promise<AuthenticatedApiKey> {
  const rawKey = extractRawApiKey(input.headers, input.url, input.requestUrl);
  if (!rawKey) {
    throw new GatewayError(401, "missing_api_key", "Missing API key");
  }

  let keyHash: string;
  let record: AuthenticatedApiKey | null;
  const rawHit = input.apiKeyCache.getByRawKey?.(rawKey, input.keyPepper);
  if (rawHit) {
    keyHash = rawHit.keyHash;
    if (input.checkRevocationNow) {
      const revoked = await input.quotaGuard.isKeyRevoked(keyHash);
      if (revoked) {
        input.apiKeyCache.invalidate(keyHash);
        throw new GatewayError(401, "invalid_api_key", "API key has been revoked");
      }
    }
    record = rawHit.record;
  } else {
    keyHash = verifier(rawKey, input.keyPepper);
    if (input.checkRevocationNow) {
      const revoked = await input.quotaGuard.isKeyRevoked(keyHash);
      if (revoked) {
        input.apiKeyCache.invalidate(keyHash);
        throw new GatewayError(401, "invalid_api_key", "API key has been revoked");
      }
    }
    record = await input.apiKeyCache.get(keyHash);
    if (record && record.enabled) {
      input.apiKeyCache.rememberRawKey?.(rawKey, input.keyPepper, keyHash, record);
    }
  }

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
  if (record.memberUserDisabled === true) {
    throw new GatewayError(403, "account_disabled", "User account is disabled");
  }
  if (record.memberUserId !== null && record.memberSuspended) {
    throw new GatewayError(403, "member_suspended", "Organization member is suspended");
  }
  input.onApiKeyAuthenticated?.(record.id, currentMs);
  return record;
}

export function isRestrictedMemberKey(apiKey: AuthenticatedApiKey): boolean {
  return apiKey.memberUserId !== null && apiKey.memberRole === "MEMBER";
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

export function assertIpAllowed(apiKey: AuthenticatedApiKey, clientIp: string | undefined): void {
  const orgCidrs = apiKey.orgAllowedIpCidrs ?? [];
  const keyCidrs = apiKey.allowedIpCidrs ?? [];
  if (orgCidrs.length === 0 && keyCidrs.length === 0) return;
  if (orgCidrs.length > 0 && (!clientIp || !inCidrs(clientIp, orgCidrs))) {
    throw buildIpAllowlistError("organization");
  }
  if (keyCidrs.length > 0 && (!clientIp || !inCidrs(clientIp, keyCidrs))) {
    throw buildIpAllowlistError("api_key");
  }
}
