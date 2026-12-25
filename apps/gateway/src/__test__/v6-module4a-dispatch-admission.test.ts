import { describe, expect, test } from "bun:test";
import { compileProviderBinding } from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import { compileRatingPlan, DEFAULT_CURRENCY_DECIMALS } from "@gateway/kernel";
import { resolveChannelProvider } from "@gateway/providers";
import { admitInferenceRequest } from "../inference/admission.ts";
import type { DecodedInferenceRequest } from "../inference/types.ts";
import { backfillCardCeilings } from "../pricing.ts";
import { proxyInferenceRequest } from "../proxy.ts";
import type {
  CatalogChannel,
  CatalogChannelKey,
  CatalogModel,
  CatalogModelRoute,
  GatewaySnapshot,
} from "../snapshot.ts";
import { makeGatewayUnitFixture, TEST_RAW_KEY } from "./test-fixture.ts";

describe("Module 4A dispatch and admission regressions", () => {
  test("symptom: dispatch retries moderation 503 on backup channel, aborts on unaffordable fallback #1 instead of trying affordable fallback #2, and ignores tight unary firstContentTimeoutMs", async () => {
    let primaryHits = 0;
    let backupHits = 0;
    const srvPrimary = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        primaryHits += 1;
        return Response.json({
          id: "cmpl-mod-503",
          object: "chat.completion",
          created: 1,
          model: "gpt-4o",
          choices: [
            { index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        });
      },
    });
    const srvBackup = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        backupHits += 1;
        return Response.json({
          id: "cmpl-bak",
          object: "chat.completion",
          created: 1,
          model: "gpt-4o",
          choices: [
            { index: 0, message: { role: "assistant", content: "backup" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        });
      },
    });

    const fxMod = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srvPrimary.port}/v1`,
      secondUpstreamBaseUrl: `http://127.0.0.1:${srvBackup.port}/v1`,
    });
    const throwingModDeps = {
      ...fxMod.deps,
      moderationWebhook: {
        check: async (input: { stage: string }) => {
          if (input.stage === "request") return { action: "allow" as const };
          throw new GatewayError(503, "moderation_timeout", "Moderation timed out");
        },
        close: () => undefined,
      },
    };
    try {
      const modRes = await proxyInferenceRequest({
        deps: throwingModDeps,
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(modRes.status).toBe(503);
      expect(await modRes.text()).toContain("moderation_timeout");
      expect(primaryHits).toBe(1);
      expect(backupHits).toBe(0);
    } finally {
      fxMod.close();
      srvPrimary.stop(true);
      srvBackup.stop(true);
    }

    const slowUnarySrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        await Bun.sleep(2_500);
        return Response.json({ ok: true });
      },
    });
    const fxTimeout = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${slowUnarySrv.port}/v1`,
    });
    try {
      const t0 = performance.now();
      const res = await proxyInferenceRequest({
        deps: {
          ...fxTimeout.deps,
          config: { ...fxTimeout.deps.config, firstContentTimeoutMs: 500 },
        },
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
        }),
      });
      expect(res.status).toBe(503);
      expect(performance.now() - t0).toBeLessThan(1_800);
    } finally {
      fxTimeout.close();
      slowUnarySrv.stop(true);
    }

    let c0Hits = 0;
    let c1Hits = 0;
    let c2Hits = 0;
    const srvC0 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        c0Hits += 1;
        return new Response("upstream down", { status: 503 });
      },
    });
    const srvC1 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        c1Hits += 1;
        return Response.json({ ok: true });
      },
    });
    const srvC2 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        c2Hits += 1;
        return Response.json({
          id: "cmpl-cheap-fallback",
          object: "chat.completion",
          created: 1,
          model: "gpt-4o",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "from cheap c2" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        });
      },
    });

    const fxSkip = makeGatewayUnitFixture({
      upstreamBaseUrl: `http://127.0.0.1:${srvC0.port}/v1`,
    });
    try {
      const makeExtraRoute = (
        id: string,
        chId: string,
        name: string,
        url: string,
        prio: number,
      ) => {
        const resolved = resolveChannelProvider("openai", { base_url: url })!;
        const key: CatalogChannelKey = {
          id: `${chId}-key`,
          channelId: chId,
          label: "k1",
          secret: "sk-up",
          secretHint: "...up",
          weight: 100,
          enabled: true,
          cooldownUntilMs: 0,
          consecutiveFailures: 0,
          lastErrorCode: null,
        };
        const channel: CatalogChannel = {
          id: chId,
          name,
          providerPreset: "openai",
          baseUrl: resolved.baseUrl,
          routingPolicy: {},
          costMultiplierBps: 10_000,
          softBudgetUsdAtoms: null,
          softBudgetWindow: null,
          priority: prio,
          weight: 100,
          enabled: true,
          autoDisabledReason: null,
          runtimeOverride: null,
          keys: [key],
          resolvedProvider: resolved,
        };
        const route: CatalogModelRoute = {
          id,
          modelId: fxSkip.model.id,
          channelId: chId,
          upstreamModelId: fxSkip.model.publicId,
          priority: prio,
          weight: 100,
          operations: [],
          requestPolicy: { conversion_mode: "compat" },
          retryPolicy: undefined,
          fallbackSubsidyPolicy: null,
          enabled: true,
          channel,
          binding: compileProviderBinding(resolved.provider, {
            baseUrl: channel.baseUrl,
            upstreamModel: fxSkip.model.publicId,
            channelAdapterConfig: undefined,
            routeAdapterOverrides: undefined,
            requestPolicy: { conversion_mode: "compat" },
          }),
        };
        return { channel, route };
      };

      const rPrimary = fxSkip.snapshot.routesByModelId.get(fxSkip.model.id)![0]!;
      const rExpensive = makeExtraRoute(
        "r-exp",
        "ch-exp",
        "ch-exp",
        `http://127.0.0.1:${srvC1.port}/v1`,
        80,
      );
      const rCheap = makeExtraRoute(
        "r-cheap",
        "ch-cheap",
        "ch-cheap",
        `http://127.0.0.1:${srvC2.port}/v1`,
        50,
      );

      const skipPlan = compileRatingPlan({
        rateCards: [
          backfillCardCeilings(
            {
              id: "rc-skip-base",
              side: "CUSTOMER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: fxSkip.model.publicId,
              operation: "*",
              rates: {
                input_tokens: { numerator: "100", denominator: "1" },
                output_tokens: { numerator: "100", denominator: "1" },
              },
              ceilings: {},
            },
            fxSkip.model,
          ),
        ],
        modifiers: [
          {
            id: "mod-exp-ch",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            match: { side: "CUSTOMER", model: fxSkip.model.publicId, channel_id: "ch-exp" },
            multiplier: { numerator: "100", denominator: "1" },
          },
        ],
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      });

      const tightSnap: GatewaySnapshot = {
        ...fxSkip.snapshot,
        pricingPlan: skipPlan,
        channelsById: new Map([
          [rPrimary.channel.id, rPrimary.channel],
          [rExpensive.channel.id, rExpensive.channel],
          [rCheap.channel.id, rCheap.channel],
        ]),
        routesByModelId: new Map([[fxSkip.model.id, [rPrimary, rExpensive.route, rCheap.route]]]),
      };

      await fxSkip.quotaGuard.syncBalance({
        organizationId: fxSkip.apiKeyRecord.organizationId,
        currency: "USD",
        cashAtoms: 50_000n,
        grantAtoms: 0n,
        subscriptionAtoms: 0n,
        exactAvailAtoms: 50_000n,
        balanceVersion: 2n,
        hydratedAsOfMs: Date.now(),
        frozenDebt: false,
        nextExpiryMs: 0,
      });

      const skipRes = await proxyInferenceRequest({
        deps: {
          ...fxSkip.deps,
          snapshotStore: { ...fxSkip.deps.snapshotStore, get: () => tightSnap },
        },
        operation: "chat",
        request: new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${TEST_RAW_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            max_tokens: 100,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      });
      expect(skipRes.status).toBe(200);
      expect(await skipRes.text()).toContain("from cheap c2");
      expect(c0Hits).toBe(1);
      expect(c1Hits).toBe(0);
      expect(c2Hits).toBe(1);
    } finally {
      fxSkip.close();
      srvC0.stop(true);
      srvC1.stop(true);
      srvC2.stop(true);
    }
  });

  test("symptom: admission drops channel-discounted primary route when base model snapshot exceeds budget", async () => {
    const fx = makeGatewayUnitFixture({ upstreamBaseUrl: "http://127.0.0.1:1/v1" });
    try {
      const primaryRoute = fx.snapshot.routesByModelId.get(fx.model.id)![0]!;
      const fallbackModel: CatalogModel = {
        ...fx.model,
        id: "01960000-0000-7000-8000-000000000002",
        publicId: "gpt-expensive",
        displayName: "GPT Expensive",
      };
      const fallbackRoute: CatalogModelRoute = {
        ...primaryRoute,
        id: "01960000-0000-7000-8000-000000000019",
        modelId: fallbackModel.id,
        channelId: "ch-other",
        channel: { ...primaryRoute.channel, id: "ch-other", name: "ch-other" },
      };

      const plan = compileRatingPlan({
        rateCards: [
          backfillCardCeilings(
            {
              id: "rc-disc-base",
              side: "CUSTOMER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: fx.model.publicId,
              operation: "*",
              rates: {
                input_tokens: { numerator: "1000", denominator: "1" },
                output_tokens: { numerator: "1000", denominator: "1" },
              },
              ceilings: {},
            },
            fx.model,
          ),
          backfillCardCeilings(
            {
              id: "rc-exp-base",
              side: "CUSTOMER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: fallbackModel.publicId,
              operation: "*",
              rates: {
                input_tokens: { numerator: "2000", denominator: "1" },
                output_tokens: { numerator: "2000", denominator: "1" },
              },
              ceilings: {},
            },
            fallbackModel,
          ),
        ],
        modifiers: [
          {
            id: "mod-primary-channel-discount",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            match: {
              side: "CUSTOMER",
              model: fx.model.publicId,
              channel_id: primaryRoute.channelId,
            },
            multiplier: { numerator: "1", denominator: "4" },
          },
        ],
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      });

      await fx.quotaGuard.syncBalance({
        organizationId: fx.apiKeyRecord.organizationId,
        currency: "USD",
        cashAtoms: 60_000n,
        grantAtoms: 0n,
        subscriptionAtoms: 0n,
        exactAvailAtoms: 60_000n,
        balanceVersion: 2n,
        hydratedAsOfMs: Date.now(),
        frozenDebt: false,
        nextExpiryMs: 0,
      });

      const primaryCand = {
        model: fx.model,
        route: primaryRoute,
        channelKey: primaryRoute.channel.keys[0]!,
      };
      const fallbackCand = {
        model: fallbackModel,
        route: fallbackRoute,
        channelKey: fallbackRoute.channel.keys[0]!,
      };
      const decoded: DecodedInferenceRequest = {
        requestId: "01960000-0000-7000-8000-0000000000f8",
        operation: "embeddings",
        isStream: false,
        clientBody: { model: fx.model.publicId, input: "hello" },
        clientHeaders: new Headers(),
        rawModel: fx.model.publicId,
        routing: {
          primaryModel: fx.model.publicId,
          fallbackModels: [fallbackModel.publicId],
          strategy: "priority",
          enableThinking: false,
          providerPrefs: undefined,
        },
        estimatedInputTokens: 100,
        requestedOutputBound: 0,
        requiredOutputTokens: 0,
        reservationMeasurement: { estimatedInputTokens: 100 },
        startedAtMs: performance.now(),
      };

      const admitted = await admitInferenceRequest({
        deps: fx.deps,
        apiKey: fx.apiKeyRecord,
        snapshot: { ...fx.snapshot, pricingPlan: plan },
        model: fx.model,
        candidateModels: [fx.model, fallbackModel],
        candidates: [primaryCand, fallbackCand],
        primaryCandidate: primaryCand,
        decoded,
      });
      admitted.stopRenew();
      expect(admitted.maxEstAtoms).toBe(25_000n);
      expect(admitted.admittedModelIds.has(fx.model.id)).toBe(true);
      expect(admitted.admittedModelIds.has(fallbackModel.id)).toBe(false);
    } finally {
      fx.close();
    }
  });
});
