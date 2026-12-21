import {
  compileRatingPlan,
  DomainError,
  formatRational,
  matchesPricingRouteScope,
  multiplyRational,
  parseDerivedPositiveRational,
  parseRational,
  resolveAccountPricingOverride,
  resolvePricingSnapshotForCard,
  type CompiledRatingPlan,
  type FxRateVersion,
  type PriceModifier,
  type PricingContext,
  type PricingResolutionOptions,
  type PricingSnapshot,
  type RateCard,
} from "@gateway/kernel";
import type { Dimension, HostedToolDimension, Operation } from "@gateway/ai/values";
import {
  hasPricingSpec,
  rateCardFromPriceVersion,
  type BillingAccountRecord,
  type ChannelRecord,
  type ConfigSnapshot,
  type PriceVersionRecord,
  type PricingModifierRecord,
  type RouteRecord,
} from "@gateway/ledger";
import {
  bindingExtractsHostedTool,
  MeteredRequestError,
  type HostedToolLimits,
  type MeteredRequestSignals,
  type MeteredValidationOptions,
} from "@gateway/ai";
import { tryRouteBinding } from "./inference/provider-binding.ts";
import { LruMap, type HydratedCandidate } from "./proxy-state.ts";

export type EffectiveCustomerPrice = {
  price: PriceVersionRecord;
  overrideId: string | null;
  discountNumerator: string | null;
  discountDenominator: string | null;
  cacheKey: string;
  customerSnapshot?: PricingSnapshot;
  supplierSnapshot?: PricingSnapshot;
  supplierTierSnapshots?: ReadonlyMap<string | undefined, PricingSnapshot>;
  meteredAllowedServiceTier?: string;
  meteredAllowedAttributes?: Record<string, string>;
  meteredAllowedHostedTools?: ReadonlySet<HostedToolDimension>;
  hostedToolLimits?: HostedToolLimits;
};

export function meteredValidationForPrice(
  price: EffectiveCustomerPrice,
): MeteredValidationOptions | undefined {
  const {
    meteredAllowedServiceTier,
    meteredAllowedHostedTools,
    hostedToolLimits,
    meteredAllowedAttributes,
  } = price;
  if (!meteredAllowedServiceTier && !meteredAllowedHostedTools && !meteredAllowedAttributes)
    return undefined;
  return {
    ...(meteredAllowedServiceTier ? { requiredServiceTier: meteredAllowedServiceTier } : {}),
    ...(meteredAllowedHostedTools ? { allowedHostedTools: meteredAllowedHostedTools } : {}),
    ...(hostedToolLimits ? { hostedToolLimits } : {}),
    ...(meteredAllowedAttributes && { requiredPricingAttributes: meteredAllowedAttributes }),
  };
}

const resolvedCacheBySnapshot = new WeakMap<
  ConfigSnapshot,
  LruMap<string, EffectiveCustomerPrice>
>();
const compiledPlanBySnapshot = new WeakMap<ConfigSnapshot, CompiledRatingPlan>();
const frozenRates = new WeakSet<object>();

function freezeRates(rates: PriceVersionRecord["rates"]): PriceVersionRecord["rates"] {
  if (frozenRates.has(rates)) return rates;
  for (const rate of Object.values(rates)) {
    if (rate && typeof rate === "object" && !Object.isFrozen(rate)) Object.freeze(rate);
  }
  frozenRates.add(Object.isFrozen(rates) ? rates : Object.freeze(rates));
  return rates;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return Object.freeze(value);
}

