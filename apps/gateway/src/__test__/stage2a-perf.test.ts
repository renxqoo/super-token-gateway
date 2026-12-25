import { describe, expect, test } from "bun:test";
import { availableParallelism } from "node:os";
import { createMemoryQuotaGuard, type QuotaGuard, type RenewHoldItem } from "@gateway/billing";
import { parseEncryptionKeyring, verifier, VertexTokens } from "@gateway/runtime";
import type { SQL } from "bun";
import { createGatewayApp } from "../app.ts";
import { authenticateRequest, createApiKeyCache, extractRawApiKey } from "../auth.ts";
import { loadGatewayConfig } from "../config.ts";
import { registerSharedHoldRenewal } from "../inference/admission.ts";
import { getCachedKeySigner } from "../inference/ai.ts";
import {
  createSharedIdleTimeoutWheel,
  createStreamReadGuard,
} from "../inference/attempt/response/stream-idle-wheel.ts";
import { decodeInferenceRequest } from "../inference/request.ts";
import { planUsesCharacterPricing } from "../pricing-cache.ts";
import { loadGatewaySnapshot, type CatalogChannelKey } from "../snapshot.ts";
import {
  makeGatewayUnitFixture,
  TEST_KEY_HASH,
  TEST_KEY_PEPPER,
  TEST_KEYRING,
  TEST_RAW_KEY,
} from "./test-fixture.ts";

const BASE_ENV = {
  DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
  ENCRYPTION_KEYS: TEST_KEYRING,
  KEY_PEPPER: TEST_KEY_PEPPER,
};

function makeApiKeyDbRow(keyHash: string, id = "key-sf-1") {
  return {
    id,
    organization_id: "org-sf-1",
    member_user_id: null,
    member_suspended: false,
    customer_group_id: null,
    key_hash: keyHash,
    key_prefix: "sk-sf-",
    name: "sf-key",
    allowed_models: null,
    tags: [],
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
  };
}

describe("Stage 2A: GW-1 config parsing", () => {
  test("parses GATEWAY_WORKERS, UPSTREAM_MAX_CONNECTIONS, UPSTREAM_DIAL_CONCURRENCY, and DB_MAX_CONNECTIONS up to 64", () => {
    const def = loadGatewayConfig(BASE_ENV);
    expect(def.gatewayWorkers).toBe(1);
    expect(def.dbMaxConnections).toBe(12);
    expect(def.upstreamMaxConnections).toBe(4096);
    expect(def.upstreamDialConcurrency).toBe(256);

    const smallInFlight = loadGatewayConfig({ ...BASE_ENV, MAX_IN_FLIGHT: "256" });
    expect(smallInFlight.upstreamMaxConnections).toBe(1024);

    const largeInFlight = loadGatewayConfig({ ...BASE_ENV, MAX_IN_FLIGHT: "16384" });
    expect(largeInFlight.upstreamMaxConnections).toBe(16384);

    const autoWorkers = loadGatewayConfig({ ...BASE_ENV, GATEWAY_WORKERS: "AUTO" });
    expect(autoWorkers.gatewayWorkers).toBe(Math.max(1, Math.min(64, availableParallelism())));

    const explicit = loadGatewayConfig({
      ...BASE_ENV,
      GATEWAY_WORKERS: "8",
      UPSTREAM_MAX_CONNECTIONS: "32768",
      UPSTREAM_DIAL_CONCURRENCY: "1024",
      DB_MAX_CONNECTIONS: "64",
    });
    expect(explicit.gatewayWorkers).toBe(8);
    expect(explicit.upstreamMaxConnections).toBe(32768);
    expect(explicit.upstreamDialConcurrency).toBe(1024);
    expect(explicit.dbMaxConnections).toBe(64);

    expect(() => loadGatewayConfig({ ...BASE_ENV, GATEWAY_WORKERS: "0" })).toThrow(RangeError);
    expect(() => loadGatewayConfig({ ...BASE_ENV, GATEWAY_WORKERS: "65" })).toThrow(RangeError);
    expect(() => loadGatewayConfig({ ...BASE_ENV, GATEWAY_WORKERS: "invalid" })).toThrow(
      RangeError,
    );
    expect(() => loadGatewayConfig({ ...BASE_ENV, UPSTREAM_MAX_CONNECTIONS: "63" })).toThrow(
      RangeError,
    );
    expect(() => loadGatewayConfig({ ...BASE_ENV, UPSTREAM_MAX_CONNECTIONS: "65536" })).toThrow(
      RangeError,
    );
    expect(() => loadGatewayConfig({ ...BASE_ENV, UPSTREAM_DIAL_CONCURRENCY: "7" })).toThrow(
      RangeError,
    );
    expect(() => loadGatewayConfig({ ...BASE_ENV, UPSTREAM_DIAL_CONCURRENCY: "4097" })).toThrow(
      RangeError,
    );
    expect(() => loadGatewayConfig({ ...BASE_ENV, DB_MAX_CONNECTIONS: "65" })).toThrow(RangeError);
  });
});

