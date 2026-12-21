import { describe, expect, test } from "bun:test";
import type { QuotaGuard } from "@gateway/billing";
import { verifier } from "@gateway/runtime";
import {
  assertModelAllowed,
  authenticateRequest,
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
    keyHash: verifier("sk-live-secret", "pepper-1"),
    keyPrefix: "sk-live-",
    name: "default",
    allowedModels: null,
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
  test("loadGatewayConfig enforces DB_MAX_CONNECTIONS <= 12 and validates required env", () => {
    const cfg = loadGatewayConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      ENCRYPTION_KEYS: VALID_KEYRING,
      KEY_PEPPER: "pepper-1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      PII_GUARD_MODE: "redact",
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.dbMaxConnections).toBe(12);
    expect(cfg.adaptiveLowFlushMs).toBe(1);
    expect(cfg.adaptiveHighFlushMs).toBe(3);
    expect(cfg.batchMaxSize).toBe(256);
    expect(cfg.settlementLanes).toBe(4);
    expect(cfg.piiGuardMode).toBe("redact");
    expect(cfg.allowPrivateUpstream).toBe(true);

    expect(() =>
      loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: VALID_KEYRING,
        KEY_PEPPER: "pepper-1",
        DB_MAX_CONNECTIONS: "13",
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

    const text = metrics.renderPrometheus();
    expect(text).toContain('stg_gateway_requests_total{operation="chat",status="200"} 2');
    expect(text).toContain("stg_gateway_request_duration_ms_count 2");
    expect(text).toContain("stg_gateway_ttft_ms_count 1");
    expect(text).toContain("stg_gateway_active_streams 1");
    expect(text).toContain('stg_gateway_failovers_total{reason="rate_limit"} 1');
    expect(text).toContain("stg_gateway_settlement_batches_total 2");
    expect(text).toContain("stg_gateway_settlement_errors_total 1");

    metrics.decrementActiveStreams();
    metrics.decrementActiveStreams();
    expect(metrics.renderPrometheus()).toContain("stg_gateway_active_streams 0");
  });
});
