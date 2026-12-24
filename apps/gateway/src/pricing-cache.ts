import type { AttrValue, Dimension, Usage } from "@gateway/ai/values";
import {
  multiplyRational,
  type CompiledRatingPlan,
  type CompiledSnapshot,
  type CurrencyDecimalsMap,
  type RateCard,
  type SnapshotReservationMeasurement,
} from "@gateway/kernel";

const MAX_PLAN_CACHE_ENTRIES = 4096;

export type PlanResolutionCache = {
  readonly targetedOrgIds: Set<string>;
  readonly targetedGroupIds: Set<string>;
  readonly targetedChannelIds: Set<string>;
  readonly targetedUpstreamAccountIds: Set<string>;
  readonly characterPricingModels: ReadonlySet<string>;
  readonly hasWildcardCharacterPricing: boolean;
  readonly hasExecutionModeModifiers: boolean;
  readonly hasServiceTierModifiers: boolean;
  readonly hasRegionModifiers: boolean;
  readonly hasAttrsOrMatrix: boolean;
  readonly hasNonUsdSupplierCards: boolean;
  readonly hasTimeWindows: boolean;
  readonly exactTransitionsMs: readonly number[];
  readonly customer: Map<string, CompiledSnapshot | null>;
  readonly supplier: Map<string, CompiledSnapshot | null>;
  readonly routeRank: Map<string, bigint | null>;
};

export type SnapshotUsageFlags = {
  readonly hasSplitCacheWrites: boolean;
  readonly hasAggregateCacheWrite: boolean;
  readonly hasReasoningRate: boolean;
};

const planResolutionCaches = new WeakMap<CompiledRatingPlan, PlanResolutionCache>();
const snapshotUsageFlagsCache = new WeakMap<CompiledSnapshot, SnapshotUsageFlags>();

function cardUsesCharacters(card: RateCard): boolean {
  if (card.basis === "INPUT_CHARACTERS" || card.formula !== undefined) return true;
  if (card.rates.characters !== undefined) return true;
  if (card.progressive?.characters !== undefined) return true;
  if (card.cliff?.tiers.some((tier) => tier.rates.characters !== undefined)) return true;
  if (card.matrix?.some((entry) => entry.rates.characters !== undefined)) return true;
  return false;
}

export function planUsesCharacterPricing(plan: CompiledRatingPlan, modelPublicId: string): boolean {
  const cache = getPlanResolutionCache(plan);
  return cache.hasWildcardCharacterPricing || cache.characterPricingModels.has(modelPublicId);
}

