import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard, type QuotaGuard } from "@gateway/billing";
import { compileRatingPlan, DEFAULT_CURRENCY_DECIMALS, type RateCard } from "@gateway/kernel";
import { resolveChannelProvider } from "@gateway/providers";
import { verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import { createGatewayApp } from "../app.ts";
import { createAsyncTaskPoller, sendBestEffortUpstreamCancel } from "../async-tasks-upstream.ts";
import { authenticateRequest, createApiKeyCache } from "../auth.ts";
import { loadGatewayConfig } from "../config.ts";
import { backfillCardCeilings, resolveSupplierPricingSnapshot } from "../pricing.ts";
import { queryPricingRules } from "../pricing-loader.ts";
import { GatewayRouter } from "../routing.ts";
import type { CatalogChannelKey, GatewaySnapshot } from "../snapshot.ts";
import { createSubsidyBudgetTracker } from "../subsidy.ts";
import {
  makeGatewayUnitFixture,
  TEST_KEY_HASH,
  TEST_KEY_PEPPER,
  TEST_KEYRING,
  TEST_RAW_KEY,
} from "./test-fixture.ts";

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
    array(values: unknown[], type?: string) {
      return { kind: "array", values: [...values], type };
    },
    json(value: unknown) {
      return value;
    },
    async begin<T>(
      _isolation: string,
      callback: (tx: typeof dbWithHelpers) => Promise<T>,
    ): Promise<T> {
      return callback(dbWithHelpers);
    },
  });
  return {
    db: dbWithHelpers as unknown as SQL,
    queries,
  };
}

function makeApiKeyDbRow(keyHash: string, id = "01960000-0000-7000-8000-000000000031") {
  return {
    id,
    organization_id: "01960000-0000-7000-8000-000000000041",
    member_user_id: null,
    member_role: null,
    member_suspended: false,
    member_user_disabled: false,
    customer_group_id: null,
    key_hash: keyHash,
    key_prefix: "sk-test-",
    name: "test-key",
    allowed_models: null,
    allowed_ip_cidrs: [],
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
    org_rpm_limit: null,
    org_tpm_limit: null,
    org_allowed_ip_cidrs: [],
    org_disabled: false,
  };
}

