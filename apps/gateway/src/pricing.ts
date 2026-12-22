import type { AttrValue, Dimension, Operation, Usage } from "@gateway/ai/values";
import type { PricingSnapshotSummary } from "@gateway/db";
import {
  compileSnapshot,
  convertAtomsWithFx,
  createOutputBudgetClamper,
  currencyDecimals as resolveCurrencyDecimals,
  DomainError,
  evaluateCompiledSnapshotInternal,
  findActiveFx,
  multiplyRational,
  quoteCompiledSnapshotReservation,
  resolvePricingSnapshot,
  type CompiledRatingPlan,
  type CompiledSnapshot,
  type CostBreakdown,
  type CurrencyCode,
  type CurrencyDecimalsMap,
  type ExactRational,
  type RateCard,
  type Rational,
  type SettlementCurrency,
  type SnapshotReservationMeasurement,
} from "@gateway/kernel";
import {
  computeTimeCacheKey,
  getPlanResolutionCache,
  getSnapshotUsageFlags,
  putBounded,
  serializeAttrsCacheKey,
  serializeDecimalsCacheKey,
  tryEvaluateFastLinearAtoms,
  tryQuoteFastLinearReservationAtoms,
} from "./pricing-cache.ts";

export type ModelPricingMeta = {
  readonly modelId: string;
  readonly rateCardIds: readonly string[];
  readonly sourceDigests: readonly string[];
};

export type SupplierCostEvaluation = {
  readonly supplierCurrency: CurrencyCode;
  readonly supplierCostAtoms: bigint;
  readonly supplierCostUsdAtoms: bigint;
};

export type BudgetClampDecision =
  | {
      readonly clamped: false;
      readonly affordable: true;
      readonly outputBound: number;
      readonly maxEstAtoms: bigint;
    }
  | {
      readonly clamped: true;
      readonly affordable: true;
      readonly outputBound: number;
      readonly maxEstAtoms: bigint;
    }
  | {
      readonly clamped: false;
      readonly affordable: false;
      readonly outputBound: number;
      readonly maxEstAtoms: bigint;
    };

const priceDigestCache = new WeakMap<ModelPricingMeta, string>();

export function getPriceDigest(meta: ModelPricingMeta): string {
  let digest = priceDigestCache.get(meta);
  if (!digest) {
    digest = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify({
          modelId: meta.modelId,
          rateCardIds: meta.rateCardIds,
          sourceDigests: meta.sourceDigests,
        }),
      )
      .digest("hex");
    priceDigestCache.set(meta, digest);
  }
  return digest;
}

function defaultCeilingForDimension(
  dim: Dimension,
  model?: { contextWindow: number; maxOutputTokens: number },
): string {
  switch (dim) {
    case "output_tokens":
      return String(Math.max(1, model?.maxOutputTokens ?? 16_384));
    case "images":
      return "10";
    case "video_seconds":
      return "600";
    case "audio_seconds":
      return "3600";
    case "audio_ms":
    case "video_ms":
    case "music_ms":
      return "3600000";
    case "characters":
      return "1000000";
    case "requests":
      return "1";
    case "pages":
      return "1000";
    case "search_units":
    case "web_search_calls":
    case "code_interpreter_sessions":
    case "file_search_calls":
      return "100";
    default:
      return String(Math.max(1, model?.contextWindow ?? 128_000));
  }
}

const CONTEXT_CEILING_DIMS: ReadonlySet<Dimension> = new Set<Dimension>([
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
]);

function parsePositiveCeiling(raw: string | undefined): bigint | null {
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return null;
  return BigInt(raw);
}

function modelTokenFloorForDimension(
  dim: Dimension,
  model?: { contextWindow: number; maxOutputTokens: number },
): bigint | null {
  if (!model) return null;
  if (dim === "output_tokens") return BigInt(Math.max(1, model.maxOutputTokens));
  if (CONTEXT_CEILING_DIMS.has(dim)) return BigInt(Math.max(1, model.contextWindow));
  return null;
}