export function getPlanResolutionCache(plan: CompiledRatingPlan): PlanResolutionCache {
  let cached = planResolutionCaches.get(plan);
  if (cached) return cached;
  const targetedOrgIds = new Set<string>();
  const targetedGroupIds = new Set<string>();
  const targetedChannelIds = new Set<string>();
  const targetedUpstreamAccountIds = new Set<string>();
  const characterPricingModels = new Set<string>();
  const transitionSet = new Set<number>();
  let hasWildcardCharacterPricing = false;
  let hasExecutionModeModifiers = false;
  let hasServiceTierModifiers = false;
  let hasRegionModifiers = false;
  let hasAttrsOrMatrix = false;
  let hasNonUsdSupplierCards = false;
  let hasTimeWindows = false;

  const markCharacterCard = (card: RateCard, fallbackModel?: string) => {
    if (!cardUsesCharacters(card)) return;
    const targetModel = fallbackModel ?? card.model;
    if (!targetModel || targetModel === "*") {
      hasWildcardCharacterPricing = true;
    } else {
      characterPricingModels.add(targetModel);
    }
  };

  const inspectCards = (cards: readonly RateCard[]) => {
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i]!;
      if (card.matrix && card.matrix.length > 0) hasAttrsOrMatrix = true;
      if (card.formula !== undefined) {
        hasExecutionModeModifiers = true;
        hasServiceTierModifiers = true;
        hasRegionModifiers = true;
        hasAttrsOrMatrix = true;
      }
      if (card.side === "SUPPLIER" && card.currency !== "USD") hasNonUsdSupplierCards = true;
      markCharacterCard(card);
    }
  };
  for (const list of plan.cardsBySideModel.CUSTOMER.values()) inspectCards(list);
  inspectCards(plan.wildcardCardsBySide.CUSTOMER);
  for (const list of plan.cardsBySideModel.SUPPLIER.values()) inspectCards(list);
  inspectCards(plan.wildcardCardsBySide.SUPPLIER);

  const inspectMods = (mods: readonly (typeof plan.wildcardModifiersBySide.CUSTOMER)[number][]) => {
    for (let i = 0; i < mods.length; i++) {
      const mod = mods[i]!;
      const m = mod.raw.match;
      if (m.billing_account_id) targetedOrgIds.add(m.billing_account_id.toLowerCase());
      if (m.customer_group_id) targetedGroupIds.add(m.customer_group_id);
      if (m.channel_id) targetedChannelIds.add(m.channel_id.toLowerCase());
      if (m.upstream_account_id) {
        targetedUpstreamAccountIds.add(m.upstream_account_id.toLowerCase());
      }
      if (m.execution_mode !== undefined) hasExecutionModeModifiers = true;
      if (m.service_tier !== undefined) hasServiceTierModifiers = true;
      if (m.region !== undefined) hasRegionModifiers = true;
      if (mod.attrEntries.length > 0) hasAttrsOrMatrix = true;
      if (mod.raw.rate_card?.matrix && mod.raw.rate_card.matrix.length > 0) hasAttrsOrMatrix = true;
      if (mod.raw.rate_card?.formula !== undefined) {
        hasExecutionModeModifiers = true;
        hasServiceTierModifiers = true;
        hasRegionModifiers = true;
        hasAttrsOrMatrix = true;
      }
      if (mod.raw.rate_card) {
        markCharacterCard(mod.raw.rate_card, m.model);
      }
      if (
        mod.raw.rate_card &&
        mod.raw.rate_card.side === "SUPPLIER" &&
        mod.raw.rate_card.currency !== "USD"
      ) {
        hasNonUsdSupplierCards = true;
      }
      if (mod.timeWindows.length > 0) hasTimeWindows = true;
      if (mod.fromMs !== null) transitionSet.add(mod.fromMs);
      if (mod.toMs !== null) transitionSet.add(mod.toMs);
    }
  };
  for (const list of plan.modifiersBySideModel.CUSTOMER.values()) inspectMods(list);
  inspectMods(plan.wildcardModifiersBySide.CUSTOMER);
  for (const list of plan.modifiersBySideModel.SUPPLIER.values()) inspectMods(list);
  inspectMods(plan.wildcardModifiersBySide.SUPPLIER);

  for (const fxList of plan.fxByQuote.values()) {
    for (let i = 0; i < fxList.length; i++) {
      const fx = fxList[i]!;
      if (fx.fromMs !== null) transitionSet.add(fx.fromMs);
      if (fx.toMs !== null) transitionSet.add(fx.toMs);
    }
  }

  cached = {
    targetedOrgIds,
    targetedGroupIds,
    targetedChannelIds,
    targetedUpstreamAccountIds,
    characterPricingModels,
    hasWildcardCharacterPricing,
    hasExecutionModeModifiers,
    hasServiceTierModifiers,
    hasRegionModifiers,
    hasAttrsOrMatrix,
    hasNonUsdSupplierCards,
    hasTimeWindows,
    exactTransitionsMs: [...transitionSet].sort((a, b) => a - b),
    customer: new Map(),
    supplier: new Map(),
    routeRank: new Map(),
  };
  planResolutionCaches.set(plan, cached);
  return cached;
}

export function computeTimeCacheKey(
  cache: PlanResolutionCache,
  ratedAtIso: string,
  ratedAtMsOverride?: number,
): string | null {
  if (!cache.hasTimeWindows && cache.exactTransitionsMs.length === 0) return "";
  const ms = ratedAtMsOverride ?? Date.parse(ratedAtIso);
  if (!Number.isFinite(ms)) return null;
  let epoch = 0;
  const transitions = cache.exactTransitionsMs;
  while (epoch < transitions.length && transitions[epoch]! <= ms) epoch++;
  const minuteBucket = cache.hasTimeWindows ? Math.floor(ms / 60_000) : 0;
  return `${epoch}:${minuteBucket}`;
}

export function serializeAttrsCacheKey(attrs: Record<string, AttrValue> | undefined): string {
  if (!attrs) return "";
  const keys = Object.keys(attrs);
  if (keys.length === 0) return "";
  if (keys.length === 1) {
    const k = keys[0]!;
    const v = attrs[k];
    return `${k}=${typeof v}:${String(v)}`;
  }
  keys.sort();
  let out = "";
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const v = attrs[k];
    if (i > 0) out += "\x1f";
    out += `${k}=${typeof v}:${String(v)}`;
  }
  return out;
}

