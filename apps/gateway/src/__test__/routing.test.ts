import { describe, expect, test } from "bun:test";
import { compileProviderBinding } from "@gateway/ai";
import type { ChannelRoutingPolicy } from "@gateway/contracts";
import { resolveChannelProvider } from "@gateway/providers";
import type { CatalogPricingRecord } from "../pricing.ts";
import {
  GatewayRouter,
  parseRoutingExtensions,
  resolveModelSuffix,
  stripRoutingExtensions,
} from "../routing.ts";
import type {
  CatalogChannel,
  CatalogChannelKey,
  CatalogModel,
  CatalogModelRoute,
} from "../snapshot.ts";

function makeModel(publicId: string): CatalogModel {
  return {
    id: `model-${publicId}`,
    publicId,
    displayName: publicId,
    providerFamily: "openai",
    capabilities: ["chat"],
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    enabled: true,
  };
}

function makeKey(
  id: string,
  channelId: string,
  overrides: Partial<CatalogChannelKey> = {},
): CatalogChannelKey {
  return {
    id,
    channelId,
    label: id,
    secret: `sk-${id}`,
    secretHint: `...${id}`,
    weight: 100,
    enabled: true,
    cooldownUntilMs: 0,
    consecutiveFailures: 0,
    lastErrorCode: null,
    ...overrides,
  };
}