export function backfillCardCeilings(
  card: RateCard,
  model?: { contextWindow: number; maxOutputTokens: number },
): RateCard {
  const needed = new Set<Dimension>();
  for (const dim of Object.keys(card.rates)) needed.add(dim as Dimension);
  if (card.progressive) {
    for (const dim of Object.keys(card.progressive)) needed.add(dim as Dimension);
  }
  if (card.cliff) {
    for (const dim of card.cliff.driver) needed.add(dim);
    for (const tier of card.cliff.tiers) {
      for (const dim of Object.keys(tier.rates)) needed.add(dim as Dimension);
      if (tier.reasoning_rate) needed.add("output_tokens");
    }
  }
  if (card.matrix) {
    for (const entry of card.matrix) {
      for (const dim of Object.keys(entry.rates)) needed.add(dim as Dimension);
      if (entry.reasoning_rate) needed.add("output_tokens");
    }
  }
  if (card.reasoning_rate) needed.add("output_tokens");
  if (card.basis === "REQUEST_COMPLETION") needed.add("requests");
  if (card.basis === "INPUT_CHARACTERS") needed.add("characters");

  let ceilings = card.ceilings;
  let changed = false;
  for (const dim of needed) {
    const existingRaw = ceilings[dim];
    if (existingRaw === undefined) {
      if (!changed) {
        ceilings = { ...ceilings };
        changed = true;
      }
      ceilings[dim] = defaultCeilingForDimension(dim, model);
      continue;
    }
    const floor = modelTokenFloorForDimension(dim, model);
    if (floor !== null) {
      const existing = parsePositiveCeiling(existingRaw);
      if (existing !== null && existing < floor) {
        if (!changed) {
          ceilings = { ...ceilings };
          changed = true;
        }
        ceilings[dim] = floor.toString();
      }
    }
  }
  return changed ? { ...card, ceilings } : card;
}

function cardSpecificity(card: RateCard, model: string, operation: Operation): number {
  const exactModel = card.model === model;
  const wildModel = !card.model || card.model === "*";
  if (!exactModel && !wildModel) return 99;
  const exactOp = card.operation === operation;
  const wildOp = !card.operation || card.operation === "*";
  if (!exactOp && !wildOp) return 99;
  if (exactModel && exactOp) return 1;
  if (exactModel && wildOp) return 2;
  if (wildModel && exactOp) return 3;
  return 4;
}

export function resolveNativeSupplierCurrency(
  plan: CompiledRatingPlan,
  modelPublicId: string,
  operation: Operation,
  channelId?: string,
): CurrencyCode {
  if (channelId) {
    const channelLower = channelId.toLowerCase();
    const modLists = [
      plan.modifiersBySideModel.SUPPLIER.get(modelPublicId),
      plan.wildcardModifiersBySide.SUPPLIER,
    ];
    let bestModPriority = Number.POSITIVE_INFINITY;
    let bestModCurrency: CurrencyCode | null = null;
    for (const list of modLists) {
      if (!list) continue;
      for (const mod of list) {
        if (mod.raw.kind !== "EXACT_RATE_CARD" || !mod.raw.rate_card) continue;
        const m = mod.raw.match;
        if (m.channel_id?.toLowerCase() !== channelLower) continue;
        if (m.operation !== undefined && m.operation !== "*" && m.operation !== operation) continue;
        if (mod.raw.priority < bestModPriority) {
          bestModPriority = mod.raw.priority;
          bestModCurrency = mod.raw.rate_card.currency;
        }
      }
    }
    if (bestModCurrency) return bestModCurrency;
  }

  let bestSpec = 99;
  let bestCurrency: CurrencyCode | null = null;
  const inspect = (cards: readonly RateCard[] | undefined) => {
    if (!cards) return;
    for (const card of cards) {
      const spec = cardSpecificity(card, modelPublicId, operation);
      if (spec === 99) continue;
      if (spec < bestSpec) {
        bestSpec = spec;
        bestCurrency = card.currency;
      } else if (spec === bestSpec && card.currency === "USD") {
        bestCurrency = "USD";
      }
    }
  };
  inspect(plan.cardsBySideModel.SUPPLIER.get(modelPublicId));
  inspect(plan.wildcardCardsBySide.SUPPLIER);
  return bestCurrency ?? "USD";
}