export function serializeDecimalsCacheKey(decimals: CurrencyDecimalsMap | undefined): string {
  if (!decimals) return "";
  const keys = Object.keys(decimals);
  if (keys.length === 0) return "";
  keys.sort();
  let out = "";
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (i > 0) out += ",";
    out += `${k}:${decimals[k]}`;
  }
  return out;
}

export function putBounded<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= MAX_PLAN_CACHE_ENTRIES) map.clear();
  map.set(key, value);
}

export function getSnapshotUsageFlags(compiled: CompiledSnapshot): SnapshotUsageFlags {
  let flags = snapshotUsageFlagsCache.get(compiled);
  if (flags) return flags;
  const { card } = compiled;
  flags = {
    hasSplitCacheWrites:
      card.activeDimensions.includes("cache_write_5m_tokens") ||
      card.activeDimensions.includes("cache_write_1h_tokens"),
    hasAggregateCacheWrite: card.activeDimensions.includes("cache_write_tokens"),
    hasReasoningRate:
      card.reasoningRate !== null ||
      (card.cliff?.tiers.some((tier) => tier.reasoningRate !== null) ?? false),
  };
  snapshotUsageFlagsCache.set(compiled, flags);
  return flags;
}

type FastLinearPlan = {
  readonly commonDen: bigint;
  readonly inRate: bigint;
  readonly outRate: bigint;
  readonly cacheReadRate: bigint;
  readonly cacheWriteRate: bigint;
  readonly cacheWrite5mRate: bigint;
  readonly cacheWrite1hRate: bigint;
  readonly hasInput: boolean;
  readonly hasOutput: boolean;
  readonly requiresInput: boolean;
  readonly requiresOutput: boolean;
  readonly hasSplitCacheWrites: boolean;
  readonly hasAggregateCacheWrite: boolean;
  readonly hasAnyTextInput: boolean;
  readonly maxTextInputRate: bigint;
  readonly minTextInputCeiling: bigint;
  readonly inputCeiling: bigint | null;
  readonly outputCeiling: bigint | null;
  readonly minChargeAtoms: bigint | null;
  readonly maxChargeAtoms: bigint | null;
};

const FAST_LINEAR_DIMS = new Set<Dimension>([
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
]);

const FAST_TEXT_INPUT_DIMS: readonly Dimension[] = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
];

const fastLinearPlanCache = new WeakMap<CompiledSnapshot, FastLinearPlan | null>();

function bigintGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function bigintLcm(a: bigint, b: bigint): bigint {
  return (a / bigintGcd(a, b)) * b;
}

function parseNonNegIntFast(raw: string): bigint | null {
  const len = raw.length;
  if (len === 0 || len > 38) return null;
  const c0 = raw.charCodeAt(0);
  if (c0 === 48) return len === 1 ? 0n : null;
  if (c0 < 49 || c0 > 57) return null;
  for (let i = 1; i < len; i++) {
    const c = raw.charCodeAt(i);
    if (c < 48 || c > 57) return null;
  }
  return BigInt(raw);
}