function makeRoute(input: {
  id: string;
  model: CatalogModel;
  channelId: string;
  channelName: string;
  preset?: string;
  priority?: number;
  weight?: number;
  costMultiplierBps?: number;
  routingPolicy?: ChannelRoutingPolicy;
  keys?: CatalogChannelKey[];
}): CatalogModelRoute {
  const preset = input.preset ?? "openai";
  const resolvedProvider = resolveChannelProvider(preset, {
    base_url: `https://${input.channelName}.example.test`,
    routing_policy: input.routingPolicy,
  });
  if (!resolvedProvider) throw new Error(`Unknown preset ${preset}`);
  const channel: CatalogChannel = {
    id: input.channelId,
    name: input.channelName,
    providerPreset: preset,
    baseUrl: resolvedProvider.baseUrl,
    routingPolicy: input.routingPolicy ?? {},
    costMultiplierBps: input.costMultiplierBps ?? 10_000,
    softBudgetUsdAtoms: null,
    softBudgetWindow: null,
    priority: input.priority ?? 100,
    weight: input.weight ?? 100,
    enabled: true,
    autoDisabledReason: null,
    keys: input.keys ?? [makeKey(`${input.channelId}-k1`, input.channelId)],
    resolvedProvider,
  };
  const binding = compileProviderBinding(resolvedProvider.provider, {
    baseUrl: channel.baseUrl,
    upstreamModel: input.model.publicId,
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  return {
    id: input.id,
    modelId: input.model.id,
    channelId: channel.id,
    upstreamModelId: input.model.publicId,
    priority: input.priority ?? 100,
    weight: input.weight ?? 100,
    enabled: true,
    channel,
    binding,
  };
}

const samplePricing: CatalogPricingRecord = {
  id: "price-1",
  modelId: "model-gpt-4o",
  version: 1,
  effectiveFrom: "2026-01-01T00:00:00Z",
  supplierRatesUsd: { input: "2.50", output: "10.00" },
  customerRatesUsd: { input: "3.00", output: "12.00" },
  customerRatesPoints: null,
  source: "MANUAL",
};

describe("GatewayRouter strategies and OpenRouter extensions", () => {
  test("selects routes according to cost, latency, throughput, and priority strategies", () => {
    const model = makeModel("gpt-4o");
    const cheapSlow = makeRoute({
      id: "r-cheap",
      model,
      channelId: "ch-cheap",
      channelName: "cheap-provider",
      priority: 10,
      costMultiplierBps: 7_000,
    });
    const fastExpensive = makeRoute({
      id: "r-fast",
      model,
      channelId: "ch-fast",
      channelName: "fast-provider",
      priority: 50,
      costMultiplierBps: 12_000,
    });
    const highThroughput = makeRoute({
      id: "r-nitro",
      model,
      channelId: "ch-nitro",
      channelName: "nitro-provider",
      priority: 100,
      costMultiplierBps: 10_000,
    });
    const routes = [cheapSlow, fastExpensive, highThroughput];

    const router = new GatewayRouter({ now: () => 1_000_000 });
    router.recordChannelSuccess("ch-cheap", 420, 40, 1000);
    router.recordChannelSuccess("ch-fast", 45, 90, 1000);
    router.recordChannelSuccess("ch-nitro", 160, 260, 1000);

    const byCost = router.selectCandidatesForModel({
      model,
      routes,
      pricing: samplePricing,
      strategy: "cost",
      providerPrefs: undefined,
    });
    expect(byCost.map((c) => c.route.channelId)).toEqual(["ch-cheap", "ch-nitro", "ch-fast"]);

    const byLatency = router.selectCandidatesForModel({
      model,
      routes,
      pricing: samplePricing,
      strategy: "latency",
      providerPrefs: undefined,
    });
    expect(byLatency.map((c) => c.route.channelId)).toEqual(["ch-fast", "ch-nitro", "ch-cheap"]);

    const byThroughput = router.selectCandidatesForModel({
      model,
      routes,
      pricing: samplePricing,
      strategy: "throughput",
      providerPrefs: undefined,
    });
    expect(byThroughput.map((c) => c.route.channelId)).toEqual(["ch-nitro", "ch-fast", "ch-cheap"]);

    const byPriority = router.selectCandidatesForModel({
      model,
      routes,
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(byPriority.map((c) => c.route.channelId)).toEqual(["ch-nitro", "ch-fast", "ch-cheap"]);
  });

  test("parses :nitro, :floor, :thinking suffixes, models[], provider.order, zdr, and allow_fallbacks", () => {
    const gpt4o = makeModel("gpt-4o");
    const claude = makeModel("claude-sonnet");
    const catalog = new Map([
      [gpt4o.publicId, gpt4o],
      [claude.publicId, claude],
    ]);

    expect(resolveModelSuffix("gpt-4o:nitro", catalog)).toEqual({
      modelName: "gpt-4o",
      suffixStrategy: "throughput",
    });
    expect(resolveModelSuffix("gpt-4o:floor", catalog)).toEqual({
      modelName: "gpt-4o",
      suffixStrategy: "cost",
    });
    expect(resolveModelSuffix("claude-sonnet:thinking", catalog)).toEqual({
      modelName: "claude-sonnet",
      enableThinking: true,
    });

    const parsed = parseRoutingExtensions(
      "gpt-4o:nitro",
      {
        model: "gpt-4o:nitro",
        models: ["gpt-4o", "claude-sonnet", "claude-sonnet"],
        provider: { order: ["zdr-east", "std-west"], zdr: true },
      },
      catalog,
      "priority",
    );
    expect(parsed.primaryModel).toBe("gpt-4o");
    expect(parsed.fallbackModels).toEqual(["claude-sonnet"]);
    expect(parsed.strategy).toBe("throughput");
    expect(parsed.providerPrefs).toEqual({ order: ["zdr-east", "std-west"], zdr: true });

    const noFallback = parseRoutingExtensions(
      "gpt-4o",
      {
        model: "gpt-4o",
        models: ["claude-sonnet"],
        provider: { order: ["zdr-east"], allow_fallbacks: false },
      },
      catalog,
    );
    expect(noFallback.fallbackModels).toEqual([]);
    expect(noFallback.providerPrefs?.allowFallbacks).toBe(false);

    const stripped = stripRoutingExtensions(
      {
        model: "gpt-4o:nitro",
        models: ["claude-sonnet"],
        provider: { zdr: true },
        messages: [{ role: "user", content: "hi" }],
      },
      "chat",
      "gpt-4o",
      false,
    );
    expect(stripped.model).toBe("gpt-4o");
    expect("models" in stripped).toBe(false);
    expect("provider" in stripped).toBe(false);
  });

  test("enforces provider.order, provider.zdr, provider.ignore, and allow_fallbacks: false", () => {
    const model = makeModel("gpt-4o");
    const zdrEast = makeRoute({
      id: "r1",
      model,
      channelId: "ch-zdr",
      channelName: "zdr-east",
      priority: 10,
      routingPolicy: { zdr: true, tags: ["tier-a"] },
    });
    const stdWest = makeRoute({
      id: "r2",
      model,
      channelId: "ch-std",
      channelName: "std-west",
      priority: 200,
      routingPolicy: { zdr: false, tags: ["tier-b"] },
    });
    const router = new GatewayRouter({ now: () => 1_000_000 });

    const zdrOnly = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: { zdr: true },
    });
    expect(zdrOnly.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);

    const ordered = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: { order: ["zdr-east", "std-west"] },
    });
    expect(ordered.map((c) => c.route.channel.name)).toEqual(["zdr-east", "std-west"]);

    const strictOrder = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: { order: ["zdr-east"], allowFallbacks: false },
    });
    expect(strictOrder.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);

    const ignored = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: { ignore: ["std-west"] },
    });
    expect(ignored.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);
  });

  test("isolates per-channel-key cooldowns so healthy sibling keys stay 100% available", () => {
    let clock = 5_000_000;
    const router = new GatewayRouter({ now: () => clock });
    const model = makeModel("gpt-4o");
    const keyA = makeKey("key-a", "ch-pool", { weight: 100 });
    const keyB = makeKey("key-b", "ch-pool", { weight: 50 });
    const route = makeRoute({
      id: "r-pool",
      model,
      channelId: "ch-pool",
      channelName: "pool-main",
      keys: [keyA, keyB],
    });

    const initial = router.selectCandidatesForModel({
      model,
      routes: [route],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(initial.map((c) => c.channelKey.id)).toEqual(["key-a", "key-b"]);

    const until1 = router.recordKeyRateLimit("key-a");
    expect(until1).toBe(clock + 30_000);
    expect(router.isKeyInCooldown(keyA, clock)).toBe(true);
    expect(router.isKeyInCooldown(keyB, clock)).toBe(false);

    const after429 = router.selectCandidatesForModel({
      model,
      routes: [route],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(after429.map((c) => c.channelKey.id)).toEqual(["key-b"]);

    clock += 30_001;
    expect(router.isKeyInCooldown(keyA, clock)).toBe(false);
    const until2 = router.recordKeyRateLimit("key-a");
    expect(until2).toBe(clock + 60_000);

    const untilRetryAfter = router.recordKeyRateLimit("key-a", 12_000);
    expect(untilRetryAfter).toBe(clock + 12_000);

    router.recordKeySuccess("key-a");
    expect(router.isKeyInCooldown(keyA, clock)).toBe(false);
    const recovered = router.selectCandidatesForModel({
      model,
      routes: [route],
      pricing: samplePricing,
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(recovered.map((c) => c.channelKey.id)).toEqual(["key-a", "key-b"]);

    router.recordKeyFailure("key-b", "5xx", "upstream_503");
    expect(router.isKeyInCooldown(keyB, clock)).toBe(false);
    const afterSecond5xx = router.recordKeyFailure("key-b", "5xx", "upstream_503");
    expect(afterSecond5xx).toBe(clock + 15_000);
    expect(router.isKeyInCooldown(keyB, clock)).toBe(true);
    expect(router.isKeyInCooldown(keyA, clock)).toBe(false);
  });
});