export function resolveCustomerPricingSnapshot(input: {
  readonly plan: CompiledRatingPlan;
  readonly modelPublicId: string;
  readonly operation: Operation;
  readonly currency: SettlementCurrency;
  readonly ratedAtIso: string;
  readonly ratedAtMs?: number | undefined;
  readonly organizationId: string;
  readonly customerGroupId?: string | null | undefined;
  readonly channelId?: string | undefined;
  readonly serviceTier?: string | undefined;
  readonly attrs?: Record<string, AttrValue> | undefined;
}): CompiledSnapshot | null {
  const cache = getPlanResolutionCache(input.plan);
  const timeKey = computeTimeCacheKey(cache, input.ratedAtIso, input.ratedAtMs);
  let cacheKey: string | null = null;
  if (timeKey !== null) {
    const orgKey =
      cache.targetedOrgIds.size > 0
        ? cache.targetedOrgIds.has(input.organizationId.toLowerCase())
          ? input.organizationId.toLowerCase()
          : ""
        : "";
    const groupKey =
      input.customerGroupId && cache.targetedGroupIds.has(input.customerGroupId)
        ? input.customerGroupId
        : "";
    const chLower =
      input.channelId && cache.targetedChannelIds.size > 0 ? input.channelId.toLowerCase() : "";
    const channelKey = chLower && cache.targetedChannelIds.has(chLower) ? chLower : "";
    const tierKey = cache.hasServiceTierModifiers ? (input.serviceTier ?? "standard") : "";
    const attrsKey = cache.hasAttrsOrMatrix ? serializeAttrsCacheKey(input.attrs) : "";
    cacheKey = `${input.modelPublicId}\x1f${input.operation}\x1f${input.currency}\x1f${orgKey}\x1f${groupKey}\x1f${channelKey}\x1f${tierKey}\x1f${attrsKey}\x1f${timeKey}`;
    if (cache.customer.has(cacheKey)) {
      return cache.customer.get(cacheKey) ?? null;
    }
  }
  try {
    const snapshot = resolvePricingSnapshot(input.plan, {
      side: "CUSTOMER",
      model: input.modelPublicId,
      operation: input.operation,
      currency: input.currency,
      rated_at: input.ratedAtIso,
      billing_account_id: input.organizationId,
      ...(input.customerGroupId ? { customer_group_id: input.customerGroupId } : {}),
      ...(input.channelId ? { channel_id: input.channelId } : {}),
      ...(input.serviceTier ? { service_tier: input.serviceTier } : {}),
      ...(input.attrs ? { attrs: input.attrs } : {}),
    });
    const compiled = compileSnapshot(snapshot);
    if (cacheKey !== null) putBounded(cache.customer, cacheKey, compiled);
    return compiled;
  } catch (error) {
    if (error instanceof DomainError && error.code === "tariff_unavailable") {
      if (cacheKey !== null) putBounded(cache.customer, cacheKey, null);
      return null;
    }
    throw error;
  }
}