export function resolveEffectiveCustomerPrice(
  snap: ConfigSnapshot,
  billingAccountId: string,
  modelName: string,
  operation: Operation,
  basePrice: PriceVersionRecord,
  targetCurrency?: string,
): EffectiveCustomerPrice {
  freezeRates(basePrice.rates);
  const baseResolved: EffectiveCustomerPrice = {
    price: basePrice,
    overrideId: null,
    discountNumerator: null,
    discountDenominator: null,
    cacheKey: basePrice.id,
  };
  const overrides = snap.pricingOverridesByBillingAccount.get(billingAccountId);
  if (!overrides || overrides.length === 0) return baseResolved;

  let snapCache = resolvedCacheBySnapshot.get(snap);
  if (!snapCache) {
    snapCache = new LruMap<string, EffectiveCustomerPrice>(8192);
    resolvedCacheBySnapshot.set(snap, snapCache);
  }
  const currencyKey = targetCurrency ?? basePrice.currency;
  const lookupKey = `${billingAccountId}\0${basePrice.id}\0${modelName}\0${operation}\0${currencyKey}`;
  const cached = snapCache.get(lookupKey);
  if (cached) return cached;

  const matched = resolveAccountPricingOverride({
    modelName,
    operation,
    currency: currencyKey,
    listRates: basePrice.rates,
    overrides,
    exactPricesById: snap.prices,
    fallbackCurrency: basePrice.currency,
  });
  let resolved = baseResolved;

  if (matched.kind === "EXACT_PRICE") {
    const customPrice = snap.prices.get(matched.billing_price_id);
    if (customPrice) {
      freezeRates(customPrice.rates);
      resolved = {
        price: customPrice,
        overrideId: matched.override_id,
        discountNumerator: null,
        discountDenominator: null,
        cacheKey: customPrice.id,
      };
    }
  } else if (matched.kind === "MULTIPLIER") {
    resolved = {
      price: {
        ...basePrice,
        rates: freezeRates(matched.rates),
      },
      overrideId: matched.override_id,
      discountNumerator: matched.multiplier_numerator,
      discountDenominator: matched.multiplier_denominator,
      cacheKey: `${basePrice.id}:m:${matched.override_id}:${matched.multiplier_numerator}/${matched.multiplier_denominator}`,
    };
  }

  snapCache.set(lookupKey, resolved);
  return resolved;
}

function modifierBase<K extends PriceModifier["kind"]>(rec: PricingModifierRecord, kind: K) {
  return {
    id: rec.id,
    layer: rec.layer,
    kind,
    stacking: rec.stacking,
    priority: rec.priority,
    enabled: rec.enabled,
    ...(rec.effective_from !== null ? { effective_from: rec.effective_from } : {}),
    ...(rec.effective_to !== null ? { effective_to: rec.effective_to } : {}),
    ...(rec.time_windows !== null && rec.time_windows.length > 0
      ? { time_windows: rec.time_windows }
      : {}),
    match: rec.match,
  };
}

function toKernelModifier(
  rec: PricingModifierRecord,
  prices: ReadonlyMap<string, PriceVersionRecord>,
): PriceModifier | null {
  if (rec.kind === "EXACT_RATE_CARD") {
    if (!rec.rate_card_price_version_id) return null;
    const price = prices.get(rec.rate_card_price_version_id);
    if (!price) return null;
    return { ...modifierBase(rec, "EXACT_RATE_CARD"), rate_card: rateCardFromPriceVersion(price) };
  }
  if (!rec.multiplier_numerator || !rec.multiplier_denominator) return null;
  return {
    ...modifierBase(rec, "MULTIPLIER"),
    multiplier: {
      numerator: rec.multiplier_numerator,
      denominator: rec.multiplier_denominator,
    },
  };
}

export function getCompiledRatingPlan(snap: ConfigSnapshot): CompiledRatingPlan {
  const cached = compiledPlanBySnapshot.get(snap);
  if (cached) return cached;
  const cards: RateCard[] = [];
  for (const price of snap.prices.values()) {
    cards.push(rateCardFromPriceVersion(price));
  }
  const modifiers: PriceModifier[] = [];
  for (const rec of snap.pricingModifiers ?? []) {
    const mod = toKernelModifier(rec, snap.prices);
    if (mod) modifiers.push(mod);
  }
  const fxRates: FxRateVersion[] = (snap.fxRateVersions ?? []).map((fx) => ({
    id: fx.id,
    base_currency: fx.base_currency,
    quote_currency: fx.quote_currency,
    rate: { numerator: fx.rate_numerator, denominator: fx.rate_denominator },
    effective_from: fx.effective_from,
    ...(fx.effective_to !== null ? { effective_to: fx.effective_to } : {}),
  }));
  const plan = compileRatingPlan({ rateCards: cards, modifiers, fxRates });
  compiledPlanBySnapshot.set(snap, plan);
  return plan;
}