function getFastLinearPlan(compiled: CompiledSnapshot): FastLinearPlan | null {
  const cached = fastLinearPlanCache.get(compiled);
  if (cached !== undefined) return cached;
  const { snapshot, card } = compiled;
  if (
    snapshot.basis !== "PROVIDER_USAGE" ||
    card.formula !== null ||
    card.cliff !== null ||
    card.reasoningRate !== null ||
    card.raw.media_pricing === "partitioned" ||
    Object.keys(card.progressive).length > 0 ||
    Object.keys(card.quantizers).length > 0 ||
    card.activeDimensions.length === 0
  ) {
    fastLinearPlanCache.set(compiled, null);
    return null;
  }

  let commonDen = 1n;
  const effByDim = new Map<Dimension, { numerator: bigint; denominator: bigint }>();
  for (let i = 0; i < card.activeDimensions.length; i++) {
    const dim = card.activeDimensions[i]!;
    if (!FAST_LINEAR_DIMS.has(dim)) {
      fastLinearPlanCache.set(compiled, null);
      return null;
    }
    const rate = card.rates[dim];
    const ceilRaw = card.raw.ceilings[dim];
    if (!rate || ceilRaw === undefined || parseNonNegIntFast(ceilRaw) === null) {
      fastLinearPlanCache.set(compiled, null);
      return null;
    }
    const eff = multiplyRational(rate, compiled.combinedMultiplier);
    if (eff.numerator < 0n || eff.denominator <= 0n) {
      fastLinearPlanCache.set(compiled, null);
      return null;
    }
    effByDim.set(dim, eff);
    commonDen = bigintLcm(commonDen, eff.denominator);
  }

  const scaled = (dim: Dimension): bigint => {
    const eff = effByDim.get(dim);
    return eff ? eff.numerator * (commonDen / eff.denominator) : 0n;
  };

  const inRate = scaled("input_tokens");
  const outRate = scaled("output_tokens");
  const cacheReadRate = scaled("cached_input_tokens");
  const cacheWriteRate = scaled("cache_write_tokens");
  const cacheWrite5mRate = scaled("cache_write_5m_tokens");
  const cacheWrite1hRate = scaled("cache_write_1h_tokens");

  let hasAnyTextInput = false;
  let maxTextInputRate = 0n;
  let minTextInputCeiling = -1n;
  for (let i = 0; i < FAST_TEXT_INPUT_DIMS.length; i++) {
    const dim = FAST_TEXT_INPUT_DIMS[i]!;
    if (!effByDim.has(dim)) continue;
    hasAnyTextInput = true;
    const r = scaled(dim);
    if (r > maxTextInputRate) maxTextInputRate = r;
    const c = BigInt(card.raw.ceilings[dim]!);
    if (minTextInputCeiling < 0n || c < minTextInputCeiling) minTextInputCeiling = c;
  }

  const plan: FastLinearPlan = {
    commonDen,
    inRate,
    outRate,
    cacheReadRate,
    cacheWriteRate,
    cacheWrite5mRate,
    cacheWrite1hRate,
    hasInput: effByDim.has("input_tokens"),
    hasOutput: effByDim.has("output_tokens"),
    requiresInput: inRate > 0n,
    requiresOutput: outRate > 0n,
    hasSplitCacheWrites:
      effByDim.has("cache_write_5m_tokens") || effByDim.has("cache_write_1h_tokens"),
    hasAggregateCacheWrite: effByDim.has("cache_write_tokens"),
    hasAnyTextInput,
    maxTextInputRate,
    minTextInputCeiling: minTextInputCeiling < 0n ? 0n : minTextInputCeiling,
    inputCeiling:
      card.raw.ceilings.input_tokens !== undefined ? BigInt(card.raw.ceilings.input_tokens) : null,
    outputCeiling:
      card.raw.ceilings.output_tokens !== undefined
        ? BigInt(card.raw.ceilings.output_tokens)
        : null,
    minChargeAtoms: compiled.effectiveMinChargeAtoms,
    maxChargeAtoms: compiled.effectiveMaxChargeAtoms,
  };
  fastLinearPlanCache.set(compiled, plan);
  return plan;
}

function clampLinearAtoms(num: bigint, plan: FastLinearPlan): bigint {
  let atoms = num === 0n ? 0n : (num + plan.commonDen - 1n) / plan.commonDen;
  if (plan.minChargeAtoms !== null && atoms < plan.minChargeAtoms) atoms = plan.minChargeAtoms;
  if (plan.maxChargeAtoms !== null && atoms > plan.maxChargeAtoms) atoms = plan.maxChargeAtoms;
  return atoms;
}