export function resolveSupplierPricingSnapshot(input: {
  readonly plan: CompiledRatingPlan;
  readonly modelPublicId: string;
  readonly operation: Operation;
  readonly ratedAtIso: string;
  readonly ratedAtMs?: number | undefined;
  readonly channelId?: string | undefined;
  readonly serviceTier?: string | undefined;
  readonly attrs?: Record<string, AttrValue> | undefined;
}): CompiledSnapshot | null {
  const cache = getPlanResolutionCache(input.plan);
  const timeKey = computeTimeCacheKey(cache, input.ratedAtIso, input.ratedAtMs);
  let cacheKey: string | null = null;
  if (timeKey !== null) {
    const chLower =
      input.channelId && cache.targetedChannelIds.size > 0 ? input.channelId.toLowerCase() : "";
    const channelKey = chLower && cache.targetedChannelIds.has(chLower) ? chLower : "";
    const tierKey = cache.hasServiceTierModifiers ? (input.serviceTier ?? "standard") : "";
    const attrsKey = cache.hasAttrsOrMatrix ? serializeAttrsCacheKey(input.attrs) : "";
    cacheKey = `${input.modelPublicId}\x1f${input.operation}\x1f${channelKey}\x1f${tierKey}\x1f${attrsKey}\x1f${timeKey}`;
    if (cache.supplier.has(cacheKey)) {
      return cache.supplier.get(cacheKey) ?? null;
    }
  }
  const nativeCurrency = resolveNativeSupplierCurrency(
    input.plan,
    input.modelPublicId,
    input.operation,
    input.channelId,
  );
  try {
    const snapshot = resolvePricingSnapshot(input.plan, {
      side: "SUPPLIER",
      model: input.modelPublicId,
      operation: input.operation,
      currency: nativeCurrency,
      rated_at: input.ratedAtIso,
      ...(input.channelId ? { channel_id: input.channelId } : {}),
      ...(input.serviceTier ? { service_tier: input.serviceTier } : {}),
      ...(input.attrs ? { attrs: input.attrs } : {}),
    });
    const compiled = compileSnapshot(snapshot);
    if (cacheKey !== null) putBounded(cache.supplier, cacheKey, compiled);
    return compiled;
  } catch (error) {
    if (error instanceof DomainError && error.code === "tariff_unavailable") {
      if (cacheKey !== null) putBounded(cache.supplier, cacheKey, null);
      return null;
    }
    throw error;
  }
}

function normalizeUsageForSnapshot(compiled: CompiledSnapshot, usage: Usage): Usage {
  const { hasSplitCacheWrites, hasAggregateCacheWrite, hasReasoningRate } =
    getSnapshotUsageFlags(compiled);

  let normalized = usage;
  if (
    hasSplitCacheWrites &&
    !hasAggregateCacheWrite &&
    normalized.cache_write_tokens !== undefined &&
    normalized.cache_write_5m_tokens === undefined &&
    normalized.cache_write_1h_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      cache_write_5m_tokens: normalized.cache_write_tokens,
      cache_write_1h_tokens: "0",
    };
  } else if (
    !hasSplitCacheWrites &&
    hasAggregateCacheWrite &&
    normalized.cache_write_tokens === undefined &&
    (normalized.cache_write_5m_tokens !== undefined ||
      normalized.cache_write_1h_tokens !== undefined)
  ) {
    const total =
      BigInt(normalized.cache_write_5m_tokens ?? "0") +
      BigInt(normalized.cache_write_1h_tokens ?? "0");
    normalized = {
      ...normalized,
      cache_write_tokens: total.toString(),
    };
  }
  if (
    hasReasoningRate &&
    normalized.output_tokens !== undefined &&
    normalized.reasoning_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      reasoning_tokens: "0",
    };
  }
  return normalized;
}

export function evaluateSnapshotCost(
  compiled: CompiledSnapshot,
  usage: Usage,
  inputCharacters?: string,
): CostBreakdown {
  const normalized = normalizeUsageForSnapshot(compiled, usage);
  return evaluateCompiledSnapshotInternal(compiled, normalized, {
    inputCharacters,
    collectBreakdown: false,
    requireRatedDimensions: false,
  });
}

export function evaluateSnapshotAtoms(
  compiled: CompiledSnapshot,
  usage: Usage,
  inputCharacters?: string,
): bigint {
  const fast = tryEvaluateFastLinearAtoms(compiled, usage);
  if (fast !== null) return fast;
  return evaluateSnapshotCost(compiled, usage, inputCharacters).total_atoms;
}

function applyCostMultiplierBps(atoms: bigint, costMultiplierBps: number): bigint {
  if (atoms <= 0n || costMultiplierBps === 10_000) return atoms;
  if (costMultiplierBps <= 0) return 0n;
  return (atoms * BigInt(costMultiplierBps) + 9_999n) / 10_000n;
}