describe("Module 4A core regressions: pricing store, auth cache, subsidy, async tasks, routing, credits, config", () => {
  test("symptom: queryPricingRules omits is_dedicated = false and resolveSupplierPricingSnapshot ignores ratedAtMs for scheduled native currency", async () => {
    const { db, queries } = createRecordingSql();
    await queryPricingRules(db);
    const activeQuery = queries.find((q) => q.sql.includes("DISTINCT ON"));
    expect(activeQuery).toBeDefined();
    expect(activeQuery!.sql).toContain("is_dedicated = false");

    const plan = compileRatingPlan({
      rateCards: [
        backfillCardCeilings({
          id: "rc-sup-usd",
          side: "SUPPLIER",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          model: "gpt-4o",
          operation: "chat",
          rates: {
            input_tokens: { numerator: "1000", denominator: "1" },
            output_tokens: { numerator: "2000", denominator: "1" },
          },
          ceilings: {},
        }),
      ],
      fxRates: [
        {
          id: "fx-usd-cny",
          base_currency: "USD",
          quote_currency: "CNY",
          rate: { numerator: "7", denominator: "1" },
          effective_from: "2026-01-01T00:00:00.000Z",
        },
      ],
      modifiers: [
        {
          id: "mod-sup-cny-future",
          layer: "PRODUCT",
          kind: "EXACT_RATE_CARD",
          stacking: "EXCLUSIVE",
          priority: 10,
          enabled: true,
          effective_from: "2026-07-01T00:00:00.000Z",
          match: {
            side: "SUPPLIER",
            model: "gpt-4o",
            operation: "chat",
            channel_id: "ch-cn",
          },
          rate_card: backfillCardCeilings({
            id: "rc-sup-cny",
            side: "SUPPLIER",
            currency: "CNY",
            basis: "PROVIDER_USAGE",
            model: "gpt-4o",
            operation: "chat",
            rates: {
              input_tokens: { numerator: "7000", denominator: "1" },
              output_tokens: { numerator: "14000", denominator: "1" },
            },
            ceilings: {},
          }),
        },
      ],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });

    const beforeSnap = resolveSupplierPricingSnapshot({
      plan,
      modelPublicId: "gpt-4o",
      operation: "chat",
      ratedAtIso: "2026-06-15T00:00:00.000Z",
      ratedAtMs: Date.parse("2026-06-15T00:00:00.000Z"),
      channelId: "ch-cn",
    });
    const afterSnap = resolveSupplierPricingSnapshot({
      plan,
      modelPublicId: "gpt-4o",
      operation: "chat",
      ratedAtIso: "2026-07-15T00:00:00.000Z",
      ratedAtMs: Date.parse("2026-07-15T00:00:00.000Z"),
      channelId: "ch-cn",
    });
    expect(beforeSnap?.snapshot.currency).toBe("USD");
    expect(afterSnap?.snapshot.currency).toBe("CNY");
  });

  test("symptom: in-flight rememberRawKey resurrects an invalidated or cleared API key into rawEntries", async () => {
    const rawKey = "sk-resurrect-check";
    const keyHash = verifier(rawKey, TEST_KEY_PEPPER);
    let releaseLookup!: () => void;
    let lookupStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });

    const mockDb = (async () => {
      lookupStarted();
      await gatePromise;
      return [makeApiKeyDbRow(keyHash)];
    }) as unknown as SQL;

    const cache = createApiKeyCache(mockDb, 30_000, 100);
    const quotaGuard = { isKeyRevoked: async () => false } as unknown as QuotaGuard;

    const inFlightAuth = authenticateRequest({
      headers: new Headers({ authorization: `Bearer ${rawKey}` }),
      keyPepper: TEST_KEY_PEPPER,
      apiKeyCache: cache,
      quotaGuard,
    });
    await startedPromise;
    cache.invalidate(keyHash);
    releaseLookup();
    const returned = await inFlightAuth;
    expect(returned.keyHash).toBe(keyHash);
    expect(cache.getByRawKey?.(rawKey, TEST_KEY_PEPPER)).toBeUndefined();

    const freshDb = (async () => [makeApiKeyDbRow(keyHash)]) as unknown as SQL;
    const cache2 = createApiKeyCache(freshDb, 30_000, 100);
    const rec1 = (await cache2.get(keyHash))!;
    cache2.clear();
    cache2.rememberRawKey?.(rawKey, TEST_KEY_PEPPER, keyHash, rec1);
    expect(cache2.getByRawKey?.(rawKey, TEST_KEY_PEPPER)).toBeUndefined();

    const rec2 = (await cache2.get(keyHash))!;
    cache2.rememberRawKey?.(rawKey, TEST_KEY_PEPPER, keyHash, rec1);
    expect(cache2.getByRawKey?.(rawKey, TEST_KEY_PEPPER)).toBeUndefined();
    cache2.rememberRawKey?.(rawKey, TEST_KEY_PEPPER, keyHash, rec2);
    expect(cache2.getByRawKey?.(rawKey, TEST_KEY_PEPPER)?.record).toBe(rec2);
  });

  test("symptom: subsidy settle and tryConsume drop entire subsidy to 0n when actual overrun exceeds per-request or hourly cap by 1 atom", () => {
    const now = 1_700_000_000_000;
    const tracker = createSubsidyBudgetTracker(() => now);
    const policy = {
      enabled: true,
      maxSubsidyPerRequestAtoms: 80n,
      maxSubsidyPerHourAtoms: 100n,
    };

    const t1 = tracker.tryReserve("r1:org-1", 60n, policy, now);
    const t2 = tracker.tryReserve("r1:org-1", 40n, policy, now);
    expect(t1).not.toBeNull();
    expect(t2).not.toBeNull();

    expect(tracker.settle(t1, 81n, now)).toBe(60n);
    expect(tracker.getHourlyUsedAtoms("r1:org-1", now)).toBe(100n);
    expect(tracker.settle(t2, 45n, now)).toBe(40n);
    expect(tracker.getHourlyUsedAtoms("r1:org-1", now)).toBe(100n);

    const t3 = tracker.tryReserve("r2:org-1", 50n, policy, now);
    expect(t3).not.toBeNull();
    expect(tracker.settle(t3, 95n, now)).toBe(80n);

    expect(tracker.tryConsume(policy, "r2:org-1", 50n, now)).toBe(20n);
    expect(tracker.tryConsume(policy, "r2:org-1", 10n, now)).toBe(0n);
    expect(tracker.tryConsume(policy, "r3:org-1", 120n, now)).toBe(80n);
  });

  test("symptom: async-tasks poller floods upstream without singleflight/cooldown, ignores operation URL, fails 503 on signer errors, and ignores stored request_pricing_context", async () => {
    const seenPaths: string[] = [];
    let pollResponse: Record<string, unknown> = { status: "processing" };
    let pollGate: Promise<void> | null = null;
    let releasePoll: (() => void) | null = null;

    const upSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        seenPaths.push(`${req.method} ${url.pathname}`);
        if (pollGate) await pollGate;
        return Response.json(pollResponse);
      },
    });

    const orgId = "01960000-0000-7000-8000-000000000041";
    const taskId = "01960000-0000-7000-8000-0000000000c1";
    const chargeId = "01960000-0000-7000-8000-0000000000d1";
    const modelId = "01960000-0000-7000-8000-000000000001";
    const calibrationState: { payload: Record<string, unknown> | null } = { payload: null };
    let clock = 1_700_000_000_000;

    const { db } = createRecordingSql((sql, params) => {
      if (sql.includes("FROM public.organizations")) {
        return [{ settlement_currency: "USD", customer_group_id: null }];
      }
      if (sql.includes("FROM public.wallets")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "50000000000",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      }
      if (sql.includes("AS charge_created_at")) {
        return [
          {
            organization_id: orgId,
            charge_id: chargeId,
            charge_created_at: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (sql.includes("FROM public.usage_charges") && sql.includes("FOR UPDATE")) {
        return [
          {
            id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            member_user_id: null,
            model_id: modelId,
            channel_id: null,
            channel_key_id: null,
            operation: "videos",
            customer_currency: "USD",
            customer_cost_atoms: "15000000000",
            supplier_currency: "USD",
            supplier_cost_atoms: "0",
            supplier_cost_usd_atoms: "0",
            fx_rate_snapshot: null,
            created_at_iso: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (sql.includes("UPDATE public.async_tasks") && sql.includes("SET result_json =")) {
        calibrationState.payload = params[0] as Record<string, unknown>;
        return [];
      }
      if (sql.includes("UPDATE public.async_tasks") && sql.includes("RETURNING")) {
        const isSucceeded = sql.includes("status = 'SUCCEEDED'");
        return [
          {
            id: taskId,
            request_id: taskId,
            charge_id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            channel_id: "01960000-0000-7000-8000-000000000021",
            channel_key_id: "01960000-0000-7000-8000-000000000021-key",
            model_public_id: "gpt-4o",
            operation: "videos",
            upstream_task_id: "up-task-42",
            status: isSucceeded ? "SUCCEEDED" : "PROCESSING",
            user_cancelled: false,
            upstream_billed: false,
            failure_category: null,
            refund_eligibility: isSucceeded ? "NOT_APPLICABLE" : "PENDING",
            refund_tx_id: null,
            result_json: isSucceeded ? params[0] : params[1],
            request_pricing_context: { attrs: { quality: "hd" }, requestMetrics: {} },
            created_at: "2026-06-01T12:00:00.000000Z",
            updated_at: "2026-06-01T12:01:00.000000Z",
            completed_at: isSucceeded ? "2026-06-01T12:01:00.000000Z" : null,
          },
        ];
      }
      if (sql.includes("FROM public.async_tasks") && sql.includes("FOR UPDATE")) {
        return [
          {
            id: taskId,
            organization_id: orgId,
            api_key_id: null,
            charge_id: chargeId,
            status: "SUCCEEDED",
            result_json: pollResponse,
          },
        ];
      }
      return [];
    });

    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: `http://127.0.0.1:${upSrv.port}/v1` });
    const formulaCard: RateCard = {
      id: "rc-video-ctx",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: fx.model.publicId,
      operation: "videos",
      rates: {},
      ceilings: { video_seconds: "60" },
      formula: {
        version: 1,
        mode: "expression",
        expr: 'attrs.quality == "hd" ? video_seconds * 1.5 : video_seconds * 1',
        reserve_expr: "video_seconds * 1.5",
        async_calibrate: true,
      },
    };
    const snapWithFormula: GatewaySnapshot = {
      ...fx.snapshot,
      pricingPlan: compileRatingPlan({
        rateCards: [formulaCard],
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      }),
    };
    const deps = {
      ...fx.deps,
      db,
      nowMs: () => clock,
      snapshotStore: { ...fx.deps.snapshotStore, get: () => snapWithFormula },
    };

    try {
      const poller = createAsyncTaskPoller(deps, 2_000);
      const batchTask = {
        id: "01960000-0000-7000-8000-0000000000c9",
        request_id: "01960000-0000-7000-8000-0000000000c9",
        charge_id: null,
        organization_id: orgId,
        api_key_id: null,
        channel_id: "01960000-0000-7000-8000-000000000021",
        channel_key_id: "01960000-0000-7000-8000-000000000021-key",
        model_public_id: fx.model.publicId,
        operation: "batches" as const,
        upstream_task_id: "batch_99",
        status: "QUEUED" as const,
        user_cancelled: false,
        upstream_billed: false,
        failure_category: null,
        refund_eligibility: "PENDING" as const,
        refund_tx_id: null,
        result_json: null,
        request_pricing_context: null,
        created_at: "2026-06-01T12:00:00.000000Z",
        updated_at: "2026-06-01T12:00:00.000000Z",
        completed_at: null,
      };
      await poller.poll(batchTask);
      await sendBestEffortUpstreamCancel(deps, batchTask, new AbortController().signal);
      expect(seenPaths).toContain("GET /v1/batches/batch_99");
      expect(seenPaths).toContain("POST /v1/batches/batch_99/cancel");

      seenPaths.length = 0;
      const videoTask = {
        ...batchTask,
        id: taskId,
        request_id: taskId,
        charge_id: chargeId,
        operation: "videos" as const,
        upstream_task_id: "up-task-42",
        request_pricing_context: { attrs: { quality: "hd" }, requestMetrics: {} },
      };

      pollGate = new Promise<void>((resolve) => {
        releasePoll = resolve;
      });
      const p1 = poller.poll(videoTask);
      const p2 = poller.poll(videoTask);
      releasePoll!();
      pollGate = null;
      await Promise.all([p1, p2]);
      expect(seenPaths).toEqual(["GET /v1/videos/up-task-42"]);

      clock += 500;
      await poller.poll(videoTask);
      expect(seenPaths).toEqual(["GET /v1/videos/up-task-42"]);

      clock += 2_000;
      pollResponse = { status: "succeeded", seconds: 10 };
      const done = await poller.poll(videoTask);
      expect(done.status).toBe("SUCCEEDED");
      expect(seenPaths).toHaveLength(2);
      expect(calibrationState.payload?.billing_calibration).toMatchObject({
        status: "EXACT",
        initial_atoms: "15000000000",
        actual_atoms: "15000000000",
      });

      const vertexChannel = snapWithFormula.channelsById.get(
        "01960000-0000-7000-8000-000000000021",
      )!;
      const vertexResolved = resolveChannelProvider("vertex", {
        base_url: `http://127.0.0.1:${upSrv.port}/v1`,
      })!;
      const brokenVertexSnap: GatewaySnapshot = {
        ...snapWithFormula,
        channelsById: new Map([
          [
            vertexChannel.id,
            {
              ...vertexChannel,
              providerPreset: "vertex",
              resolvedProvider: vertexResolved,
              keys: [{ ...vertexChannel.keys[0]!, secret: "not-valid-service-account-json" }],
            },
          ],
        ]),
      };
      const brokenDeps = {
        ...deps,
        snapshotStore: { ...deps.snapshotStore, get: () => brokenVertexSnap },
      };
      const poller2 = createAsyncTaskPoller(brokenDeps, 2_000);
      const fallbackResult = await poller2.poll(videoTask);
      expect(fallbackResult.status).toBe("QUEUED");
    } finally {
      fx.close();
      upSrv.stop(true);
    }
  });

  test("symptom: routing stale snapshot cooldown blocks recovered key, circuit reset ignores cooldownUntilMs, and consecutiveFailures never decays after quiet window", () => {
    let clock = 10_000_000;
    const router = new GatewayRouter({ now: () => clock });
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1/v1" });
    try {
      const baseChannel = fx.snapshot.channelsById.values().next().value!;
      const cooledKey: CatalogChannelKey = {
        ...baseChannel.keys[0]!,
        cooldownUntilMs: clock + 60_000,
        consecutiveFailures: 2,
      };
      const snap1: GatewaySnapshot = {
        ...fx.snapshot,
        loadedAtMs: clock,
        channelsById: new Map([[baseChannel.id, { ...baseChannel, keys: [cooledKey] }]]),
      };

      router.syncSnapshotCooldowns(snap1);
      expect(router.isKeyInCooldown(cooledKey, clock)).toBe(true);

      clock += 5_000;
      router.recordKeySuccess(cooledKey.id);
      expect(router.isKeyInCooldown(cooledKey, clock)).toBe(false);

      router.syncSnapshotCooldowns({ ...snap1, loadedAtMs: clock + 1_000 });
      expect(router.isKeyInCooldown(cooledKey, clock + 1_000)).toBe(false);

      const newerCooldownKey: CatalogChannelKey = {
        ...cooledKey,
        cooldownUntilMs: clock + 120_000,
      };
      router.syncSnapshotCooldowns({
        ...snap1,
        loadedAtMs: clock + 2_000,
        channelsById: new Map([[baseChannel.id, { ...baseChannel, keys: [newerCooldownKey] }]]),
      });
      expect(router.isKeyInCooldown(newerCooldownKey, clock + 2_000)).toBe(true);

      router.syncSnapshotCooldowns({
        ...snap1,
        loadedAtMs: clock + 3_000,
        channelsById: new Map([
          [
            baseChannel.id,
            {
              ...baseChannel,
              lastCircuitResetAtMs: clock + 3_000,
              keys: [newerCooldownKey],
            },
          ],
        ]),
      });
      expect(router.getKeyCooldownUntilMs(newerCooldownKey.id)).toBe(0);
      expect(router.isKeyInCooldown(newerCooldownKey, clock + 3_000)).toBe(false);

      const quietKey = "key-decay-test";
      expect(router.recordKeyFailure(quietKey, "5xx", "upstream_503")).toBe(0);
      clock += 300_001;
      expect(router.recordKeyFailure(quietKey, "5xx", "upstream_503")).toBe(0);
      clock += 1_000;
      expect(router.recordKeyFailure(quietKey, "5xx", "upstream_503")).toBeGreaterThan(clock);
    } finally {
      fx.close();
    }
  });

  test("symptom: GET /v1/credits rescans wallet_transactions on every request instead of caching by (orgId, balance_version)", async () => {
    const orgId = "01960000-0000-7000-8000-000000000041";
    let balanceVersion = "1";
    let totalUsageAtoms = "100";
    let txScans = 0;
    let clock = 1_700_000_000_000;

    const { db } = createRecordingSql((sql) => {
      if (sql.includes("FROM public.api_keys")) {
        return [makeApiKeyDbRow(TEST_KEY_HASH)];
      }
      if (sql.includes("FROM public.wallets")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "5000",
            balance_version: balanceVersion,
            frozen_debt: false,
            grant_remaining_atoms: "0",
            subscription_remaining_atoms: "0",
          },
        ];
      }
      if (sql.includes("FROM public.wallet_transactions")) {
        txScans += 1;
        return [
          {
            total_credits_atoms: "5100",
            total_usage_atoms: totalUsageAtoms,
          },
        ];
      }
      return [];
    });

    const gw = createGatewayApp({
      db,
      quotaGuard: createMemoryQuotaGuard(),
      nowMs: () => clock,
      config: loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
      }),
    });
    try {
      const r1 = await gw.app.fetch(
        new Request("http://gw.local/v1/credits", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(r1.status).toBe(200);
      expect(
        ((await r1.json()) as { data: { total_usage_atoms: string } }).data.total_usage_atoms,
      ).toBe("100");
      expect(txScans).toBe(1);

      clock += 1_000;
      const r2 = await gw.app.fetch(
        new Request("http://gw.local/v1/credits", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(r2.status).toBe(200);
      expect(txScans).toBe(1);

      balanceVersion = "2";
      totalUsageAtoms = "250";
      const r3 = await gw.app.fetch(
        new Request("http://gw.local/v1/credits", {
          headers: { authorization: `Bearer ${TEST_RAW_KEY}` },
        }),
      );
      expect(r3.status).toBe(200);
      expect(
        ((await r3.json()) as { data: { total_usage_atoms: string } }).data.total_usage_atoms,
      ).toBe("250");
      expect(txScans).toBe(2);
    } finally {
      await gw.close();
    }
  });

  test("symptom: loadGatewayConfig accepts invalid PRIVATE_UPSTREAM_CIDRS without startup CIDR validation", () => {
    const valid = loadGatewayConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      ENCRYPTION_KEYS: TEST_KEYRING,
      KEY_PEPPER: TEST_KEY_PEPPER,
      PRIVATE_UPSTREAM_CIDRS: "10.0.0.0/8, fd00::/8",
    });
    expect(valid.privateUpstreamCidrs).toEqual(["10.0.0.0/8", "fd00::/8"]);

    expect(() =>
      loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
        PRIVATE_UPSTREAM_CIDRS: "not-a-cidr",
      }),
    ).toThrow();
  });
});