export function cardPricesDimension(card: RateCard, dim: Dimension): boolean {
  if (card.rates[dim] !== undefined) return true;
  if (dim === "output_tokens" && card.reasoning_rate !== undefined) return true;
  if (card.progressive?.[dim] !== undefined) return true;
  if (card.cliff) {
    for (const tier of card.cliff.tiers) {
      if (tier.rates[dim] !== undefined) return true;
      if (dim === "output_tokens" && tier.reasoning_rate !== undefined) return true;
    }
  }
  if (card.matrix) {
    for (const entry of card.matrix) {
      if (entry.rates[dim] !== undefined) return true;
      if (dim === "output_tokens" && entry.reasoning_rate !== undefined) return true;
    }
  }
  return false;
}

function cardPricesDimensionEveryTier(card: RateCard, dim: Dimension): boolean {
  const baseOrProg = card.rates[dim] !== undefined || card.progressive?.[dim] !== undefined;
  if (!card.cliff) return baseOrProg;
  if (baseOrProg) return true;
  return card.cliff.tiers.every((tier) => tier.rates[dim] !== undefined);
}

function hasPositiveCeiling(card: RateCard, dim: Dimension): boolean {
  const raw = card.ceilings[dim];
  if (raw === undefined) return false;
  try {
    return BigInt(raw) > 0n;
  } catch {
    return false;
  }
}

function routeExtractsHostedTool(
  snap: ConfigSnapshot,
  channel: ChannelRecord | undefined,
  route: RouteRecord,
  operation: Operation,
  toolDim: HostedToolDimension,
  isStream?: boolean,
): boolean {
  const binding = channel ? tryRouteBinding(snap, channel, route) : undefined;
  return binding !== undefined && bindingExtractsHostedTool(binding, operation, toolDim, isStream);
}

export function hasPricedDimensionInPriceVersion(
  price: PriceVersionRecord,
  dim: Dimension,
): boolean {
  return cardPricesDimension(rateCardFromPriceVersion(price), dim);
}

export function hasNonZeroCacheWriteInPriceVersion(price: PriceVersionRecord): boolean {
  const card = rateCardFromPriceVersion(price);
  const checkRates = (rates: RateCard["rates"]) =>
    (rates.cache_write_tokens !== undefined && rates.cache_write_tokens.numerator !== "0") ||
    (rates.cache_write_5m_tokens !== undefined && rates.cache_write_5m_tokens.numerator !== "0") ||
    (rates.cache_write_12h_tokens !== undefined &&
      rates.cache_write_12h_tokens.numerator !== "0") ||
    (rates.cache_write_1h_tokens !== undefined && rates.cache_write_1h_tokens.numerator !== "0");
  if (checkRates(card.rates)) return true;
  for (const dim of [
    "cache_write_tokens",
    "cache_write_5m_tokens",
    "cache_write_1h_tokens",
    "cache_write_12h_tokens",
  ] as const) {
    const bands = card.progressive?.[dim];
    if (bands?.some((b) => b.rate.numerator !== "0")) return true;
  }
  if (card.cliff?.tiers.some((t) => checkRates(t.rates))) return true;
  if (card.matrix?.some((m) => checkRates(m.rates))) return true;
  return false;
}

export function snapshotSupportsServiceTier(snap: ConfigSnapshot, serviceTier: string): boolean {
  const mods = snap.pricingModifiers;
  if (!mods || mods.length === 0) return false;
  return mods.some(
    (m) => m.enabled && m.match.side !== "SUPPLIER" && m.match.service_tier === serviceTier,
  );
}

export function snapshotSupportsHostedTools(
  snap: ConfigSnapshot,
  modelName: string,
  operation: Operation,
  tools: ReadonlySet<HostedToolDimension>,
  isStream?: boolean,
): boolean {
  if (tools.size === 0) return true;
  const routes = snap.routesByModel.get(modelName) ?? [];
  const toolList = [...tools];
  for (const r of routes) {
    if (!r.enabled || !r.operations.includes(operation)) continue;
    const channel = snap.channels.get(r.channel_id);
    if (
      toolList.every((dim) => routeExtractsHostedTool(snap, channel, r, operation, dim, isStream))
    ) {
      return true;
    }
  }
  return false;
}