describe("Stage 2A: GW-2 SharedIdleTimeoutWheel and StreamReadGuard", () => {
  test("fires expired entries, touch extends deadline, and timer stops cleanly when empty", () => {
    let now = 1_000;
    const wheel = createSharedIdleTimeoutWheel({ tickMs: 50, nowMs: () => now });
    expect(wheel.size).toBe(0);
    expect(wheel.timerActive).toBe(false);

    const fired: string[] = [];
    const e1 = wheel.register(now + 100, () => fired.push("e1"));
    wheel.register(now + 200, () => fired.push("e2"));
    expect(wheel.size).toBe(2);
    expect(wheel.timerActive).toBe(true);

    now = 1_050;
    wheel.touch(e1, now + 300);
    wheel.sweep();
    expect(fired).toEqual([]);
    expect(wheel.size).toBe(2);

    now = 1_200;
    wheel.sweep();
    expect(fired).toEqual(["e2"]);
    expect(wheel.size).toBe(1);
    expect(wheel.timerActive).toBe(true);

    wheel.unregister(e1);
    expect(wheel.size).toBe(0);
    expect(wheel.timerActive).toBe(false);

    now = 2_000;
    wheel.sweep();
    expect(fired).toEqual(["e2"]);

    const e3 = wheel.register(now + 10, () => fired.push("e3"));
    expect(wheel.timerActive).toBe(true);
    now = 2_020;
    wheel.sweep();
    expect(fired).toEqual(["e2", "e3"]);
    expect(wheel.size).toBe(0);
    expect(wheel.timerActive).toBe(false);
    wheel.unregister(e3);
  });

  test("StreamReadGuard enforces idle timeout via shared wheel and cleans up on dispose", async () => {
    const wheel = createSharedIdleTimeoutWheel({ tickMs: 20 });
    let upstreamCancelled = false;
    let upstreamAborted = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        upstreamCancelled = true;
      },
    });
    const reader = stream.getReader();
    const clientCtrl = new AbortController();
    const drainCtrl = new AbortController();
    const guard = createStreamReadGuard({
      reader,
      clientSignal: clientCtrl.signal,
      drainSignal: drainCtrl.signal,
      wheel,
      abortUpstream: () => {
        upstreamAborted = true;
      },
    });
    try {
      await expect(guard.read(40)).rejects.toMatchObject({
        status: 502,
        code: "stream_idle_timeout",
      });
      expect(upstreamCancelled).toBe(true);
      expect(upstreamAborted).toBe(true);
      expect(wheel.size).toBe(0);
      expect(wheel.timerActive).toBe(false);
    } finally {
      guard.dispose();
    }
  });
});

