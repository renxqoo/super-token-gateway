import { describe, expect, test } from "bun:test";
import type { QuotaGuard } from "@gateway/billing";
import { verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import {
  assertModelAllowed,
  authenticateRequest,
  createApiKeyCache,
  extractRawApiKey,
  type ApiKeyCache,
  type AuthenticatedApiKey,
} from "../auth.ts";
import { loadGatewayConfig } from "../config.ts";
import { createGatewayMetrics } from "../metrics.ts";

const VALID_KEYRING = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeApiKeyRecord(overrides: Partial<AuthenticatedApiKey> = {}): AuthenticatedApiKey {
  return {
    id: "key-1",
    organizationId: "org-1",
    memberUserId: null,
    memberSuspended: false,
    customerGroupId: null,
    keyHash: verifier("sk-live-secret", "pepper-1"),
    keyPrefix: "sk-live-",
    name: "default",
    allowedModels: null,
    tags: [],
    rpmLimit: null,
    tpmLimit: null,
    maxConcurrency: null,
    spendLimitAtoms: null,
    spendLimitWindow: null,
    enabled: true,
    expiresAtMs: null,
    orgSettlementCurrency: "USD",
    orgMinBalanceAtoms: 0n,
    orgMaxConcurrency: 100,
    orgDisabled: false,
    ...overrides,
  };
}

describe("Gateway config, auth, and Prometheus metrics", () => {
  test("loadGatewayConfig enforces DB_MAX_CONNECTIONS <= 64 and validates required env", () => {
    const cfg = loadGatewayConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      ENCRYPTION_KEYS: VALID_KEYRING,
      KEY_PEPPER: "pepper-1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      PII_GUARD_MODE: "redact",
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.gatewayWorkers).toBe(1);
    expect(cfg.dbMaxConnections).toBe(12);
    expect(cfg.upstreamMaxConnections).toBe(4096);
    expect(cfg.upstreamDialConcurrency).toBe(256);
    expect(cfg.adaptiveLowFlushMs).toBe(1);
    expect(cfg.adaptiveHighFlushMs).toBe(3);
    expect(cfg.batchMaxSize).toBe(256);
    expect(cfg.settlementLanes).toBe(4);
    expect(cfg.piiGuardMode).toBe("redact");
    expect(cfg.inferenceLogMode).toBe("errors_only");
    expect(cfg.allowPrivateUpstream).toBe(true);

    const cfgFull = loadGatewayConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      ENCRYPTION_KEYS: VALID_KEYRING,
      KEY_PEPPER: "pepper-1",
      INFERENCE_LOG_MODE: "full",
      DB_MAX_CONNECTIONS: "64",
    });
    expect(cfgFull.inferenceLogMode).toBe("full");
    expect(cfgFull.dbMaxConnections).toBe(64);

    expect(() =>
      loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: VALID_KEYRING,
        KEY_PEPPER: "pepper-1",
        INFERENCE_LOG_MODE: "invalid",
      }),
    ).toThrow(TypeError);

    expect(() =>
      loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: VALID_KEYRING,
        KEY_PEPPER: "pepper-1",
        DB_MAX_CONNECTIONS: "65",
      }),
    ).toThrow(RangeError);

    expect(() =>
      loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: VALID_KEYRING,
        KEY_PEPPER: "pepper-1",
        PII_GUARD_MODE: "invalid",
      }),
    ).toThrow(TypeError);
  });

  test("extractRawApiKey extracts Bearer, x-api-key, x-goog-api-key, and query key in priority order", () => {
    expect(extractRawApiKey(new Headers({ authorization: "Bearer sk-bearer" }))).toBe("sk-bearer");
    expect(extractRawApiKey(new Headers({ "x-api-key": "sk-anthropic" }))).toBe("sk-anthropic");
    expect(extractRawApiKey(new Headers({ "x-goog-api-key": "sk-gemini" }))).toBe("sk-gemini");
    expect(extractRawApiKey(new Headers(), new URL("https://gw.test/v1?key=sk-query"))).toBe(
      "sk-query",
    );
    expect(extractRawApiKey(new Headers())).toBeNull();
  });

  test("authenticateRequest checks revocation tombstone, expiry, org disabled, and allowedModels", async () => {
    const record = makeApiKeyRecord({ allowedModels: ["gpt-4o"] });
    const invalidated: string[] = [];
    let revoked = false;
    let currentRecord: AuthenticatedApiKey | null = record;
    const apiKeyCache: ApiKeyCache = {
      get: async () => currentRecord,
      invalidate: (h) => {
        invalidated.push(h);
      },
      clear: () => undefined,
    };
    const quotaGuard = {
      isKeyRevoked: async () => revoked,
    } as unknown as QuotaGuard;

    const ok = await authenticateRequest({
      headers: new Headers({ authorization: "Bearer sk-live-secret" }),
      keyPepper: "pepper-1",
      apiKeyCache,
      quotaGuard,
      checkRevocationNow: true,
    });
    expect(ok.id).toBe("key-1");
    expect(() => assertModelAllowed(ok, "gpt-4o")).not.toThrow();
    expect(() => assertModelAllowed(ok, "claude-opus")).toThrow(
      expect.objectContaining({ status: 403, code: "model_not_allowed" }),
    );

    revoked = true;
    await expect(
      authenticateRequest({
        headers: new Headers({ authorization: "Bearer sk-live-secret" }),
        keyPepper: "pepper-1",
        apiKeyCache,
        quotaGuard,
        checkRevocationNow: true,
      }),
    ).rejects.toMatchObject({ status: 401, code: "invalid_api_key" });
    expect(invalidated).toEqual([record.keyHash]);

    revoked = false;
    currentRecord = makeApiKeyRecord({ expiresAtMs: Date.now() - 1000 });
    await expect(
      authenticateRequest({
        headers: new Headers({ authorization: "Bearer sk-live-secret" }),
        keyPepper: "pepper-1",
        apiKeyCache,
        quotaGuard,
      }),
    ).rejects.toMatchObject({ status: 401, code: "api_key_expired" });

    currentRecord = makeApiKeyRecord({ orgDisabled: true });
    await expect(
      authenticateRequest({
        headers: new Headers({ authorization: "Bearer sk-live-secret" }),
        keyPepper: "pepper-1",
        apiKeyCache,
        quotaGuard,
      }),
    ).rejects.toMatchObject({ status: 403, code: "organization_disabled" });
  });

  test("GatewayMetrics renders Prometheus counters, histograms, active streams, failovers, and batches", () => {
    const metrics = createGatewayMetrics();
    metrics.recordRequest("chat", 200, 120);
    metrics.recordRequest("chat", 200, 40);
    metrics.recordTtft(35);
    metrics.incrementActiveStreams();
    metrics.recordFailover("rate_limit");
    metrics.recordSettlementBatch(true);
    metrics.recordSettlementBatch(false);
    metrics.incrementRequestLogDropped(3);

    const text = metrics.renderPrometheus();
    expect(text).toContain('stg_gateway_requests_total{operation="chat",status="200"} 2');
    expect(text).toContain("stg_gateway_request_duration_ms_count 2");
    expect(text).toContain("stg_gateway_ttft_ms_count 1");
    expect(text).toContain("stg_gateway_active_streams 1");
    expect(text).toContain('stg_gateway_failovers_total{reason="rate_limit"} 1');
    expect(text).toContain("stg_gateway_settlement_batches_total 2");
    expect(text).toContain("stg_gateway_settlement_errors_total 1");
    expect(text).toContain("stg_gateway_request_log_dropped_total 3");
    expect(metrics.getRequestLogDropped()).toBe(3);

    metrics.decrementActiveStreams();
    metrics.decrementActiveStreams();
    expect(metrics.renderPrometheus()).toContain("stg_gateway_active_streams 0");
  });

  test("H5: negative-cache flood cannot evict valid cached API keys and clear resets both caches", async () => {
    let dbLookups = 0;
    const validHash = verifier("sk-valid-customer", "pepper-1");
    const mockDb = (async (_strings: TemplateStringsArray, hash: string) => {
      dbLookups += 1;
      if (hash !== validHash) return [];
      return [
        {
          id: "key-valid",
          organization_id: "org-1",
          key_hash: validHash,
          key_prefix: "sk-valid",
          name: "valid",
          allowed_models: null,
          tags: ["prod"],
          rpm_limit: null,
          tpm_limit: null,
          max_concurrency: null,
          spend_limit_atoms: null,
          spend_limit_window: null,
          enabled: true,
          expires_at: null,
          settlement_currency: "USD",
          min_balance_atoms: "0",
          org_max_concurrency: 100,
          org_disabled: false,
        },
      ];
    }) as unknown as SQL;

    const cache = createApiKeyCache(mockDb, 30_000, 10, 5_000, 50);
    const first = await cache.get(validHash);
    expect(first?.id).toBe("key-valid");
    expect(dbLookups).toBe(1);

    for (let i = 0; i < 200; i++) {
      expect(await cache.get(`bad-hash-${i}`)).toBeNull();
    }
    const lookupsAfterFlood = dbLookups;
    const second = await cache.get(validHash);
    expect(second?.id).toBe("key-valid");
    expect(dbLookups).toBe(lookupsAfterFlood);

    cache.clear();
    await cache.get(validHash);
    expect(dbLookups).toBe(lookupsAfterFlood + 1);
  });

  test("M7: allowedModels empty array denies all models while null allows all", () => {
    const denyAll = makeApiKeyRecord({ allowedModels: [] });
    expect(() => assertModelAllowed(denyAll, "gpt-4o")).toThrow(
      expect.objectContaining({ status: 403, code: "model_not_allowed" }),
    );
    const allowAll = makeApiKeyRecord({ allowedModels: null });
    expect(() => assertModelAllowed(allowAll, "gpt-4o")).not.toThrow();
  });
});