export function tryEvaluateFastLinearAtoms(
  compiled: CompiledSnapshot,
  usage: Usage,
): bigint | null {
  const plan = getFastLinearPlan(compiled);
  if (!plan) return null;
  if (plan.requiresInput && usage.input_tokens === undefined) return null;
  if (plan.requiresOutput && usage.output_tokens === undefined) return null;
  if (plan.hasSplitCacheWrites && plan.hasAggregateCacheWrite) return null;

  let num = 0n;
  let outputQty: bigint | null = null;
  let reasoningQty: bigint | null = null;
  let cwAggQty: bigint | null = null;
  let cw5mQty: bigint | null = null;
  let cw1hQty: bigint | null = null;

  for (const key in usage) {
    if (!Object.hasOwn(usage, key)) continue;
    const raw = usage[key as keyof Usage];
    if (typeof raw !== "string") return null;
    const qty = parseNonNegIntFast(raw);
    if (qty === null) return null;
    if (key === "input_tokens") {
      if (qty > 0n && plan.inRate > 0n) num += qty * plan.inRate;
    } else if (key === "output_tokens") {
      outputQty = qty;
      if (qty > 0n && plan.outRate > 0n) num += qty * plan.outRate;
    } else if (key === "reasoning_tokens") {
      reasoningQty = qty;
    } else if (key === "cached_input_tokens") {
      if (qty > 0n && plan.cacheReadRate > 0n) num += qty * plan.cacheReadRate;
    } else if (key === "cache_write_tokens") {
      cwAggQty = qty;
    } else if (key === "cache_write_5m_tokens") {
      cw5mQty = qty;
    } else if (key === "cache_write_1h_tokens") {
      cw1hQty = qty;
    } else {
      return null;
    }
  }

  if (reasoningQty !== null && outputQty !== null && reasoningQty > outputQty) {
    return null;
  }

  if (cwAggQty !== null) {
    if (cw5mQty !== null && cw1hQty !== null) {
      if (cw5mQty + cw1hQty !== cwAggQty) return null;
    } else if (cw5mQty !== null) {
      if (cw5mQty > cwAggQty) return null;
    } else if (cw1hQty !== null) {
      if (cw1hQty > cwAggQty) return null;
    }
  }

  if (plan.hasSplitCacheWrites) {
    if (cwAggQty !== null && cw5mQty === null && cw1hQty === null) {
      if (cwAggQty > 0n && plan.cacheWrite5mRate > 0n) num += cwAggQty * plan.cacheWrite5mRate;
    } else if (cw5mQty !== null || cw1hQty !== null) {
      if (cwAggQty !== 0n) {
        if (plan.cacheWrite5mRate > 0n && cw5mQty === null) return null;
        if (plan.cacheWrite1hRate > 0n && cw1hQty === null) return null;
      }
      if (cw5mQty !== null && cw5mQty > 0n && plan.cacheWrite5mRate > 0n) {
        num += cw5mQty * plan.cacheWrite5mRate;
      }
      if (cw1hQty !== null && cw1hQty > 0n && plan.cacheWrite1hRate > 0n) {
        num += cw1hQty * plan.cacheWrite1hRate;
      }
    }
  } else if (plan.hasAggregateCacheWrite) {
    const effAgg =
      cwAggQty !== null
        ? cwAggQty
        : cw5mQty !== null || cw1hQty !== null
          ? (cw5mQty ?? 0n) + (cw1hQty ?? 0n)
          : 0n;
    if (effAgg > 0n && plan.cacheWriteRate > 0n) num += effAgg * plan.cacheWriteRate;
  }

  return clampLinearAtoms(num, plan);
}

export function tryQuoteFastLinearReservationAtoms(
  compiled: CompiledSnapshot,
  measurement: SnapshotReservationMeasurement,
  outputBound: number,
): bigint | null {
  const plan = getFastLinearPlan(compiled);
  if (!plan || !plan.hasAnyTextInput) return null;
  if (
    measurement.images !== undefined ||
    measurement.pages !== undefined ||
    measurement.searchUnits !== undefined ||
    measurement.maxToolCalls !== undefined ||
    measurement.maxTotalToolCalls !== undefined ||
    measurement.durationMs !== undefined ||
    measurement.durationSeconds !== undefined
  ) {
    return null;
  }
  const estInRaw = measurement.estimatedInputTokens;
  if (estInRaw === undefined || !Number.isSafeInteger(estInRaw) || estInRaw <= 0) return null;
  if (!Number.isSafeInteger(outputBound) || outputBound < 0) return null;
  if (
    measurement.visibleInputTokens !== undefined &&
    plan.hasInput &&
    plan.inputCeiling !== null &&
    (!Number.isSafeInteger(measurement.visibleInputTokens) ||
      measurement.visibleInputTokens < 0 ||
      BigInt(measurement.visibleInputTokens) > plan.inputCeiling)
  ) {
    return null;
  }
  const estIn = BigInt(estInRaw);
  if (estIn > plan.minTextInputCeiling) return null;
  const out = plan.hasOutput && outputBound > 0 ? BigInt(outputBound) : 0n;
  if (
    plan.hasOutput &&
    outputBound > 0 &&
    plan.outputCeiling !== null &&
    out > plan.outputCeiling
  ) {
    return null;
  }
  const num = estIn * plan.maxTextInputRate + out * plan.outRate;
  return clampLinearAtoms(num, plan);
}