describe("Stage 2A: GW-3 Auth cache singleflight, warm rawKey cache, and invalidation", () => {
  test("deduplicates 100 concurrent cold misses to 1 PG query, serves warm rawKey hits, and invalidates both caches on revoke", async () => {
    const rawKey = "sk-singleflight-hot-key";
    const keyHash = verifier(rawKey, TEST_KEY_PEPPER);
    let dbQueries = 0;
    let releaseQuery!: () => void;
    const queryGate = new Promise<void>((resolve) => {
      releaseQuery = resolve;
    });

    const mockDb = (async (_strings: TemplateStringsArray, hash: string) => {
      dbQueries += 1;
      await queryGate;
      return hash === keyHash ? [makeApiKeyDbRow(keyHash)] : [];
    }) as unknown as SQL;

    const cache = createApiKeyCache(mockDb, 30_000, 100);
    const pending = Array.from({ length: 100 }, () => cache.get(keyHash));
    releaseQuery();
    const results = await Promise.all(pending);
    expect(dbQueries).toBe(1);
    for (const r of results) {
      expect(r?.id).toBe("key-sf-1");
    }

    let revoked = false;
    const quotaGuard = {
      isKeyRevoked: async () => revoked,
    } as unknown as QuotaGuard;

    const firstAuth = await authenticateRequest({
      headers: new Headers({ authorization: `Bearer ${rawKey}` }),
      requestUrl: "http://gw.local/v1/chat/completions",
      keyPepper: TEST_KEY_PEPPER,
      apiKeyCache: cache,
      quotaGuard,
    });
    expect(firstAuth.id).toBe("key-sf-1");
    expect(dbQueries).toBe(1);

    expect(cache.getByRawKey?.(rawKey, TEST_KEY_PEPPER)?.record.id).toBe("key-sf-1");
    expect(cache.getByRawKey?.(rawKey, "other-pepper")).toBeUndefined();

    const secondAuth = await authenticateRequest({
      headers: new Headers({ authorization: `Bearer ${rawKey}` }),
      requestUrl: "http://gw.local/v1/chat/completions",
      keyPepper: TEST_KEY_PEPPER,
      apiKeyCache: cache,
      quotaGuard,
    });
    expect(secondAuth.id).toBe("key-sf-1");
    expect(dbQueries).toBe(1);

    revoked = true;
    await expect(
      authenticateRequest({
        headers: new Headers({ authorization: `Bearer ${rawKey}` }),
        requestUrl: "http://gw.local/v1/chat/completions",
        keyPepper: TEST_KEY_PEPPER,
        apiKeyCache: cache,
        quotaGuard,
        checkRevocationNow: true,
      }),
    ).rejects.toMatchObject({ status: 401, code: "invalid_api_key" });

    expect(cache.getByRawKey?.(rawKey, TEST_KEY_PEPPER)).toBeUndefined();

    revoked = false;
    await cache.get(keyHash);
    expect(dbQueries).toBe(2);
  });

  test("MRU promotion prevents hot keys from FIFO eviction and extractRawApiKey parses Bearer lazily without URL allocation", async () => {
    let dbQueries = 0;
    const mockDb = (async (_strings: TemplateStringsArray, hash: string) => {
      dbQueries += 1;
      return [makeApiKeyDbRow(hash, `id-${hash}`)];
    }) as unknown as SQL;

    const cache = createApiKeyCache(mockDb, 30_000, 4);
    await cache.get("h1");
    await cache.get("h2");
    await cache.get("h3");
    await cache.get("h1");
    await cache.get("h4");
    await cache.get("h5");
    const queriesAfterEvict = dbQueries;

    const hotStillCached = await cache.get("h1");
    expect(hotStillCached?.id).toBe("id-h1");
    expect(dbQueries).toBe(queriesAfterEvict);

    expect(
      extractRawApiKey(
        new Headers({ authorization: "Bearer sk-fast-123" }),
        undefined,
        "not a valid url",
      ),
    ).toBe("sk-fast-123");
    expect(extractRawApiKey(new Headers({ authorization: "Bearer a b" }))).toBeNull();
    expect(
      extractRawApiKey(new Headers(), undefined, "http://gw.local/v1/chat?key=sk-lazy-query"),
    ).toBe("sk-lazy-query");
  });
});

describe("Stage 2A: GW-3 SharedHoldRenewer batched renewal", () => {
  test("dispatches due holds via renewHoldBatch instead of individual renewHold calls", async () => {
    let singleCalls = 0;
    const batchCalls: RenewHoldItem[][] = [];
    const mockGuard = {
      renewHold: async () => {
        singleCalls += 1;
        return true;
      },
      renewHoldBatch: async (items: readonly RenewHoldItem[]) => {
        batchCalls.push([...items]);
        return items.map(() => true);
      },
    } as unknown as QuotaGuard;

    const stoppers: (() => void)[] = [];
    try {
      for (let i = 0; i < 8; i++) {
        stoppers.push(registerSharedHoldRenewal(mockGuard, `org-${i % 2}`, `req-${i}`, 5_000, 30));
      }
      await Bun.sleep(100);
      expect(singleCalls).toBe(0);
      expect(batchCalls.length).toBeGreaterThan(0);
      const renewedIds = new Set(batchCalls.flat().map((item) => item.requestId));
      expect(renewedIds.size).toBe(8);
    } finally {
      for (const stop of stoppers) stop();
    }
  });
});

