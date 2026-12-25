import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard, type QuotaGuard } from "@gateway/billing";
import { compileRatingPlan, DEFAULT_CURRENCY_DECIMALS } from "@gateway/kernel";
import { parseEncryptionKeyring, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import { createApiKeyUsageTracker } from "../api-key-usage-tracker.ts";
import { createGatewayApp } from "../app.ts";
import { authenticateRequest, type ApiKeyCache, type AuthenticatedApiKey } from "../auth.ts";
import { loadGatewayConfig } from "../config.ts";
import { admitInferenceRequest } from "../inference/admission.ts";
import { decodeInferenceRequest } from "../inference/request.ts";
import { backfillCardCeilings } from "../pricing.ts";
import { proxyInferenceRequest } from "../proxy.ts";
import { loadGatewaySnapshot, type CatalogModel, type GatewaySnapshot } from "../snapshot.ts";
import {
  makeGatewayUnitFixture,
  TEST_KEY_HASH,
  TEST_KEY_PEPPER,
  TEST_KEYRING,
  TEST_RAW_KEY,
} from "./test-fixture.ts";

type ArrayParam = {
  readonly kind: "array";
  readonly values: readonly unknown[];
  readonly type: string | undefined;
};

type RecordedQuery = {
  readonly sql: string;
  readonly params: readonly unknown[];
};

function createRecordingSql(
  handler?: (sql: string, params: readonly unknown[]) => Promise<unknown[]> | unknown[],
) {
  const queries: RecordedQuery[] = [];
  const fn = async (strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join("?");
    queries.push({ sql, params });
    return handler ? await handler(sql, params) : [];
  };
  const dbWithHelpers = Object.assign(fn, {
    array(values: unknown[], type?: string): ArrayParam {
      return { kind: "array", values: [...values], type };
    },
    json(value: unknown) {
      return value;
    },
  });
  return {
    db: dbWithHelpers as unknown as SQL,
    queries,
  };
}

function makeCnyAdmissionFixture(opts: {
  globalMinBalanceUsdAtoms: bigint;
  globalMinBalanceCnyAtoms: bigint | null;
  orgBalanceCnyAtoms: bigint;
}) {
  const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1" });
  const cnyRateCard = backfillCardCeilings(
    {
      id: "01960000-0000-7000-8000-000000000009",
      side: "CUSTOMER",
      currency: "CNY",
      basis: "PROVIDER_USAGE",
      model: fx.model.publicId,
      operation: "*",
      rates: {
        input_tokens: { numerator: "100", denominator: "1" },
        output_tokens: { numerator: "200", denominator: "1" },
      },
      ceilings: {},
    },
    fx.model,
  );
  const pricingPlan = compileRatingPlan({
    rateCards: [cnyRateCard],
    fxRates: [
      {
        id: "fx-usd-cny",
        base_currency: "USD",
        quote_currency: "CNY",
        rate: { numerator: "72", denominator: "10" },
        effective_from: "2020-01-01T00:00:00.000Z",
      },
    ],
    currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
  });
  const snapshot: GatewaySnapshot = {
    ...fx.snapshot,
    settings: {
      defaultSettlementCurrency: "CNY",
      globalMinBalanceUsdAtoms: opts.globalMinBalanceUsdAtoms,
      globalMinBalanceCnyAtoms: opts.globalMinBalanceCnyAtoms,
      globalMinBalancePointsAtoms: 0n,
      reservationOutputCapTokens: null,
    },
    pricingPlan,
  };
  const apiKey: AuthenticatedApiKey = {
    ...fx.apiKeyRecord,
    orgSettlementCurrency: "CNY",
    orgMinBalanceAtoms: 0n,
  };
  void fx.quotaGuard.hydrateOrg({
    organizationId: apiKey.organizationId,
    currency: "CNY",
    cashAtoms: opts.orgBalanceCnyAtoms,
    grantAtoms: 0n,
    subscriptionAtoms: 0n,
    exactAvailAtoms: opts.orgBalanceCnyAtoms,
    balanceVersion: 2n,
    hydratedAsOfMs: Date.now(),
    frozenDebt: false,
    nextExpiryMs: 0,
  });
  return { fx, snapshot, apiKey };
}

describe("Stage 1B: platform settings runtime wiring (P1-1)", () => {
  test("loadGatewaySnapshot queries global_min_balance_cny_atoms and reservation_output_cap_tokens without points_per_usd", async () => {
    const keyring = parseEncryptionKeyring(TEST_KEYRING);
    const { db, queries } = createRecordingSql((sql) => {
      if (sql.includes("FROM public.platform_settings")) {
        return [
          { key: "default_settlement_currency", value: '"CNY"' },
          { key: "global_min_balance_usd_atoms", value: '"1000000000"' },
          { key: "global_min_balance_cny_atoms", value: '"500000000"' },
          { key: "global_min_balance_points_atoms", value: "250000" },
          { key: "reservation_output_cap_tokens", value: 16_384 },
        ];
      }
      return [];
    });

    const snapshot = await loadGatewaySnapshot(db, keyring, 7);
    const settingsQuery = queries.find((q) => q.sql.includes("FROM public.platform_settings"));
    expect(settingsQuery).toBeDefined();
    expect(settingsQuery!.sql).toContain("global_min_balance_cny_atoms");
    expect(settingsQuery!.sql).toContain("reservation_output_cap_tokens");
    expect(settingsQuery!.sql).not.toContain("points_per_usd");

    expect(snapshot.settings).toEqual({
      defaultSettlementCurrency: "CNY",
      globalMinBalanceUsdAtoms: 1_000_000_000n,
      globalMinBalanceCnyAtoms: 500_000_000n,
      globalMinBalancePointsAtoms: 250_000n,
      reservationOutputCapTokens: 16_384,
      defaultOrgRpm: null,
      defaultOrgTpm: null,
      gatewayIpAuthFailLimit: 30,
      gatewayIpAuthBlockSec: 300,
      gatewayIpRpmLimit: 0,
    });
    expect("pointsPerUsd" in snapshot.settings).toBe(false);
  });

  test("loadGatewaySnapshot returns null for absent, negative, or out-of-range CNY min balance and reservation cap", async () => {
    const keyring = parseEncryptionKeyring(TEST_KEYRING);

    const empty = createRecordingSql(() => []);
    const emptySnap = await loadGatewaySnapshot(empty.db, keyring, 1);
    expect(emptySnap.settings.globalMinBalanceCnyAtoms).toBeNull();
    expect(emptySnap.settings.reservationOutputCapTokens).toBeNull();

    const zeroCnyAndBounds = createRecordingSql((sql) => {
      if (sql.includes("FROM public.platform_settings")) {
        return [
          { key: "global_min_balance_cny_atoms", value: "0" },
          { key: "reservation_output_cap_tokens", value: "64" },
        ];
      }
      return [];
    });
    const boundSnap = await loadGatewaySnapshot(zeroCnyAndBounds.db, keyring, 2);
    expect(boundSnap.settings.globalMinBalanceCnyAtoms).toBe(0n);
    expect(boundSnap.settings.reservationOutputCapTokens).toBe(64);

    const invalidValues = createRecordingSql((sql) => {
      if (sql.includes("FROM public.platform_settings")) {
        return [
          { key: "global_min_balance_cny_atoms", value: "-100" },
          { key: "reservation_output_cap_tokens", value: 63 },
        ];
      }
      return [];
    });
    const invalidSnap = await loadGatewaySnapshot(invalidValues.db, keyring, 3);
    expect(invalidSnap.settings.globalMinBalanceCnyAtoms).toBeNull();
    expect(invalidSnap.settings.reservationOutputCapTokens).toBeNull();

    const tooLargeCap = createRecordingSql((sql) => {
      if (sql.includes("FROM public.platform_settings")) {
        return [{ key: "reservation_output_cap_tokens", value: 1_000_001 }];
      }
      return [];
    });
    const tooLargeSnap = await loadGatewaySnapshot(tooLargeCap.db, keyring, 4);
    expect(tooLargeSnap.settings.reservationOutputCapTokens).toBeNull();
  });

  test("symptom: global_min_balance_cny_atoms overrides USD->CNY FX fallback when set and falls back to FX when null", async () => {
    const makeDecoded = async (
      fx: ReturnType<typeof makeGatewayUnitFixture>,
      snapshot: GatewaySnapshot,
      apiKey: AuthenticatedApiKey,
    ) =>
      decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 100,
          }),
        }),
        operation: "chat",
        apiKey,
        snapshot,
      });

    const overrideOk = makeCnyAdmissionFixture({
      globalMinBalanceUsdAtoms: 1_000_000_000n,
      globalMinBalanceCnyAtoms: 2_500_000_000n,
      orgBalanceCnyAtoms: 3_000_000_000n,
    });
    try {
      const decoded = await makeDecoded(overrideOk.fx, overrideOk.snapshot, overrideOk.apiKey);
      const admitted = await admitInferenceRequest({
        deps: overrideOk.fx.deps,
        apiKey: overrideOk.apiKey,
        snapshot: overrideOk.snapshot,
        model: overrideOk.fx.model,
        decoded,
      });
      admitted.stopRenew();
      expect(admitted.minBalanceAtoms).toBe(2_500_000_000n);
    } finally {
      overrideOk.fx.close();
    }

    const overrideReject = makeCnyAdmissionFixture({
      globalMinBalanceUsdAtoms: 1_000_000_000n,
      globalMinBalanceCnyAtoms: 2_500_000_000n,
      orgBalanceCnyAtoms: 2_000_000_000n,
    });
    try {
      const decoded = await makeDecoded(
        overrideReject.fx,
        overrideReject.snapshot,
        overrideReject.apiKey,
      );
      await expect(
        admitInferenceRequest({
          deps: overrideReject.fx.deps,
          apiKey: overrideReject.apiKey,
          snapshot: overrideReject.snapshot,
          model: overrideReject.fx.model,
          decoded,
        }),
      ).rejects.toMatchObject({ status: 402, code: "insufficient_balance" });
    } finally {
      overrideReject.fx.close();
    }

    const zeroOverride = makeCnyAdmissionFixture({
      globalMinBalanceUsdAtoms: 1_000_000_000n,
      globalMinBalanceCnyAtoms: 0n,
      orgBalanceCnyAtoms: 500_000n,
    });
    try {
      const decoded = await makeDecoded(
        zeroOverride.fx,
        zeroOverride.snapshot,
        zeroOverride.apiKey,
      );
      const admitted = await admitInferenceRequest({
        deps: zeroOverride.fx.deps,
        apiKey: zeroOverride.apiKey,
        snapshot: zeroOverride.snapshot,
        model: zeroOverride.fx.model,
        decoded,
      });
      admitted.stopRenew();
      expect(admitted.minBalanceAtoms).toBe(0n);
    } finally {
      zeroOverride.fx.close();
    }

    const fxFallbackReject = makeCnyAdmissionFixture({
      globalMinBalanceUsdAtoms: 1_000_000_000n,
      globalMinBalanceCnyAtoms: null,
      orgBalanceCnyAtoms: 7_000_000_000n,
    });
    try {
      const decoded = await makeDecoded(
        fxFallbackReject.fx,
        fxFallbackReject.snapshot,
        fxFallbackReject.apiKey,
      );
      await expect(
        admitInferenceRequest({
          deps: fxFallbackReject.fx.deps,
          apiKey: fxFallbackReject.apiKey,
          snapshot: fxFallbackReject.snapshot,
          model: fxFallbackReject.fx.model,
          decoded,
        }),
      ).rejects.toMatchObject({ status: 402, code: "insufficient_balance" });
    } finally {
      fxFallbackReject.fx.close();
    }

    const fxFallbackOk = makeCnyAdmissionFixture({
      globalMinBalanceUsdAtoms: 1_000_000_000n,
      globalMinBalanceCnyAtoms: null,
      orgBalanceCnyAtoms: 8_000_000_000n,
    });
    try {
      const decoded = await makeDecoded(
        fxFallbackOk.fx,
        fxFallbackOk.snapshot,
        fxFallbackOk.apiKey,
      );
      const admitted = await admitInferenceRequest({
        deps: fxFallbackOk.fx.deps,
        apiKey: fxFallbackOk.apiKey,
        snapshot: fxFallbackOk.snapshot,
        model: fxFallbackOk.fx.model,
        decoded,
      });
      admitted.stopRenew();
      expect(admitted.minBalanceAtoms).toBe(7_200_000_000n);
    } finally {
      fxFallbackOk.fx.close();
    }
  });

  test("symptom: reservation_output_cap_tokens caps both reservation bound and upstream max output tokens when lower than model.maxOutputTokens", async () => {
    const receivedBodies: Record<string, unknown>[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        receivedBodies.push((await req.json()) as Record<string, unknown>);
        return Response.json({
          id: "chatcmpl-cap-1",
          object: "chat.completion",
          created: 1700000000,
          model: "gpt-4o",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "ok" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    });
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${upstream.port}` });
    const bigModel: CatalogModel = { ...fx.model, maxOutputTokens: 32_768 };
    const makeSnapshotWithCap = (cap: number | null): GatewaySnapshot => ({
      ...fx.snapshot,
      settings: {
        ...fx.snapshot.settings,
        reservationOutputCapTokens: cap,
      },
      modelsByPublicId: new Map([[bigModel.publicId, bigModel]]),
      modelsById: new Map([[bigModel.id, bigModel]]),
    });
    try {
      const cappedSnap = makeSnapshotWithCap(1_024);

      const decodedOmitted = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
        operation: "chat",
        apiKey: fx.apiKeyRecord,
        snapshot: cappedSnap,
      });
      expect(decodedOmitted.requestedOutputBound).toBe(1_024);

      const decodedExplicitOverCap = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 16_384,
          }),
        }),
        operation: "chat",
        apiKey: fx.apiKeyRecord,
        snapshot: cappedSnap,
      });
      expect(decodedExplicitOverCap.requestedOutputBound).toBe(1_024);

      const decodedExplicitUnderCap = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 256,
          }),
        }),
        operation: "chat",
        apiKey: fx.apiKeyRecord,
        snapshot: cappedSnap,
      });
      expect(decodedExplicitUnderCap.requestedOutputBound).toBe(256);

      const decodedThinkingOverCap = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/messages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            max_tokens: 8_192,
            messages: [{ role: "user", content: "hi" }],
            thinking: { type: "enabled", budget_tokens: 4_096 },
          }),
        }),
        operation: "messages",
        apiKey: fx.apiKeyRecord,
        snapshot: cappedSnap,
      });
      expect(decodedThinkingOverCap.requestedOutputBound).toBe(1_024);

      const decodedNullCap = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
        operation: "chat",
        apiKey: fx.apiKeyRecord,
        snapshot: makeSnapshotWithCap(null),
      });
      expect(decodedNullCap.requestedOutputBound).toBe(32_768);

      const decodedHigherCap = await decodeInferenceRequest({
        deps: fx.deps,
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
        operation: "chat",
        apiKey: fx.apiKeyRecord,
        snapshot: makeSnapshotWithCap(65_536),
      });
      expect(decodedHigherCap.requestedOutputBound).toBe(32_768);

      const cappedDeps = {
        ...fx.deps,
        snapshotStore: {
          ...fx.deps.snapshotStore,
          get: () => cappedSnap,
        },
      };
      const resOmitted = await proxyInferenceRequest({
        deps: cappedDeps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${TEST_RAW_KEY}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(resOmitted.status).toBe(200);
      expect(receivedBodies[0]?.max_completion_tokens).toBe(1_024);

      const resExplicit = await proxyInferenceRequest({
        deps: cappedDeps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${TEST_RAW_KEY}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 16_384,
          }),
        }),
      });
      expect(resExplicit.status).toBe(200);
      expect(receivedBodies[1]?.max_tokens).toBe(1_024);
    } finally {
      fx.close();
      upstream.stop(true);
    }
  });
});

describe("Stage 1B: zero-hot-path-lock api_keys.last_used_at tracker (P2-2)", () => {
  test("coalesces repeated touches to max timestamp, sorts IDs ascending, and flushes in a single batched UNNEST query", async () => {
    const { db, queries } = createRecordingSql();
    const tracker = createApiKeyUsageTracker(db, { flushIntervalMs: 60_000 });

    const idC = "01960000-0000-7000-8000-000000000033";
    const idA = "01960000-0000-7000-8000-000000000031";
    const idB = "01960000-0000-7000-8000-000000000032";

    tracker.touch(idC, 1_700_000_003_000);
    tracker.touch(idA, 1_700_000_005_000);
    tracker.touch(idA, 1_700_000_001_000);
    tracker.touch(idB, 1_700_000_002_000);
    tracker.touch(idB, 1_700_000_009_000);

    expect(tracker.pendingCount()).toBe(3);
    expect(queries.length).toBe(0);

    await tracker.flush();
    expect(tracker.pendingCount()).toBe(0);
    expect(queries.length).toBe(1);

    const call = queries[0]!;
    expect(call.sql).toContain("UPDATE public.api_keys AS k");
    expect(call.sql).toContain("FROM UNNEST(");
    expect(call.sql).toContain(
      "GREATEST(COALESCE(k.last_used_at, '-infinity'::timestamptz), v.ts)",
    );
    expect(call.sql).toContain("AND (k.last_used_at IS NULL OR k.last_used_at < v.ts)");

    const idsParam = call.params[0] as ArrayParam;
    const tsParam = call.params[1] as ArrayParam;
    expect(idsParam).toEqual({
      kind: "array",
      type: "UUID",
      values: [idA, idB, idC],
    });
    expect(tsParam).toEqual({
      kind: "array",
      type: "TIMESTAMPTZ",
      values: [
        new Date(1_700_000_005_000).toISOString(),
        new Date(1_700_000_009_000).toISOString(),
        new Date(1_700_000_003_000).toISOString(),
      ],
    });
  });

  test("re-queues entries on transient DB failure without throwing, preserves newer concurrent touches, and retries cleanly", async () => {
    let shouldFail = true;
    const flushErrors: { error: unknown; count: number }[] = [];
    const idA = "01960000-0000-7000-8000-000000000031";
    const idB = "01960000-0000-7000-8000-000000000032";
    let releaseFirstQuery: (() => void) | null = null;
    let firstQueryStarted!: () => void;
    const firstQueryReady = new Promise<void>((resolve) => {
      firstQueryStarted = resolve;
    });

    const { db, queries } = createRecordingSql(async () => {
      if (shouldFail) {
        firstQueryStarted();
        await new Promise<void>((resolve) => {
          releaseFirstQuery = resolve;
        });
        throw new Error("transient_pg_error");
      }
      return [];
    });

    const tracker = createApiKeyUsageTracker(db, {
      flushIntervalMs: 60_000,
      onFlushError: (error, count) => {
        flushErrors.push({ error, count });
      },
    });

    tracker.touch(idA, 1_700_000_001_000);
    tracker.touch(idB, 1_700_000_002_000);

    const failedFlush = tracker.flush();
    await firstQueryReady;
    tracker.touch(idA, 1_700_000_010_000);
    releaseFirstQuery!();
    await failedFlush;

    expect(flushErrors.length).toBe(1);
    expect(flushErrors[0]!.count).toBe(2);
    expect(tracker.pendingCount()).toBe(2);

    shouldFail = false;
    await tracker.close();
    expect(tracker.pendingCount()).toBe(0);
    expect(queries.length).toBe(2);

    const retryIds = queries[1]!.params[0] as ArrayParam;
    const retryTs = queries[1]!.params[1] as ArrayParam;
    expect(retryIds.values).toEqual([idA, idB]);
    expect(retryTs.values).toEqual([
      new Date(1_700_000_010_000).toISOString(),
      new Date(1_700_000_002_000).toISOString(),
    ]);
  });

  test("triggers non-blocking flush when reaching maxPendingKeys without overlapping concurrent DB writes", async () => {
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    let releaseWrite: (() => void) | null = null;
    const { db, queries } = createRecordingSql(async () => {
      activeWrites += 1;
      if (activeWrites > maxConcurrentWrites) maxConcurrentWrites = activeWrites;
      if (queries.length === 1) {
        await new Promise<void>((resolve) => {
          releaseWrite = resolve;
        });
      }
      activeWrites -= 1;
      return [];
    });

    const tracker = createApiKeyUsageTracker(db, {
      flushIntervalMs: 60_000,
      maxPendingKeys: 2,
    });

    tracker.touch("01960000-0000-7000-8000-000000000031", 1_700_000_001_000);
    tracker.touch("01960000-0000-7000-8000-000000000032", 1_700_000_002_000);
    expect(queries.length).toBe(1);

    tracker.touch("01960000-0000-7000-8000-000000000033", 1_700_000_003_000);
    tracker.touch("01960000-0000-7000-8000-000000000034", 1_700_000_004_000);
    expect(queries.length).toBe(1);

    releaseWrite!();
    await tracker.close();
    expect(maxConcurrentWrites).toBe(1);
    expect(queries.length).toBe(2);
    expect(tracker.pendingCount()).toBe(0);
  });

  test("authenticateRequest invokes onApiKeyAuthenticated only on success and createGatewayApp flushes on close", async () => {
    const keyHash = verifier("sk-track-key", "pepper-track");
    const baseRecord: AuthenticatedApiKey = {
      id: "01960000-0000-7000-8000-000000000055",
      organizationId: "01960000-0000-7000-8000-000000000041",
      memberUserId: null,
      memberSuspended: false,
      customerGroupId: null,
      keyHash,
      keyPrefix: "sk-track",
      name: "track",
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
    };
    let currentRecord: AuthenticatedApiKey | null = baseRecord;
    const apiKeyCache: ApiKeyCache = {
      get: async () => currentRecord,
      invalidate: () => undefined,
      clear: () => undefined,
    };
    const quotaGuard = {
      isKeyRevoked: async () => false,
    } as unknown as QuotaGuard;
    const touched: { id: string; nowMs: number }[] = [];

    await authenticateRequest({
      headers: new Headers({ authorization: "Bearer sk-track-key" }),
      keyPepper: "pepper-track",
      apiKeyCache,
      quotaGuard,
      nowMs: () => 1_700_000_123_000,
      onApiKeyAuthenticated: (id, nowMs) => {
        touched.push({ id, nowMs });
      },
    });
    expect(touched).toEqual([{ id: baseRecord.id, nowMs: 1_700_000_123_000 }]);

    currentRecord = { ...baseRecord, orgDisabled: true };
    await expect(
      authenticateRequest({
        headers: new Headers({ authorization: "Bearer sk-track-key" }),
        keyPepper: "pepper-track",
        apiKeyCache,
        quotaGuard,
        nowMs: () => 1_700_000_124_000,
        onApiKeyAuthenticated: (id, nowMs) => {
          touched.push({ id, nowMs });
        },
      }),
    ).rejects.toMatchObject({ status: 403, code: "organization_disabled" });
    expect(touched.length).toBe(1);

    const fixedNow = 1_700_000_555_000;
    const { db, queries } = createRecordingSql((sql) => {
      if (sql.includes("FROM public.api_keys")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000031",
            organization_id: "01960000-0000-7000-8000-000000000041",
            key_hash: TEST_KEY_HASH,
            key_prefix: "sk-test-",
            name: "rem-key",
            allowed_models: null,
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
      }
      return [];
    });

    const gw = createGatewayApp({
      db,
      quotaGuard: createMemoryQuotaGuard(),
      nowMs: () => fixedNow,
      config: loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
      }),
    });
    try {
      const res = await gw.app.fetch(
        new Request("http://gw.local/v1/models", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(res.status).toBe(200);
      expect(queries.some((q) => q.sql.includes("UPDATE public.api_keys"))).toBe(false);
    } finally {
      await gw.close();
    }

    const updateQueries = queries.filter((q) => q.sql.includes("UPDATE public.api_keys"));
    expect(updateQueries.length).toBe(1);
    expect((updateQueries[0]!.params[0] as ArrayParam).values).toEqual([
      "01960000-0000-7000-8000-000000000031",
    ]);
    expect((updateQueries[0]!.params[1] as ArrayParam).values).toEqual([
      new Date(fixedNow).toISOString(),
    ]);
  });
});