function hasAnyFxPair(snap: ConfigSnapshot, baseCurrency: string, quoteCurrency: string): boolean {
  return (
    snap.fxRateVersions?.some(
      (fx) => fx.base_currency === baseCurrency && fx.quote_currency === quoteCurrency,
    ) ?? false
  );
}

export function convertAtomsBySnapshotFx(
  snap: ConfigSnapshot,
  atoms: bigint,
  fromCurrency: string,
  toCurrency: string,
  nowMs = Date.now(),
): bigint | null {
  if (fromCurrency === toCurrency) return atoms;
  const list = snap.fxRateVersions;
  if (!list || list.length === 0) return null;
  let direct: (typeof list)[number] | undefined;
  let inverse: (typeof list)[number] | undefined;
  for (const fx of list) {
    const fromMs = Date.parse(fx.effective_from);
    if (!Number.isFinite(fromMs) || fromMs > nowMs) continue;
    if (fx.effective_to !== null) {
      const toMs = Date.parse(fx.effective_to);
      if (!Number.isFinite(toMs) || toMs <= nowMs) continue;
    }
    if (fx.base_currency === fromCurrency && fx.quote_currency === toCurrency) {
      if (!direct || Date.parse(fx.effective_from) >= Date.parse(direct.effective_from)) {
        direct = fx;
      }
    } else if (fx.base_currency === toCurrency && fx.quote_currency === fromCurrency) {
      if (!inverse || Date.parse(fx.effective_from) >= Date.parse(inverse.effective_from)) {
        inverse = fx;
      }
    }
  }
  if (direct) {
    const num = BigInt(direct.rate_numerator);
    const den = BigInt(direct.rate_denominator);
    if (den <= 0n) return null;
    return (atoms * num + den - 1n) / den;
  }
  if (inverse) {
    const num = BigInt(inverse.rate_denominator);
    const den = BigInt(inverse.rate_numerator);
    if (den <= 0n) return null;
    return (atoms * num + den - 1n) / den;
  }
  return null;
}

export function canRouteMatchCurrency(
  snap: ConfigSnapshot,
  billingPrice: PriceVersionRecord,
  billingAccount: Pick<BillingAccountRecord, "id" | "currency" | "customer_group_id">,
  modelName: string,
  operation: Operation,
  route: Pick<ChannelRecord, "id" | "account_id">,
): boolean {
  const { id: billingAccountId, currency: targetCurrency } = billingAccount;
  if (billingPrice.currency === targetCurrency) return true;
  const billingPriceCurrency = snap.pricingOverridesByBillingAccount.has(billingAccountId)
    ? resolveEffectiveCustomerPrice(
        snap,
        billingAccountId,
        modelName,
        operation,
        billingPrice,
        targetCurrency,
      ).price.currency
    : billingPrice.currency;
  if (billingPriceCurrency === targetCurrency) return true;
  if (hasAnyFxPair(snap, billingPriceCurrency, targetCurrency)) return true;
  if (
    snap.pricingModifiers?.some((m) => {
      if (
        !m.enabled ||
        m.kind !== "EXACT_RATE_CARD" ||
        !m.rate_card_price_version_id ||
        !matchesPricingRouteScope(m.match, {
          side: "CUSTOMER",
          currency: targetCurrency,
          model: modelName,
          operation,
          billing_account_id: billingAccountId,
          ...(billingAccount.customer_group_id
            ? { customer_group_id: billingAccount.customer_group_id }
            : {}),
          channel_id: route.id,
          upstream_account_id: route.account_id,
        })
      ) {
        return false;
      }
      const cardPrice = snap.prices.get(m.rate_card_price_version_id);
      if (!cardPrice || cardPrice.side !== "CUSTOMER") return false;
      return (
        cardPrice.currency === targetCurrency ||
        hasAnyFxPair(snap, cardPrice.currency, targetCurrency)
      );
    })
  ) {
    return true;
  }
  return false;
}