describe("Stage 2A: GW-3 snapshot waves, warm CompiledRatingPlan reuse, signer cache, character skip, and pricing_snapshots JOIN", () => {
  test("loadGatewaySnapshot runs queries in bounded waves (<= 5 concurrent) and reuses CompiledRatingPlan when pricing digest is unchanged", async () => {
    const keyring = parseEncryptionKeyring(TEST_KEYRING);
    let inFlight = 0;
    let maxInFlight = 0;
    let rateNumerator = "1000";

    const mockDb = (async (strings: TemplateStringsArray) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await Bun.sleep(2);
      inFlight -= 1;
      const sql = strings.join("?");
      if (sql.includes("FROM public.models")) {
        return [
          {
            id: "m-1",
            public_id: "gpt-wave",
            display_name: "GPT Wave",
            provider_family: "openai",
            capabilities: ["chat"],
            allowed_operations: ["chat"],
            context_window: 128_000,
            max_output_tokens: 4_096,
            enabled: true,
          },
        ];
      }
      if (sql.includes("FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (sql.includes("DISTINCT ON (model_id, operation, side, currency)")) {
        return [
          {
            id: "pv-1",
            model_id: "m-1",
            operation: "*",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: {
              input_tokens: { numerator: rateNumerator, denominator: "1" },
              output_tokens: { numerator: "2000", denominator: "1" },
            },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "d".repeat(64),
          },
        ];
      }
      return [];
    }) as unknown as SQL;

    const first = await loadGatewaySnapshot(mockDb, keyring, 1);
    expect(maxInFlight).toBeLessThanOrEqual(5);

    const second = await loadGatewaySnapshot(mockDb, keyring, 2, first);
    expect(second.pricingPlan).toBe(first.pricingPlan);
    expect(second.pricingMetaByModelId).toBe(first.pricingMetaByModelId);

    rateNumerator = "1500";
    const third = await loadGatewaySnapshot(mockDb, keyring, 3, second);
    expect(third.pricingPlan).not.toBe(second.pricingPlan);
  });

  test("getCachedKeySigner reuses RequestSigner per CatalogChannelKey, requestCharacters is skipped for token-priced models, and /v1/generation joins pricing_snapshots", async () => {
    const vertexTokens = new VertexTokens();
    const channelKey: CatalogChannelKey = {
      id: "ck-1",
      channelId: "ch-1",
      label: "primary",
      secret: "sk-upstream-key",
      secretHint: "...key",
      weight: 100,
      enabled: true,
      cooldownUntilMs: 0,
      consecutiveFailures: 0,
      lastErrorCode: null,
    };
    const s1 = getCachedKeySigner(channelKey, vertexTokens);
    const s2 = getCachedKeySigner(channelKey, vertexTokens);
    expect(s1).toBe(s2);

    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1/v1" });
    try {
      expect(planUsesCharacterPricing(fx.snapshot.pricingPlan, fx.model.publicId)).toBe(false);
      const decoded = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: "user", content: "hello world" }],
          }),
        }),
        operation: "chat",
        apiKey: fx.apiKeyRecord,
        snapshot: fx.snapshot,
      });
      expect(decoded.inputCharacters).toBeUndefined();
      expect(decoded.reservationMeasurement.inputCharacters).toBeUndefined();
    } finally {
      fx.close();
    }

    const executedSql: string[] = [];
    const mockDb = (async (strings: TemplateStringsArray) => {
      const q = strings.join("?");
      executedSql.push(q);
      if (q.includes("FROM public.api_keys")) {
        return [makeApiKeyDbRow(TEST_KEY_HASH, "01960000-0000-7000-8000-000000000031")];
      }
      if (q.includes("FROM public.usage_charges")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000090",
            request_id: "01960000-0000-7000-8000-000000000091",
            response_id: "chatcmpl-ps-1",
            model_public_id: "gpt-4o",
            operation: "chat",
            channel_name: "ch-1",
            input_tokens: "100",
            output_tokens: "50",
            cache_read_tokens: "0",
            reasoning_tokens: "0",
            media_units: "0",
            customer_cost_atoms: "400000",
            customer_currency: "USD",
            latency_ms: 80,
            ttft_ms: 20,
            pricing_snapshot: { rc: "rc-1", sc: "sc-1" },
            created_at: "2026-12-22T00:00:00.000Z",
          },
        ];
      }
      return [];
    }) as unknown as SQL;

    const gw = createGatewayApp({
      db: mockDb,
      quotaGuard: createMemoryQuotaGuard(),
      config: loadGatewayConfig(BASE_ENV),
    });
    try {
      const res = await gw.app.fetch(
        new Request("http://gw.local/v1/generation?id=chatcmpl-ps-1", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(res.status).toBe(200);
      const genSql = executedSql.find((q) => q.includes("FROM public.usage_charges"));
      expect(genSql).toContain(
        "LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id",
      );
      expect(genSql).toContain("COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot");
    } finally {
      await gw.close();
    }
  });
});