export function evaluateSupplierCost(input: {
  readonly plan: CompiledRatingPlan;
  readonly supplierSnapshot: CompiledSnapshot;
  readonly usage: Usage;
  readonly costMultiplierBps: number;
  readonly ratedAtMs: number;
  readonly currencyDecimals?: CurrencyDecimalsMap | undefined;
  readonly inputCharacters?: string | undefined;
}): SupplierCostEvaluation {
  const rawAtoms = evaluateSnapshotAtoms(
    input.supplierSnapshot,
    input.usage,
    input.inputCharacters,
  );
  const supplierCostAtoms = applyCostMultiplierBps(rawAtoms, input.costMultiplierBps);
  const supplierCurrency = input.supplierSnapshot.snapshot.currency;
  if (supplierCurrency === "USD") {
    return {
      supplierCurrency,
      supplierCostAtoms,
      supplierCostUsdAtoms: supplierCostAtoms,
    };
  }
  const fx = findActiveFx(input.plan, supplierCurrency, "USD", input.ratedAtMs);
  if (!fx) {
    return {
      supplierCurrency,
      supplierCostAtoms,
      supplierCostUsdAtoms: 0n,
    };
  }
  const supplierCostUsdAtoms = convertAtomsWithFx({
    atoms: supplierCostAtoms,
    rateNumerator: fx.rate.numerator,
    rateDenominator: fx.rate.denominator,
    baseDecimals: resolveCurrencyDecimals(supplierCurrency, input.currencyDecimals),
    quoteDecimals: resolveCurrencyDecimals("USD", input.currencyDecimals),
    rounding: "ceil",
  });
  return {
    supplierCurrency,
    supplierCostAtoms,
    supplierCostUsdAtoms,
  };
}

export function quoteReservationAtoms(
  compiled: CompiledSnapshot,
  measurement: SnapshotReservationMeasurement,
  outputBound: number,
): bigint {
  const fast = tryQuoteFastLinearReservationAtoms(compiled, measurement, outputBound);
  if (fast !== null) return fast;
  const normalizedOutputBound = outputBound <= 0 ? "zero" : outputBound;
  const quote = quoteCompiledSnapshotReservation(compiled, measurement, normalizedOutputBound);
  return BigInt(quote.amount_atoms);
}

export function quoteMaxReservationAtoms(
  snapshots: readonly CompiledSnapshot[],
  measurement: SnapshotReservationMeasurement,
  outputBound: number,
): bigint {
  let maxAtoms = 0n;
  for (const snapshot of snapshots) {
    const cost = quoteReservationAtoms(snapshot, measurement, outputBound);
    if (cost > maxAtoms) maxAtoms = cost;
  }
  return maxAtoms;
}

export function clampOutputForSnapshots(input: {
  readonly snapshots: readonly CompiledSnapshot[];
  readonly measurement: SnapshotReservationMeasurement;
  readonly requestedOutputBound: number;
  readonly availableBudgetAtoms: bigint;
  readonly minClampedOutputTokens: number;
  readonly requiredOutputTokens?: number | undefined;
}): BudgetClampDecision {
  const quoteCost = (bound: number) =>
    quoteMaxReservationAtoms(input.snapshots, input.measurement, bound);
  const fullCost = quoteCost(input.requestedOutputBound);
  if (fullCost <= input.availableBudgetAtoms) {
    return {
      clamped: false,
      affordable: true,
      outputBound: input.requestedOutputBound,
      maxEstAtoms: fullCost,
    };
  }
  if (input.availableBudgetAtoms <= 0n || input.requestedOutputBound <= 0) {
    return {
      clamped: false,
      affordable: false,
      outputBound: input.requestedOutputBound,
      maxEstAtoms: fullCost,
    };
  }
  const clamper = createOutputBudgetClamper({
    requestedOutputBound: input.requestedOutputBound,
    minClampedOutputTokens: input.minClampedOutputTokens,
    requiredOutputTokens: input.requiredOutputTokens ?? 0,
    originalSupplierAtoms: fullCost,
    quoteForBound: (bound) => {
      const atoms = quoteCost(bound).toString();
      return { customerAtoms: atoms, supplierAtoms: atoms };
    },
  });
  const result = clamper?.(input.availableBudgetAtoms);
  if (result?.clamped) {
    return {
      clamped: true,
      affordable: true,
      outputBound: result.output_bound,
      maxEstAtoms: BigInt(result.customer_atoms),
    };
  }
  return {
    clamped: false,
    affordable: false,
    outputBound: input.requestedOutputBound,
    maxEstAtoms: fullCost,
  };
}