function applyAccountMultiplier(
  snapshot: PricingSnapshot,
  overrideId: string,
  num: string,
  den: string,
): { snapshot: PricingSnapshot; applied: boolean } {
  const hasExclusiveCommercial = snapshot.applied_modifiers.some(
    (m) => m.layer === "COMMERCIAL" && m.stacking === "EXCLUSIVE",
  );
  if (hasExclusiveCommercial) return { snapshot, applied: false };
  const current = parseDerivedPositiveRational(snapshot.combined_multiplier);
  const factor = parseRational({ numerator: num, denominator: den });
  const combined = multiplyRational(current, factor);
  return {
    applied: true,
    snapshot: {
      ...snapshot,
      combined_multiplier: formatRational(combined),
      applied_modifiers: [
        ...snapshot.applied_modifiers,
        {
          id: overrideId,
          layer: "COMMERCIAL",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          multiplier: { numerator: num, denominator: den },
        },
      ],
    },
  };
}

function hasPricingModifiers(
  plan: CompiledRatingPlan,
  side: PricingContext["side"],
  model: string,
) {
  return (
    (plan.modifiersBySideModel[side].get(model)?.length ?? 0) > 0 ||
    plan.wildcardModifiersBySide[side].length > 0
  );
}

export function resolveCustomerPricingSnapshot(
  plan: CompiledRatingPlan,
  basePrice: PriceVersionRecord,
  context: PricingContext,
  accountPrice?: EffectiveCustomerPrice,
  options?: PricingResolutionOptions,
): { snapshot: PricingSnapshot; overrideApplied: boolean } {
  if (accountPrice?.overrideId && accountPrice.discountNumerator === null) {
    if (hasPricingModifiers(plan, "CUSTOMER", context.model)) {
      let baseSnapshot: PricingSnapshot | undefined;
      try {
        baseSnapshot = resolvePricingSnapshotForCard(
          plan,
          rateCardFromPriceVersion(basePrice),
          context,
          options,
        );
      } catch (error) {
        if (
          options?.requireUniformRates &&
          error instanceof DomainError &&
          error.code === "non_uniform_pricing"
        )
          throw error;
        baseSnapshot = undefined;
      }
      if (
        baseSnapshot?.applied_modifiers.some(
          (modifier) =>
            modifier.layer === "COMMERCIAL" &&
            (modifier.stacking === "EXCLUSIVE" || modifier.kind === "EXACT_RATE_CARD"),
        )
      )
        return { snapshot: baseSnapshot, overrideApplied: false };
    }
    return {
      snapshot: resolvePricingSnapshotForCard(
        plan,
        rateCardFromPriceVersion(accountPrice.price),
        context,
        options,
      ),
      overrideApplied: true,
    };
  }

  const snapshot = resolvePricingSnapshotForCard(
    plan,
    rateCardFromPriceVersion(basePrice),
    context,
    options,
  );
  if (
    accountPrice?.overrideId &&
    accountPrice.discountNumerator &&
    accountPrice.discountDenominator
  ) {
    const adjustment = applyAccountMultiplier(
      snapshot,
      accountPrice.overrideId,
      accountPrice.discountNumerator,
      accountPrice.discountDenominator,
    );
    return { snapshot: adjustment.snapshot, overrideApplied: adjustment.applied };
  }
  return { snapshot, overrideApplied: false };
}

function modifierRecordById(snap: ConfigSnapshot, id: string): PricingModifierRecord | undefined {
  return snap.pricingModifiers?.find((m) => m.id === id);
}

function isTrivialSnapshot(snapshot: PricingSnapshot, basePrice: PriceVersionRecord): boolean {
  return (
    !hasPricingSpec(basePrice.pricing_spec) &&
    snapshot.rate_card_id === basePrice.id &&
    snapshot.currency === basePrice.currency &&
    snapshot.applied_modifiers.length === 0 &&
    snapshot.fx_version_id === null &&
    snapshot.matched_matrix_index === null &&
    snapshot.combined_multiplier.numerator === "1" &&
    snapshot.combined_multiplier.denominator === "1"
  );
}

