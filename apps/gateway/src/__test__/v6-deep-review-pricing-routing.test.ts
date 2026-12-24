import { describe, expect, test } from "bun:test";
import {
  createMemoryQuotaGuard,
  type SettlementBatcher,
  type SettlementItem,
} from "@gateway/billing";
import { compileRatingPlan, DEFAULT_CURRENCY_DECIMALS, type RateCard } from "@gateway/kernel";
import type { SQL } from "bun";
import { createGatewayApp } from "../app.ts";
import { loadGatewayConfig } from "../config.ts";
import { createRequestAccounting } from "../inference/accounting.ts";
import { admitInferenceRequest } from "../inference/admission.ts";
import type { DecodedInferenceRequest } from "../inference/types.ts";
import {
  backfillCardCeilings,
  evaluateSnapshotAtoms,
  resolveCustomerPricingSnapshot,
  resolveSupplierPricingSnapshot,
} from "../pricing.ts";
import { getPlanResolutionCache } from "../pricing-cache.ts";
import { queryPricingRules } from "../pricing-loader.ts";
import { GatewayRouter, type KeyCooldownChangeEvent } from "../routing.ts";
import { makeGatewayUnitFixture, TEST_KEY_PEPPER, TEST_KEYRING } from "./test-fixture.ts";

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
  });
  return {
    db: dbWithHelpers as unknown as SQL,
    queries,
  };
}

