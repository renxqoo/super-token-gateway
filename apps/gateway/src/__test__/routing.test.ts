import { describe, expect, test } from "bun:test";
import { compileProviderBinding } from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import type { ChannelRoutingPolicy } from "@gateway/contracts";
import {
  compileRatingPlan,
  DEFAULT_CURRENCY_DECIMALS,
  perMillionRateToAtomRational,
} from "@gateway/kernel";
import { resolveChannelProvider } from "@gateway/providers";
import { backfillCardCeilings, type ModelPricingMeta } from "../pricing.ts";
import {
  GatewayRouter,
  parseRoutingExtensions,
  resolveModelSuffix,
  stripRoutingExtensions,
} from "../routing.ts";
import {
  getRouteProfile,
  type CatalogChannel,
  type CatalogChannelKey,
  type CatalogModel,
  type CatalogModelRoute,
  type ChannelRuntimeOverride,
  type GatewaySnapshot,
} from "../snapshot.ts";

function makeModel(publicId: string, allowedOperations: readonly Operation[] = []): CatalogModel {
  return {
    id: `model-${publicId}`,
    publicId,
    displayName: publicId,
    providerFamily: "openai",
    capabilities: ["chat"],
    allowedOperations,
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
  runtimeOverride?: ChannelRuntimeOverride | null;
  operations?: readonly Operation[];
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
    runtimeOverride: input.runtimeOverride ?? null,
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
    operations: input.operations ?? [],
    requestPolicy: undefined,
    retryPolicy: undefined,
    fallbackSubsidyPolicy: null,
    enabled: true,
    channel,
    binding,
  };
}

const samplePricingPlan = compileRatingPlan({
  rateCards: [
    backfillCardCeilings({
      id: "price-1-sup",
      side: "SUPPLIER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt-4o",
      operation: "*",
      rates: {
        input_tokens: perMillionRateToAtomRational("2.50", "USD"),
        output_tokens: perMillionRateToAtomRational("10.00", "USD"),
      },
      ceilings: {},
    }),
    backfillCardCeilings({
      id: "price-1-cust",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt-4o",
      operation: "*",
      rates: {
        input_tokens: perMillionRateToAtomRational("3.00", "USD"),
        output_tokens: perMillionRateToAtomRational("12.00", "USD"),
      },
      ceilings: {},
    }),
  ],
  currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
});