export function resolveAttemptPricing(input: {
  snap: ConfigSnapshot;
  billingAccount: BillingAccountRecord;
  modelName: string;
  operation: Operation;
  candidate: HydratedCandidate;
  ratedAt: string | (() => string);
  signals: MeteredRequestSignals;
  supplierSignals?: MeteredRequestSignals;
  isStream?: boolean;
}): EffectiveCustomerPrice {
  const { snap, billingAccount, modelName, operation, candidate, signals, isStream } = input;
  freezeRates(candidate.costPrice.rates);
  const base = resolveEffectiveCustomerPrice(
    snap,
    billingAccount.id,
    modelName,
    operation,
    candidate.billingPrice,
    billingAccount.currency,
  );
  const hasModifiers = (snap.pricingModifiers?.length ?? 0) > 0;
  const hasCustomerCardSpec = hasPricingSpec(base.price.pricing_spec);
  const hasSupplierCardSpec = hasPricingSpec(candidate.costPrice.pricing_spec);
  const needsFx = base.price.currency !== billingAccount.currency;

  const maybeNeedsPlan =
    hasCustomerCardSpec ||
    hasSupplierCardSpec ||
    hasModifiers ||
    needsFx ||
    Boolean(signals.serviceTier) ||
    Boolean(signals.pricedAttributes) ||
    signals.hostedTools.size > 0;

  if (!maybeNeedsPlan) {
    return base;
  }

  const plan = getCompiledRatingPlan(snap);
  const hasCustomerModCandidates = hasPricingModifiers(plan, "CUSTOMER", modelName);
  const hasSupplierModCandidates = hasPricingModifiers(plan, "SUPPLIER", modelName);

  const evaluateCustomerSnapshot =
    hasCustomerCardSpec ||
    hasCustomerModCandidates ||
    needsFx ||
    Boolean(signals.serviceTier) ||
    signals.hostedTools.size > 0 ||
    Boolean(signals.pricedAttributes);
  const evaluateSupplierSnapshot =
    hasSupplierCardSpec ||
    hasSupplierModCandidates ||
    signals.hostedTools.size > 0 ||
    Boolean(signals.pricedAttributes);

  if (!evaluateCustomerSnapshot && !evaluateSupplierSnapshot) {
    return base;
  }

  const ratedAt = typeof input.ratedAt === "function" ? input.ratedAt() : input.ratedAt;
  let customerSnapshot: PricingSnapshot | undefined;
  let supplierSnapshot: PricingSnapshot | undefined;
  let supplierTierSnapshots: Map<string | undefined, PricingSnapshot> | undefined;
  let effectiveOverrideId = base.overrideId;
  let effectiveDiscNum = base.discountNumerator;
  let effectiveDiscDen = base.discountDenominator;

  const context = {
    model: modelName,
    operation,
    rated_at: ratedAt,
    execution_mode: "SYNC" as const,
    billing_account_id: billingAccount.id,
    channel_id: candidate.channel.id,
    upstream_account_id: candidate.account.id,
    ...(billingAccount.customer_group_id
      ? { customer_group_id: billingAccount.customer_group_id }
      : {}),
    ...(signals.serviceTier ? { service_tier: signals.serviceTier } : {}),
    ...(signals.attrs ? { attrs: signals.attrs } : {}),
  };
  if (evaluateCustomerSnapshot) {
    const resolved = resolveCustomerPricingSnapshot(
      plan,
      candidate.billingPrice,
      { ...context, side: "CUSTOMER", currency: billingAccount.currency },
      base,
    );
    customerSnapshot = resolved.snapshot;
    if (!resolved.overrideApplied) {
      effectiveOverrideId = null;
      effectiveDiscNum = null;
      effectiveDiscDen = null;
    }
  }

  if (evaluateSupplierSnapshot) {
    const supplierContext =
      input.supplierSignals === undefined
        ? context
        : { ...context, attrs: input.supplierSignals.attrs ?? {} };
    const card = rateCardFromPriceVersion(candidate.costPrice);
    const contextForSupplier = {
      ...supplierContext,
      side: "SUPPLIER" as const,
      currency: card.currency,
    };
    supplierSnapshot = resolvePricingSnapshotForCard(plan, card, contextForSupplier);
    if (hasSupplierModCandidates) {
      const tiers = new Set<string | undefined>(
        (snap.pricingModifiers ?? [])
          .filter(
            (rule) =>
              rule.enabled &&
              rule.match.side !== "CUSTOMER" &&
              (!rule.match.model || rule.match.model === "*" || rule.match.model === modelName),
          )
          .map((rule) => rule.match.service_tier)
          .filter((value): value is string => value !== undefined),
      );
      if (tiers.size > 0) {
        tiers.add("default");
        tiers.add(undefined);
        supplierTierSnapshots = new Map(
          [...tiers].map((tier) => [
            tier,
            resolvePricingSnapshotForCard(plan, card, {
              ...contextForSupplier,
              service_tier: tier ?? "",
            }),
          ]),
        );
      }
    }
  }

  if (signals.pricedAttributes) {
    for (const [name, value] of Object.entries(signals.pricedAttributes)) {
      if (
        ![customerSnapshot, supplierSnapshot].every((snapshot) => {
          if (!snapshot) return false;
          const matrix = snap.prices.get(snapshot.rate_card_id)?.pricing_spec?.matrix;
          return (
            (snapshot.matched_matrix_index !== null &&
              matrix?.[snapshot.matched_matrix_index]?.match[name] === value) ||
            snapshot.applied_modifiers.some(
              ({ id }) => modifierRecordById(snap, id)?.match.attrs?.[name] === value,
            )
          );
        })
      )
        throw new MeteredRequestError(
          "billing_ceiling",
          `Missing an explicit customer or supplier price for ${name}`,
        );
    }
  }
  if (signals.serviceTier) {
    const matchedTier =
      customerSnapshot?.applied_modifiers.some(
        (applied) =>
          modifierRecordById(snap, applied.id)?.match.service_tier === signals.serviceTier,
      ) ?? false;
    if (!matchedTier) {
      throw new MeteredRequestError(
        "billing_ceiling",
        "Non-default service_tier without a billing dimension is not supported",
      );
    }
  }

  if (signals.hostedTools.size > 0) {
    const custCard = customerSnapshot?.effective_card ?? rateCardFromPriceVersion(base.price);
    const supCard =
      supplierSnapshot?.effective_card ?? rateCardFromPriceVersion(candidate.costPrice);
    for (const toolDim of signals.hostedTools) {
      if (
        !routeExtractsHostedTool(
          snap,
          candidate.channel,
          candidate.route,
          operation,
          toolDim,
          isStream,
        ) ||
        !cardPricesDimensionEveryTier(custCard, toolDim) ||
        !hasPositiveCeiling(custCard, toolDim) ||
        !cardPricesDimensionEveryTier(supCard, toolDim) ||
        !hasPositiveCeiling(supCard, toolDim)
      ) {
        throw new MeteredRequestError(
          "unmetered_tool",
          "Server-executed tools without a billing dimension are not supported",
        );
      }
    }
  }

  const keepCustomerSnapshot =
    customerSnapshot !== undefined &&
    (signals.hostedTools.size > 0 ||
      Boolean(signals.serviceTier) ||
      !isTrivialSnapshot(customerSnapshot, base.price));
  const keepSupplierSnapshot =
    supplierSnapshot !== undefined &&
    (signals.hostedTools.size > 0 || !isTrivialSnapshot(supplierSnapshot, candidate.costPrice));

  if (keepCustomerSnapshot && customerSnapshot) deepFreeze(customerSnapshot);
  if (keepSupplierSnapshot && supplierSnapshot) deepFreeze(supplierSnapshot);
  if (supplierTierSnapshots) {
    for (const s of supplierTierSnapshots.values()) deepFreeze(s);
  }
  return {
    ...base,
    overrideId: effectiveOverrideId,
    discountNumerator: effectiveDiscNum,
    discountDenominator: effectiveDiscDen,
    ...(keepCustomerSnapshot && customerSnapshot ? { customerSnapshot } : {}),
    ...(keepSupplierSnapshot && supplierSnapshot ? { supplierSnapshot } : {}),
    ...(supplierTierSnapshots && { supplierTierSnapshots }),
    ...(signals.serviceTier ? { meteredAllowedServiceTier: signals.serviceTier } : {}),
    ...(signals.pricedAttributes && { meteredAllowedAttributes: signals.pricedAttributes }),
    ...(signals.hostedTools.size > 0 ? { meteredAllowedHostedTools: signals.hostedTools } : {}),
    ...(signals.hostedToolLimits ? { hostedToolLimits: signals.hostedToolLimits } : {}),
  };
}