export function rankRouteSupplierCostUsdAtoms(input: {
  readonly plan: CompiledRatingPlan;
  readonly modelPublicId: string;
  readonly operation: Operation;
  readonly channelId: string;
  readonly costMultiplierBps: number;
  readonly ratedAtMs: number;
  readonly currencyDecimals?: CurrencyDecimalsMap | undefined;
}): bigint | null {
  const cache = getPlanResolutionCache(input.plan);
  const timeKey = computeTimeCacheKey(cache, "", input.ratedAtMs);
  let cacheKey: string | null = null;
  if (timeKey !== null) {
    const chLower = cache.targetedChannelIds.size > 0 ? input.channelId.toLowerCase() : "";
    const channelKey = chLower && cache.targetedChannelIds.has(chLower) ? chLower : "";
    const decKey = cache.hasNonUsdSupplierCards
      ? serializeDecimalsCacheKey(input.currencyDecimals)
      : "";
    cacheKey = `${input.modelPublicId}\x1f${input.operation}\x1f${channelKey}\x1f${input.costMultiplierBps}\x1f${decKey}\x1f${timeKey}`;
    if (cache.routeRank.has(cacheKey)) {
      return cache.routeRank.get(cacheKey) ?? null;
    }
  }
  const supplierSnapshot = resolveSupplierPricingSnapshot({
    plan: input.plan,
    modelPublicId: input.modelPublicId,
    operation: input.operation,
    ratedAtIso: new Date(input.ratedAtMs).toISOString(),
    channelId: input.channelId,
  });
  if (!supplierSnapshot) {
    if (cacheKey !== null) putBounded(cache.routeRank, cacheKey, null);
    return null;
  }
  let sampleUsage: Usage = {};
  let sampleChars: string | undefined;
  if (supplierSnapshot.snapshot.basis === "REQUEST_COMPLETION") {
    sampleUsage = { requests: "1" };
  } else if (supplierSnapshot.snapshot.basis === "INPUT_CHARACTERS") {
    sampleUsage = { characters: "1000" };
    sampleChars = "1000";
  } else {
    const dims = supplierSnapshot.card.activeDimensions;
    const hasInput = dims.includes("input_tokens");
    const hasOutput = dims.includes("output_tokens");
    if (hasInput || hasOutput) {
      sampleUsage = {
        ...(hasInput ? { input_tokens: "1000" } : {}),
        ...(hasOutput ? { output_tokens: "1000" } : {}),
      };
    } else if (dims.includes("images")) {
      sampleUsage = { images: "1" };
    } else if (dims.includes("video_seconds")) {
      sampleUsage = { video_seconds: "1" };
    } else if (dims.includes("audio_seconds")) {
      sampleUsage = { audio_seconds: "1" };
    } else if (dims.length > 0) {
      sampleUsage = { [dims[0]!]: "1" };
    }
  }
  const evaluated = evaluateSupplierCost({
    plan: input.plan,
    supplierSnapshot,
    usage: sampleUsage,
    costMultiplierBps: input.costMultiplierBps,
    ratedAtMs: input.ratedAtMs,
    currencyDecimals: input.currencyDecimals,
    inputCharacters: sampleChars,
  });
  if (cacheKey !== null) putBounded(cache.routeRank, cacheKey, evaluated.supplierCostUsdAtoms);
  return evaluated.supplierCostUsdAtoms;
}