const samplePricingMeta: ModelPricingMeta = {
  modelId: "model-gpt-4o",
  rateCardIds: ["price-1-sup", "price-1-cust"],
  sourceDigests: ["a".repeat(64), "b".repeat(64)],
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
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "cost",
      providerPrefs: undefined,
    });
    expect(byCost.map((c) => c.route.channelId)).toEqual(["ch-cheap", "ch-nitro", "ch-fast"]);

    const byLatency = router.selectCandidatesForModel({
      model,
      routes,
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "latency",
      providerPrefs: undefined,
    });
    expect(byLatency.map((c) => c.route.channelId)).toEqual(["ch-fast", "ch-nitro", "ch-cheap"]);

    const byThroughput = router.selectCandidatesForModel({
      model,
      routes,
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "throughput",
      providerPrefs: undefined,
    });
    expect(byThroughput.map((c) => c.route.channelId)).toEqual(["ch-nitro", "ch-fast", "ch-cheap"]);

    const byPriority = router.selectCandidatesForModel({
      model,
      routes,
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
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
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: { zdr: true },
    });
    expect(zdrOnly.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);

    const ordered = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: { order: ["zdr-east", "std-west"] },
    });
    expect(ordered.map((c) => c.route.channel.name)).toEqual(["zdr-east", "std-west"]);

    const strictOrder = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: { order: ["zdr-east"], allowFallbacks: false },
    });
    expect(strictOrder.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);

    const ignored = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: { ignore: ["std-west"] },
    });
    expect(ignored.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);

    const parsedDeny = parseRoutingExtensions(
      "gpt-4o",
      { model: "gpt-4o", provider: { data_collection: "deny" } },
      new Map([[model.publicId, model]]),
    );
    expect(parsedDeny.providerPrefs).toEqual({ dataCollection: "deny" });
    const denyOnly = router.selectCandidatesForModel({
      model,
      routes: [zdrEast, stdWest],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: parsedDeny.providerPrefs,
    });
    expect(denyOnly.map((c) => c.route.channel.name)).toEqual(["zdr-east"]);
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
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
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
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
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
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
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

  test("H7: equal-weight keys receive exact 50/50 split without double cursor advance, zero-weight excluded, unequal weights distributed", () => {
    const router = new GatewayRouter({ now: () => 1_000_000 });
    const model = makeModel("gpt-4o");
    const k1 = makeKey("k1", "ch-rr", { weight: 100 });
    const k2 = makeKey("k2", "ch-rr", { weight: 100 });
    const kZero = makeKey("k0", "ch-rr", { weight: 0 });
    const route = makeRoute({
      id: "r-rr",
      model,
      channelId: "ch-rr",
      channelName: "rr-main",
      keys: [k1, k2, kZero],
    });
    const zeroRoute = makeRoute({
      id: "r-zero",
      model,
      channelId: "ch-zero",
      channelName: "zero-ch",
      weight: 0,
    });

    const picks: string[] = [];
    for (let i = 0; i < 6; i++) {
      const cands = router.selectCandidatesForModel({
        model,
        routes: [route, zeroRoute],
        pricingPlan: samplePricingPlan,
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
        operation: "chat",
        strategy: "priority",
        providerPrefs: undefined,
      });
      expect(cands.map((c) => c.channelKey.id)).not.toContain("k0");
      expect(cands.map((c) => c.route.id)).not.toContain("r-zero");
      picks.push(cands[0]!.channelKey.id);
    }
    expect(picks).toEqual(["k1", "k2", "k1", "k2", "k1", "k2"]);

    const wRouter = new GatewayRouter({ now: () => 1_000_000 });
    const wRoute = makeRoute({
      id: "r-wrr",
      model,
      channelId: "ch-wrr",
      channelName: "wrr-main",
      keys: [makeKey("ka", "ch-wrr", { weight: 30 }), makeKey("kb", "ch-wrr", { weight: 10 })],
    });
    const wCounts = new Map<string, number>();
    for (let i = 0; i < 8; i++) {
      const first = wRouter.selectCandidatesForModel({
        model,
        routes: [wRoute],
        pricingPlan: samplePricingPlan,
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
        operation: "chat",
        strategy: "priority",
        providerPrefs: undefined,
      })[0]!.channelKey.id;
      wCounts.set(first, (wCounts.get(first) ?? 0) + 1);
    }
    expect(wCounts.get("ka")).toBe(6);
    expect(wCounts.get("kb")).toBe(2);
  });

  test("M7 & M8: getRouteProfile does not poison priceDigest and syncSnapshotCooldowns prunes and clears recovered PG cooldowns", () => {
    let clock = 2_000_000;
    const router = new GatewayRouter({ now: () => clock });
    const model = makeModel("gpt-4o");
    const route = makeRoute({
      id: "r-meta",
      model,
      channelId: "ch-meta",
      channelName: "meta-ch",
      routingPolicy: { zdr: true, tags: ["tier-1"] },
    });

    router.selectCandidatesForModel({
      model,
      routes: [route],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: { only: ["tier-1"], zdr: true },
    });
    expect(getRouteProfile(route, undefined).priceDigest).toBeNull();
    expect(getRouteProfile(route, samplePricingMeta).priceDigest).not.toBeNull();

    const cooledKey = makeKey("key-pg", "ch-meta", { cooldownUntilMs: clock + 60_000 });
    const localKey = makeKey("key-local", "ch-meta");
    const removedKey = makeKey("key-gone", "ch-gone");
    router.recordKeyRateLimit(localKey.id, 60_000);
    router.recordKeyRateLimit(removedKey.id, 60_000);

    const snap1: GatewaySnapshot = {
      loadedAtMs: clock,
      configEpoch: 1,
      settings: {
        defaultSettlementCurrency: "USD",
        globalMinBalanceUsdAtoms: 0n,
        globalMinBalanceCnyAtoms: null,
        globalMinBalancePointsAtoms: 0n,
        reservationOutputCapTokens: null,
      },
      modelsByPublicId: new Map([[model.publicId, model]]),
      modelsById: new Map([[model.id, model]]),
      channelsById: new Map([
        [route.channel.id, { ...route.channel, keys: [cooledKey, localKey] }],
      ]),
      routesByModelId: new Map(),
      routingPrefsByOrgId: new Map(),
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      pricingMetaByModelId: new Map(),
    };
    router.syncSnapshotCooldowns(snap1);
    expect(router.getKeyCooldownUntilMs(cooledKey.id)).toBe(clock + 60_000);
    expect(router.getKeyCooldownUntilMs(removedKey.id)).toBe(0);

    const recoveredKey = makeKey("key-pg", "ch-meta", { cooldownUntilMs: 0 });
    router.syncSnapshotCooldowns({
      ...snap1,
      configEpoch: 2,
      channelsById: new Map([
        [route.channel.id, { ...route.channel, keys: [recoveredKey, localKey] }],
      ]),
    });
    expect(router.getKeyCooldownUntilMs(cooledKey.id)).toBe(0);
    expect(router.getKeyCooldownUntilMs(localKey.id)).toBeGreaterThan(clock);
  });

  test("enforces route operation allowlists and active channel_runtime_overrides", () => {
    let clock = 10_000_000;
    const router = new GatewayRouter({ now: () => clock });
    const model = makeModel("gpt-4o", ["chat", "embeddings"]);

    const chatOnly = makeRoute({
      id: "r-chat",
      model,
      channelId: "ch-chat",
      channelName: "chat-only",
      priority: 100,
      operations: ["chat"],
    });
    const draining = makeRoute({
      id: "r-drain",
      model,
      channelId: "ch-drain",
      channelName: "draining-ch",
      priority: 200,
      runtimeOverride: {
        forcedStatus: "DRAINING",
        weightOverride: null,
        priorityOverride: null,
        expiresAtMs: clock + 60_000,
      },
    });
    const boosted = makeRoute({
      id: "r-boost",
      model,
      channelId: "ch-boost",
      channelName: "boosted-ch",
      priority: 10,
      runtimeOverride: {
        forcedStatus: "NORMAL",
        weightOverride: 100,
        priorityOverride: 300,
        expiresAtMs: clock + 60_000,
      },
    });

    const chatCands = router.selectCandidatesForModel({
      model,
      routes: [chatOnly, draining, boosted],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(chatCands.map((c) => c.route.channelId)).toEqual(["ch-boost", "ch-chat"]);

    const embCands = router.selectCandidatesForModel({
      model,
      routes: [chatOnly, draining, boosted],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "embeddings",
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(embCands.map((c) => c.route.channelId)).toEqual(["ch-boost"]);

    const disCands = router.selectCandidatesForModel({
      model,
      routes: [chatOnly, draining, boosted],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "videos",
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(disCands).toEqual([]);

    clock += 60_001;
    const afterExpiry = router.selectCandidatesForModel({
      model,
      routes: [chatOnly, draining, boosted],
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: "priority",
      providerPrefs: undefined,
    });
    expect(afterExpiry.map((c) => c.route.channelId)).toEqual(["ch-drain", "ch-chat", "ch-boost"]);
  });

  test("parseRoutingExtensions merges 4-layer org_routing_preferences with request-level overrides", () => {
    const modelsByPublicId = new Map<string, CatalogModel>([
      ["gpt-4o", makeModel("gpt-4o")],
      ["gpt-4o-mini", makeModel("gpt-4o-mini")],
    ]);
    const orgPrefs = {
      organizationId: "org-1",
      defaultProviderSort: "price" as const,
      allowedProviders: ["ch-a", "ch-b"],
      ignoredProviders: ["ch-x"],
      fallbackModels: ["gpt-4o-mini"],
      zdrOnly: true,
    };

    const inherited = parseRoutingExtensions(
      "gpt-4o",
      { model: "gpt-4o" },
      modelsByPublicId,
      "priority",
      orgPrefs,
    );
    expect(inherited.strategy).toBe("cost");
    expect(inherited.hasRequestProviderPrefs).toBe(false);
    expect(inherited.fallbackModels).toEqual(["gpt-4o-mini"]);
    expect(inherited.providerPrefs).toEqual({
      only: ["ch-a", "ch-b"],
      ignore: ["ch-x"],
      zdr: true,
    });

    const overridden = parseRoutingExtensions(
      "gpt-4o",
      {
        model: "gpt-4o",
        provider: {
          order: ["ch-b", "ch-a"],
          sort: "latency",
          only: ["ch-b", "ch-c"],
          ignore: ["ch-y"],
        },
      },
      modelsByPublicId,
      "priority",
      orgPrefs,
    );
    expect(overridden.strategy).toBe("latency");
    expect(overridden.hasRequestProviderPrefs).toBe(true);
    expect(overridden.providerPrefs).toEqual({
      order: ["ch-b", "ch-a"],
      only: ["ch-b", "ch-c"],
      accountOnly: ["ch-a", "ch-b"],
      ignore: ["ch-y", "ch-x"],
      sort: "latency",
      zdr: true,
    });

    const router = new GatewayRouter();
    const model = makeModel("gpt-4o");
    const routes = [
      makeRoute({
        id: "ra",
        model,
        channelId: "ca",
        channelName: "ch-a",
        routingPolicy: { zdr: true },
      }),
      makeRoute({
        id: "rb",
        model,
        channelId: "cb",
        channelName: "ch-b",
        routingPolicy: { zdr: true },
      }),
      makeRoute({
        id: "rc",
        model,
        channelId: "cc",
        channelName: "ch-c",
        routingPolicy: { zdr: true },
      }),
    ];
    const selected = router.selectCandidatesForModel({
      model,
      routes,
      pricingPlan: samplePricingPlan,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      operation: "chat",
      strategy: overridden.strategy,
      providerPrefs: overridden.providerPrefs,
    });
    expect(selected.map((c) => c.route.channel.name)).toEqual(["ch-b"]);
  });
});