describe("v6 deep-review pricing, cooldown persistence, and deployment config regressions", () => {
  test("symptom: formula rate card snapshot cache cross-contaminates across service_tier, attrs, and execution_mode", () => {
    const baseFormulaCard: RateCard = {
      id: "rc-formula-base",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "formula-model",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "128000", output_tokens: "16384" },
      formula: {
        version: 1,
        mode: "expression",
        expr: 'ctx.service_tier == "priority" ? 2 : (ctx.execution_mode == "BATCH" ? 0.5 : (attrs.quality == "hd" ? 1.5 : 1))',
        reserve_expr: "2",
      },
    };
    const modFormulaCard: RateCard = {
      id: "rc-formula-mod",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "mod-formula-model",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "128000", output_tokens: "16384" },
      formula: {
        version: 1,
        mode: "expression",
        expr: 'ctx.service_tier == "priority" ? 3 : 1',
        reserve_expr: "3",
      },
    };
    const plan = compileRatingPlan({
      rateCards: [baseFormulaCard],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const cache = getPlanResolutionCache(plan);
    expect(cache.hasServiceTierModifiers).toBe(true);
    expect(cache.hasAttrsOrMatrix).toBe(true);
    expect(cache.hasExecutionModeModifiers).toBe(true);

    const modOnlyPlan = compileRatingPlan({
      rateCards: [
        backfillCardCeilings({
          id: "rc-plain-base",
          side: "CUSTOMER",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          model: "mod-formula-model",
          operation: "chat",
          rates: { input_tokens: { numerator: "1000", denominator: "1" } },
          ceilings: {},
        }),
      ],
      modifiers: [
        {
          id: "mod-formula-exact",
          layer: "COMMERCIAL",
          kind: "EXACT_RATE_CARD",
          stacking: "EXCLUSIVE",
          priority: 10,
          enabled: true,
          match: {
            side: "CUSTOMER",
            model: "mod-formula-model",
            operation: "chat",
            billing_account_id: "org-1",
          },
          rate_card: modFormulaCard,
        },
      ],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const modCache = getPlanResolutionCache(modOnlyPlan);
    expect(modCache.hasServiceTierModifiers).toBe(true);
    expect(modCache.hasAttrsOrMatrix).toBe(true);

    const ratedAtIso = "2026-06-01T12:00:00.000Z";
    const standardSnap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "formula-model",
      operation: "chat",
      currency: "USD",
      ratedAtIso,
      organizationId: "org-1",
      serviceTier: "standard",
      attrs: { quality: "sd" },
    })!;
    const prioritySnap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "formula-model",
      operation: "chat",
      currency: "USD",
      ratedAtIso,
      organizationId: "org-1",
      serviceTier: "priority",
      attrs: { quality: "sd" },
    })!;
    const hdSnap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "formula-model",
      operation: "chat",
      currency: "USD",
      ratedAtIso,
      organizationId: "org-1",
      serviceTier: "standard",
      attrs: { quality: "hd" },
    })!;
    const batchSnap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "formula-model",
      operation: "chat",
      currency: "USD",
      ratedAtIso,
      organizationId: "org-1",
      executionMode: "BATCH",
      serviceTier: "standard",
      attrs: { quality: "sd" },
    })!;

    expect(evaluateSnapshotAtoms(standardSnap, { input_tokens: "10", output_tokens: "10" })).toBe(
      1_000_000_000n,
    );
    expect(evaluateSnapshotAtoms(prioritySnap, { input_tokens: "10", output_tokens: "10" })).toBe(
      2_000_000_000n,
    );
    expect(evaluateSnapshotAtoms(hdSnap, { input_tokens: "10", output_tokens: "10" })).toBe(
      1_500_000_000n,
    );
    expect(evaluateSnapshotAtoms(batchSnap, { input_tokens: "10", output_tokens: "10" })).toBe(
      500_000_000n,
    );
  });

  test("symptom: queryPricingRules loads future-scheduled referenced rate cards early and admission/accounting omit executionMode, region, and upstreamAccountId", async () => {
    const { db, queries } = createRecordingSql();
    await queryPricingRules(db);
    const refQuery = queries.find(
      (q) => q.sql.includes("FROM public.pricing_modifiers") && q.sql.includes("id IN ("),
    );
    expect(refQuery).toBeDefined();
    expect(refQuery!.sql).toContain("AND effective_from <= now()");

    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1/v1" });
    try {
      const route = fx.snapshot.routesByModelId.get(fx.model.id)![0]!;
      const specialKeyId = route.channel.keys[0]!.id;
      const euChannel = {
        ...route.channel,
        routingPolicy: { ...route.channel.routingPolicy, region: "eu-west" },
      };
      const euRoute = { ...route, channel: euChannel };
      const euCandidate = { model: fx.model, route: euRoute, channelKey: euChannel.keys[0]! };

      const plan = compileRatingPlan({
        rateCards: [
          backfillCardCeilings(
            {
              id: "rc-parity-cust",
              side: "CUSTOMER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: fx.model.publicId,
              operation: "*",
              rates: {
                input_tokens: { numerator: "1000", denominator: "1" },
                output_tokens: { numerator: "2000", denominator: "1" },
              },
              ceilings: {},
            },
            fx.model,
          ),
          backfillCardCeilings(
            {
              id: "rc-parity-sup",
              side: "SUPPLIER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: fx.model.publicId,
              operation: "*",
              rates: {
                input_tokens: { numerator: "500", denominator: "1" },
                output_tokens: { numerator: "1000", denominator: "1" },
              },
              ceilings: {},
            },
            fx.model,
          ),
        ],
        modifiers: [
          {
            id: "mod-region-eu",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            match: { side: "CUSTOMER", model: fx.model.publicId, region: "eu-west" },
            multiplier: { numerator: "3", denominator: "2" },
          },
          {
            id: "mod-upstream-acct",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 20,
            enabled: true,
            match: {
              side: "SUPPLIER",
              model: fx.model.publicId,
              upstream_account_id: specialKeyId,
            },
            multiplier: { numerator: "4", denominator: "5" },
          },
          {
            id: "mod-batch-discount",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 30,
            enabled: true,
            match: { side: "CUSTOMER", model: fx.model.publicId, execution_mode: "BATCH" },
            multiplier: { numerator: "1", denominator: "2" },
          },
        ],
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      });

      const usSnap = resolveCustomerPricingSnapshot({
        plan,
        modelPublicId: fx.model.publicId,
        operation: "chat",
        currency: "USD",
        ratedAtIso: "2026-06-01T00:00:00.000Z",
        organizationId: fx.apiKeyRecord.organizationId,
        region: "us-east",
      })!;
      const euSnap = resolveCustomerPricingSnapshot({
        plan,
        modelPublicId: fx.model.publicId,
        operation: "chat",
        currency: "USD",
        ratedAtIso: "2026-06-01T00:00:00.000Z",
        organizationId: fx.apiKeyRecord.organizationId,
        region: "eu-west",
      })!;
      expect(evaluateSnapshotAtoms(usSnap, { input_tokens: "100", output_tokens: "100" })).toBe(
        300_000n,
      );
      expect(evaluateSnapshotAtoms(euSnap, { input_tokens: "100", output_tokens: "100" })).toBe(
        450_000n,
      );

      const supDefault = resolveSupplierPricingSnapshot({
        plan,
        modelPublicId: fx.model.publicId,
        operation: "chat",
        ratedAtIso: "2026-06-01T00:00:00.000Z",
        upstreamAccountId: "other-key",
      })!;
      const supSpecial = resolveSupplierPricingSnapshot({
        plan,
        modelPublicId: fx.model.publicId,
        operation: "chat",
        ratedAtIso: "2026-06-01T00:00:00.000Z",
        upstreamAccountId: specialKeyId,
      })!;
      expect(evaluateSnapshotAtoms(supDefault, { input_tokens: "100", output_tokens: "100" })).toBe(
        150_000n,
      );
      expect(evaluateSnapshotAtoms(supSpecial, { input_tokens: "100", output_tokens: "100" })).toBe(
        120_000n,
      );

      const settled: SettlementItem[] = [];
      const batcher: SettlementBatcher = {
        submit: async (item) => {
          settled.push(item);
          await fx.quotaGuard.releaseHold(item.organizationId, item.requestId);
          return {
            requestId: item.requestId,
            chargeId: "01960000-0000-7000-8000-000000000099",
            organizationId: item.organizationId,
            status: "COMMITTED",
            subDeductedAtoms: 0n,
            grantDeductedAtoms: 0n,
            cashDeductedAtoms: item.customerCostAtoms,
          };
        },
        drain: async () => undefined,
      };
      const snapshotWithPlan = { ...fx.snapshot, pricingPlan: plan };
      const deps = { ...fx.deps, settlementBatcher: batcher };

      const decodedBatch: DecodedInferenceRequest = {
        requestId: "01960000-0000-7000-8000-0000000000f1",
        operation: "batches",
        isStream: false,
        clientBody: { model: fx.model.publicId },
        clientHeaders: new Headers(),
        rawModel: fx.model.publicId,
        routing: {
          primaryModel: fx.model.publicId,
          fallbackModels: [],
          strategy: "priority",
          enableThinking: false,
          providerPrefs: undefined,
        },
        estimatedInputTokens: 100,
        requestedOutputBound: 100,
        requiredOutputTokens: 0,
        reservationMeasurement: { estimatedInputTokens: 100 },
        startedAtMs: performance.now(),
      };

      const admitted = await admitInferenceRequest({
        deps,
        apiKey: fx.apiKeyRecord,
        snapshot: snapshotWithPlan,
        model: fx.model,
        candidates: [euCandidate],
        primaryCandidate: euCandidate,
        decoded: decodedBatch,
      });
      expect(admitted.maxEstAtoms).toBe(225_000n);

      const accounting = createRequestAccounting(deps, {
        requestId: decodedBatch.requestId,
        apiKey: fx.apiKeyRecord,
        snapshot: snapshotWithPlan,
        decoded: decodedBatch,
        primaryModel: fx.model,
        admitted,
        clientSignal: new AbortController().signal,
        drainSignal: new AbortController().signal,
        handoffStreamLifecycle: () => undefined,
      });
      const out = await accounting.settleSuccess({
        candidate: euCandidate,
        primaryCandidate: euCandidate,
        usage: { input_tokens: "100", output_tokens: "100" },
        latencyMs: 25,
      });
      expect(out.customerCostAtoms).toBe(225_000n);
      expect(out.supplierCostUsdAtoms).toBe(120_000n);
      expect(settled).toHaveLength(1);
    } finally {
      fx.close();
    }
  });

  test("symptom: GatewayRouter key cooldown changes are not emitted or persisted cleanly to public.channel_keys", async () => {
    const clock = 1_700_000_000_000;
    const events: KeyCooldownChangeEvent[] = [];
    const router = new GatewayRouter({
      now: () => clock,
      onKeyCooldownChange: (event) => events.push(event),
    });

    router.recordKeySuccess("healthy-never-failed");
    expect(events).toHaveLength(0);

    router.recordKeyFailure("key-1", "5xx", "upstream_503");
    expect(events.at(-1)).toEqual({
      channelKeyId: "key-1",
      cooldownUntilMs: null,
      consecutiveFailures: 1,
      lastErrorCode: "upstream_503",
    });

    const until = router.recordKeyRateLimit("key-1", 45_000);
    expect(events.at(-1)).toEqual({
      channelKeyId: "key-1",
      cooldownUntilMs: until,
      consecutiveFailures: 2,
      lastErrorCode: "rate_limit_429",
    });

    router.recordKeySuccess("key-1");
    expect(events.at(-1)).toEqual({
      channelKeyId: "key-1",
      cooldownUntilMs: null,
      consecutiveFailures: 0,
      lastErrorCode: null,
    });
    router.recordKeySuccess("key-1");
    expect(events).toHaveLength(3);

    const keyUuid = "01960000-0000-7000-8000-0000000000ee";
    let failWrites = false;
    const { db, queries } = createRecordingSql((sql) => {
      if (sql.includes("UPDATE public.channel_keys") && failWrites) {
        throw new Error("simulated pg outage");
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
    gw.deps.router.recordKeyFailure(keyUuid, "5xx", "upstream_502");
    gw.deps.router.recordKeyRateLimit(keyUuid, 60_000);
    await gw.close();

    const updates = queries.filter((q) => q.sql.includes("UPDATE public.channel_keys"));
    expect(updates).toHaveLength(1);
    expect(updates[0]!.sql).toContain("cooldown_until =");
    expect(updates[0]!.sql).toContain("consecutive_failures =");
    expect(updates[0]!.sql).toContain("last_error_code =");
    expect(updates[0]!.sql).not.toContain("last_error_at");
    expect(updates[0]!.params).toEqual([
      new Date(clock + 60_000).toISOString(),
      2,
      "rate_limit_429",
      keyUuid,
    ]);

    failWrites = true;
    const gwErr = createGatewayApp({
      db,
      quotaGuard: createMemoryQuotaGuard(),
      nowMs: () => clock,
      config: loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
      }),
    });
    gwErr.deps.router.recordKeyRateLimit(keyUuid, 30_000);
    await expect(gwErr.close()).resolves.toBeUndefined();
  });

  test("symptom: production deployment configs omit worker KEY_PEPPER, TRUSTED_PROXY_CIDRS, or retain Pragma header", async () => {
    const compose = await Bun.file("docker-compose.yml").text();
    const gatewaySection = compose.slice(
      compose.indexOf("  gateway:"),
      compose.indexOf("  console-api:"),
    );
    const consoleSection = compose.slice(
      compose.indexOf("  console-api:"),
      compose.indexOf("  worker:"),
    );
    const workerSection = compose.slice(compose.indexOf("  worker:"), compose.indexOf("  caddy:"));

    expect(gatewaySection).toContain(
      "TRUSTED_PROXY_CIDRS: ${TRUSTED_PROXY_CIDRS:-127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16}",
    );
    expect(consoleSection).toContain("KEY_PEPPER:");
    expect(consoleSection).toContain("ALERT_SIGNING_SECRET:");
    expect(consoleSection).toContain(
      "TRUSTED_PROXY_CIDRS: ${TRUSTED_PROXY_CIDRS:-127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16}",
    );
    expect(workerSection).toContain("KEY_PEPPER:");
    expect(workerSection).toContain("ALERT_SIGNING_SECRET:");

    const workerEnv = await Bun.file("infra/worker.example.env").text();
    expect(workerEnv).toContain("KEY_PEPPER=");
    expect(workerEnv).toContain("ALERT_SIGNING_SECRET=");

    const consoleEnv = await Bun.file("infra/console.example.env").text();
    expect(consoleEnv).toContain("KEY_PEPPER=");
    expect(consoleEnv).toContain("ALERT_SIGNING_SECRET=");
    expect(consoleEnv).toContain("TRUSTED_PROXY_CIDRS=127.0.0.1/32,::1/128");

    const gatewayEnv = await Bun.file("infra/gateway.example.env").text();
    expect(gatewayEnv).toContain("TRUSTED_PROXY_CIDRS=127.0.0.1/32,::1/128");

    const caddy = await Bun.file("infra/Caddyfile").text();
    expect(caddy).not.toContain("Pragma");
  });
});