export function buildPricingSnapshotSummary(
  customerSnapshot: CompiledSnapshot | null,
  supplierSnapshot: CompiledSnapshot | null,
  breakdown: CostBreakdown | null,
): PricingSnapshotSummary | null {
  if (!customerSnapshot && !supplierSnapshot) return null;
  const summary: PricingSnapshotSummary = {};
  if (customerSnapshot) {
    summary.rc = customerSnapshot.snapshot.rate_card_id;
    if (customerSnapshot.snapshot.applied_modifiers.length > 0) {
      summary.mods = customerSnapshot.snapshot.applied_modifiers.map((mod) => mod.id);
    }
    if (customerSnapshot.snapshot.fx_version_id) {
      summary.fx = customerSnapshot.snapshot.fx_version_id;
    }
  }
  if (supplierSnapshot) {
    summary.sc = supplierSnapshot.snapshot.rate_card_id;
  }
  if (breakdown && breakdown.matched_cliff_tier_index !== null) {
    summary.tier = breakdown.matched_cliff_tier_index;
  }
  return summary;
}

export function formatFxNumericSnapshot(fxRate: Rational | null): string | null {
  if (!fxRate) return null;
  const num = BigInt(fxRate.numerator);
  const den = BigInt(fxRate.denominator);
  if (den <= 0n || num < 0n) return null;
  const scaled = (num * 1_000_000n + den / 2n) / den;
  const intPart = scaled / 1_000_000n;
  if (intPart >= 10n ** 14n) return null;
  const fracRaw = (scaled % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fracRaw.length > 0 ? `${intPart.toString()}.${fracRaw}` : intPart.toString();
}

export type PublicPricingSummary = {
  readonly currency: SettlementCurrency;
  readonly prompt: string | null;
  readonly completion: string | null;
  readonly cached_input: string | null;
  readonly cache_write: string | null;
  readonly request: string | null;
  readonly image: string | null;
  readonly active_modifier_count: number;
};

function formatAtomRationalToUnitDecimal(rate: ExactRational, decimals: number): string {
  if (rate.numerator === 0n) return "0";
  const precision = Math.max(decimals + 6, 15);
  const scaleOut = 10n ** BigInt(precision);
  const currencyScale = 10n ** BigInt(decimals);
  const scaled = (rate.numerator * scaleOut) / (rate.denominator * currencyScale);
  const intPart = scaled / scaleOut;
  const frac = (scaled % scaleOut).toString().padStart(precision, "0").replace(/0+$/, "");
  return frac.length > 0 ? `${intPart.toString()}.${frac}` : intPart.toString();
}

export function buildPublicPricingSummary(input: {
  readonly plan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly modelPublicId: string;
  readonly operations: readonly Operation[];
  readonly currency: SettlementCurrency;
  readonly ratedAtIso: string;
  readonly organizationId: string;
  readonly customerGroupId?: string | null | undefined;
  readonly channelId?: string | undefined;
}): PublicPricingSummary | null {
  const probeOps: Operation[] =
    input.operations.length > 0
      ? [...input.operations]
      : ["chat", "responses", "messages", "images", "videos", "speech", "embeddings"];
  let compiled: CompiledSnapshot | null = null;
  for (const op of probeOps) {
    compiled = resolveCustomerPricingSnapshot({
      plan: input.plan,
      modelPublicId: input.modelPublicId,
      operation: op,
      currency: input.currency,
      ratedAtIso: input.ratedAtIso,
      organizationId: input.organizationId,
      customerGroupId: input.customerGroupId,
      channelId: input.channelId,
    });
    if (compiled) break;
  }
  if (!compiled) return null;
  const decimals = resolveCurrencyDecimals(compiled.snapshot.currency, input.currencyDecimals);
  const ratesSource = compiled.card.cliff?.tiers[0]?.rates ?? compiled.card.rates;
  const formatDim = (dim: Dimension): string | null => {
    const raw = ratesSource[dim] ?? compiled.card.rates[dim];
    if (!raw) return null;
    const eff = multiplyRational(raw, compiled.combinedMultiplier);
    return formatAtomRationalToUnitDecimal(eff, decimals);
  };
  return {
    currency: compiled.snapshot.currency,
    prompt: formatDim("input_tokens"),
    completion: formatDim("output_tokens"),
    cached_input: formatDim("cached_input_tokens"),
    cache_write: formatDim("cache_write_tokens") ?? formatDim("cache_write_5m_tokens"),
    request: formatDim("requests"),
    image: formatDim("images"),
    active_modifier_count: compiled.snapshot.applied_modifiers.length,
  };
}
