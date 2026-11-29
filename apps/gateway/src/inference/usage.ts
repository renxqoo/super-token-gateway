import { GatewayError } from "@gateway/contracts";
import {
  cacheWritePartitionMatches,
  calculateCompiledCostAtoms,
  getCompiledPricing,
  prepareFlatProviderUsage,
  evaluateSnapshotAtoms,
  resolveSnapshotCliffTier,
  hasPricedTokenUsage,
  type Dimension,
  type HostedToolDimension,
  type Operation,
  type Pricing,
  type PricingSnapshot,
  type RateCard,
  type Usage,
} from "@gateway/kernel";
import { rateCardFromPriceVersion, type PriceVersionRecord } from "@gateway/ledger";
import { estimateTokensFromPlaintext, type PlaintextStats } from "@gateway/protocol";
import { cardPricesDimension } from "../pricing.ts";

function effectiveTokenRatesView(
  price: PriceVersionRecord,
  snapshot?: PricingSnapshot,
): Pricing["rates"] {
  if (!snapshot && !price.pricing_spec) return price.rates;
  const card = snapshot ? snapshot.effective_card : rateCardFromPriceVersion(price);
  const view: Pricing["rates"] = {};
  if (cardPricesDimension(card, "input_tokens")) {
    view.input_tokens = { numerator: "1", denominator: "1" };
  }
  if (cardPricesDimension(card, "output_tokens")) {
    view.output_tokens = { numerator: "1", denominator: "1" };
  }
  return view;
}

function effectivePricesImages(price: PriceVersionRecord, snapshot?: PricingSnapshot): boolean {
  if (!snapshot && !price.pricing_spec) return Boolean(price.rates.images);
  const card = snapshot ? snapshot.effective_card : rateCardFromPriceVersion(price);
  return cardPricesDimension(card, "images");
}

function completeUnrequestedHostedToolUsage(
  observed: Usage | undefined,
  pricing?: {
    customerPrice?: PriceVersionRecord | undefined;
    supplierPrice?: PriceVersionRecord | undefined;
    customerSnapshot?: PricingSnapshot | undefined;
    supplierSnapshot?: PricingSnapshot | undefined;
    authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null;
  },
): Usage | undefined {
  if (pricing?.authorizedHostedTools === undefined) return observed;
  const {
    authorizedHostedTools,
    customerPrice,
    supplierPrice,
    customerSnapshot,
    supplierSnapshot,
  } = pricing;
  let usage = observed;
  for (const dim of [
    "web_search_calls",
    "code_interpreter_sessions",
    "file_search_calls",
  ] as const) {
    if (usage?.[dim] !== undefined || authorizedHostedTools?.has(dim)) continue;
    if (
      (customerSnapshot
        ? customerSnapshot.basis === "PROVIDER_USAGE" &&
          cardPricesDimension(customerSnapshot.effective_card, dim)
        : customerPrice?.basis === "PROVIDER_USAGE" && Boolean(customerPrice.rates[dim])) ||
      (supplierSnapshot
        ? supplierSnapshot.basis === "PROVIDER_USAGE" &&
          cardPricesDimension(supplierSnapshot.effective_card, dim)
        : supplierPrice?.basis === "PROVIDER_USAGE" && Boolean(supplierPrice.rates[dim]))
    ) {
      usage = { ...usage, [dim]: "0" };
    }
  }
  return usage;
}

export function buildUsageForOperation(
  operation: Operation,
  customerPrice: PriceVersionRecord,
  supplierPrice: PriceVersionRecord,
  rawUsage: Usage | undefined,
  deliveredImages?: number,
  authorizedImages?: number,
  customerSnapshot?: PricingSnapshot,
  supplierSnapshot?: PricingSnapshot,
  authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null,
): Usage | null {
  if (
    rawUsage &&
    rawUsage.output_tokens === undefined &&
    (operation === "embeddings" || operation === "moderations")
  ) {
    rawUsage = { ...rawUsage, output_tokens: "0" };
  }

  const customerBasis = customerSnapshot?.basis ?? customerPrice.basis;
  const supplierBasis = supplierSnapshot?.basis ?? supplierPrice.basis;
  const customerUsesProviderUsage = customerBasis === "PROVIDER_USAGE";
  const supplierUsesProviderUsage = supplierBasis === "PROVIDER_USAGE";
  if (
    (customerUsesProviderUsage &&
      !hasPricedTokenUsage(
        rawUsage ?? {},
        effectiveTokenRatesView(customerPrice, customerSnapshot),
      )) ||
    (supplierUsesProviderUsage &&
      !hasPricedTokenUsage(
        rawUsage ?? {},
        effectiveTokenRatesView(supplierPrice, supplierSnapshot),
      ))
  )
    return null;

  if (operation === "images" || operation === "image_edits") {
    const declared = rawUsage?.images;
    const measured = deliveredImages === undefined ? undefined : String(deliveredImages);
    if (declared !== undefined && measured !== undefined && declared !== measured) {
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Provider image count disagrees with delivered images",
      );
    }
    const quantity = measured ?? declared;
    if (
      quantity !== undefined &&
      (authorizedImages === undefined ||
        !Number.isSafeInteger(authorizedImages) ||
        BigInt(quantity) > BigInt(authorizedImages))
    ) {
      throw new GatewayError(
        502,
        "invalid_upstream_usage",
        "Provider returned more images than authorized",
      );
    }
    if (
      (!quantity || quantity === "0") &&
      ((customerUsesProviderUsage && effectivePricesImages(customerPrice, customerSnapshot)) ||
        (supplierUsesProviderUsage && effectivePricesImages(supplierPrice, supplierSnapshot)))
    )
      return null;
    if (quantity !== undefined) return { ...rawUsage, images: quantity };
  }
  if (rawUsage) {
    return (
      completeUnrequestedHostedToolUsage(rawUsage, {
        customerPrice,
        supplierPrice,
        customerSnapshot,
        supplierSnapshot,
        authorizedHostedTools: authorizedHostedTools ?? null,
      }) ?? rawUsage
    );
  }
  if (customerUsesProviderUsage || supplierUsesProviderUsage) return null;
  return { requests: "1" };
}

const textTokenDimensions = new Set<string>([
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
]);

function hasPositiveNonTokenDimension(card: RateCard, observed: Usage | undefined): boolean {
  const checkRates = (rates: RateCard["rates"]) => {
    for (const [dim, rate] of Object.entries(rates)) {
      if (textTokenDimensions.has(dim) || !rate || rate.numerator === "0") continue;
      if (observed?.[dim as Dimension] === undefined) return true;
    }
    return false;
  };
  if (checkRates(card.rates)) return true;
  if (card.progressive) {
    for (const [dim, bands] of Object.entries(card.progressive)) {
      if (textTokenDimensions.has(dim) || !bands?.some((b) => b.rate.numerator !== "0")) continue;
      if (observed?.[dim as Dimension] === undefined) return true;
    }
  }
  if (card.cliff) {
    for (const tier of card.cliff.tiers) {
      if (checkRates(tier.rates)) return true;
    }
  }
  return false;
}

function hasUnobservedNonTokenPricing(
  observed: Usage | undefined,
  customerSnapshot?: PricingSnapshot,
  supplierSnapshot?: PricingSnapshot,
  authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null,
): boolean {
  if (authorizedHostedTools && authorizedHostedTools.size > 0) {
    for (const toolDim of authorizedHostedTools) {
      if (observed?.[toolDim] === undefined) return true;
    }
  }
  if (
    customerSnapshot?.basis === "PROVIDER_USAGE" &&
    hasPositiveNonTokenDimension(customerSnapshot.effective_card, observed)
  ) {
    return true;
  }
  if (
    supplierSnapshot?.basis === "PROVIDER_USAGE" &&
    hasPositiveNonTokenDimension(supplierSnapshot.effective_card, observed)
  ) {
    return true;
  }
  return false;
}

function fitEstimatedUsage(
  assemble: (inputTokens: number, outputTokens: number) => Usage,
  estimate: { input: number; output: number },
  fitsHold: (usage: Usage) => boolean,
  customerSnapshot?: PricingSnapshot,
  supplierSnapshot?: PricingSnapshot,
): Usage | null {
  const scaled = (scale: number) =>
    assemble(
      Math.floor((estimate.input * scale) / 10_000),
      Math.floor((estimate.output * scale) / 10_000),
    );
  const snapshots = [customerSnapshot, supplierSnapshot].filter(
    (snapshot): snapshot is PricingSnapshot => Boolean(snapshot?.effective_card.cliff),
  );
  let upper = 10_000;
  while (upper >= 0) {
    const highest = scaled(upper);
    if (fitsHold(highest)) return highest;
    let lower = 0;
    if (snapshots.length > 0) {
      let upperTiers: (number | null)[];
      try {
        upperTiers = snapshots.map((snapshot) => resolveSnapshotCliffTier(snapshot, highest));
      } catch {
        return null;
      }
      let end = upper;
      while (lower < end) {
        const mid = (lower + end) >> 1;
        const candidate = scaled(mid);
        if (
          snapshots.every(
            (snapshot, index) =>
              resolveSnapshotCliffTier(snapshot, candidate) === upperTiers[index],
          )
        )
          end = mid;
        else lower = mid + 1;
      }
    }
    if (lower < upper && fitsHold(scaled(lower))) {
      let end = upper - 1;
      while (lower < end) {
        const mid = (lower + end + 1) >> 1;
        if (fitsHold(scaled(mid))) lower = mid;
        else end = mid - 1;
      }
      return scaled(lower);
    }
    upper = lower - 1;
  }
  return null;
}

export function buildModerationUsageFallback(
  observed: Usage | undefined,
  inputChars: number,
  outputChars: number,
  options?: {
    preparedBody?: string | Uint8Array;
    outputStats?: PlaintextStats;
    customerPrice?: PriceVersionRecord;
    supplierPrice?: PriceVersionRecord;
    customerPricing?: Pricing;
    supplierPricing?: Pricing;
    customerSnapshot?: PricingSnapshot;
    supplierSnapshot?: PricingSnapshot;
    authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null;
    heldCustomerAtoms?: bigint;
    heldSupplierAtoms?: bigint;
  },
): Usage | null {
  observed = completeUnrequestedHostedToolUsage(observed, options);
  if (
    hasUnobservedNonTokenPricing(
      observed,
      options?.customerSnapshot,
      options?.supplierSnapshot,
      options?.authorizedHostedTools,
    )
  ) {
    return null;
  }
  const estimateInput = observed?.input_tokens === undefined;
  const estimateOutput = observed?.output_tokens === undefined;
  const observedReasoning = estimateOutput ? Number(observed?.reasoning_tokens ?? "0") : 0;
  if (!Number.isSafeInteger(observedReasoning) || observedReasoning < 0) return null;
  let estInput = estimateInput
    ? options?.preparedBody !== undefined
      ? estimateInputTokensFromBody(options.preparedBody, inputChars)
      : Math.max(1, Math.ceil(inputChars / 4))
    : 0;
  let estOutput = estimateOutput
    ? options?.outputStats && options.outputStats.chunks > 0
      ? estimateTokensFromPlaintext(
          options.outputStats.asciiChars,
          options.outputStats.nonAsciiChars,
        )
      : Math.max(1, Math.ceil(outputChars / 4))
    : 0;
  estOutput = Math.max(estOutput, observedReasoning);
  if (options?.customerPrice && options.supplierPrice) {
    if (estimateInput) {
      const ceiling = minPositiveCeiling(
        options.customerPrice,
        options.supplierPrice,
        "input_tokens",
        options.customerSnapshot,
        options.supplierSnapshot,
      );
      if (ceiling !== undefined && estInput > ceiling) estInput = ceiling;
    }
    if (estimateOutput) {
      const ceiling = minPositiveCeiling(
        options.customerPrice,
        options.supplierPrice,
        "output_tokens",
        options.customerSnapshot,
        options.supplierSnapshot,
      );
      if (ceiling !== undefined && estOutput > ceiling) estOutput = ceiling;
    }
  }
  if (estOutput < observedReasoning) return null;
  const assemble = (inTokens: number, outTokens: number): Usage => ({
    ...observed,
    ...(estimateInput ? { input_tokens: String(inTokens) } : {}),
    ...(estimateOutput ? { output_tokens: String(Math.max(observedReasoning, outTokens)) } : {}),
  });
  let candidate = assemble(estInput, estOutput);
  if (
    !cacheWritePartitionMatches(
      candidate.cache_write_tokens,
      candidate.cache_write_5m_tokens,
      candidate.cache_write_1h_tokens,
    )
  ) {
    return null;
  }
  const customerBasis = options?.customerSnapshot?.basis ?? options?.customerPrice?.basis;
  const supplierBasis = options?.supplierSnapshot?.basis ?? options?.supplierPrice?.basis;
  if (
    options?.customerPrice &&
    options.supplierPrice &&
    options.customerPricing &&
    options.supplierPricing
  ) {
    if (
      (!options.customerSnapshot &&
        customerBasis === "PROVIDER_USAGE" &&
        !hasCompleteFlatProviderUsage(candidate, options.customerPricing)) ||
      (!options.supplierSnapshot &&
        supplierBasis === "PROVIDER_USAGE" &&
        !hasCompleteFlatProviderUsage(candidate, options.supplierPricing))
    ) {
      return null;
    }
  }
  if (
    (estimateInput || estimateOutput) &&
    options?.customerPrice &&
    options.supplierPrice &&
    options.customerPricing &&
    options.supplierPricing &&
    options.heldCustomerAtoms !== undefined &&
    options.heldSupplierAtoms !== undefined
  ) {
    const customerPricing = options.customerPricing;
    const supplierPricing = options.supplierPricing;
    const customerSnapshot = options.customerSnapshot;
    const supplierSnapshot = options.supplierSnapshot;
    const heldCustomerAtoms = options.heldCustomerAtoms;
    const heldSupplierAtoms = options.heldSupplierAtoms;
    const fitsHold = (usage: Usage): boolean => {
      try {
        if (customerBasis === "PROVIDER_USAGE") {
          const custAtoms = customerSnapshot
            ? evaluateSnapshotAtoms(customerSnapshot, usage)
            : pricedSettlementCost(usage, customerPricing);
          if (custAtoms > heldCustomerAtoms) return false;
        }
        if (supplierBasis === "PROVIDER_USAGE") {
          const supAtoms = supplierSnapshot
            ? evaluateSnapshotAtoms(supplierSnapshot, usage)
            : pricedSettlementCost(usage, supplierPricing);
          if (supAtoms > heldSupplierAtoms) return false;
        }
        return true;
      } catch {
        return false;
      }
    };
    return fitEstimatedUsage(
      assemble,
      { input: estInput, output: estOutput },
      fitsHold,
      customerSnapshot,
      supplierSnapshot,
    );
  }
  return candidate;
}

export function canEstimateStreamSettlementError(code: string): boolean {
  return (
    code === "stream_interrupted" ||
    code === "stream_truncated" ||
    code === "client_aborted" ||
    code === "upstream_timeout" ||
    code === "upstream_stream_idle_timeout"
  );
}

function estimateInputTokensFromBody(
  body: string | Uint8Array,
  fallbackChars: number | undefined,
): number {
  let asciiChars = 0;
  let nonAsciiChars = 0;
  if (typeof body === "string") {
    for (let i = 0; i < body.length; i++) {
      if (body.charCodeAt(i) <= 0x7f) asciiChars++;
      else nonAsciiChars++;
    }
  } else {
    for (let i = 0; i < body.byteLength; i++) {
      const b = body[i]!;
      if (b < 0x80) asciiChars++;
      else if (b >= 0xc0) nonAsciiChars++;
    }
  }
  if (asciiChars === 0 && nonAsciiChars === 0) {
    return Math.max(1, Math.ceil((fallbackChars ?? 1) / 4));
  }
  return estimateTokensFromPlaintext(asciiChars, nonAsciiChars);
}

function hasCompleteFlatProviderUsage(usage: Usage, pricing: Pricing): boolean {
  try {
    prepareFlatProviderUsage(usage, pricing);
    return true;
  } catch {
    return false;
  }
}

function pricedSettlementCost(usage: Usage, pricing: Pricing): bigint {
  return calculateCompiledCostAtoms(
    prepareFlatProviderUsage(usage, pricing),
    getCompiledPricing(pricing),
  );
}

function minPositiveCeiling(
  customerPrice: PriceVersionRecord,
  supplierPrice: PriceVersionRecord,
  metric: "input_tokens" | "output_tokens",
  customerSnapshot?: PricingSnapshot,
  supplierSnapshot?: PricingSnapshot,
): number | undefined {
  let limit: number | undefined;
  const pairs: [PriceVersionRecord, PricingSnapshot | undefined][] = [
    [customerPrice, customerSnapshot],
    [supplierPrice, supplierSnapshot],
  ];
  for (const [price, snapshot] of pairs) {
    const basis = snapshot?.basis ?? price.basis;
    if (basis !== "PROVIDER_USAGE") continue;
    const raw = snapshot ? snapshot.effective_card.ceilings[metric] : price.ceilings[metric];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value >= 0) {
      limit = limit === undefined ? value : Math.min(limit, value);
    }
  }
  return limit;
}

export function observedPromptCacheTokens(usage: Usage | undefined): bigint | undefined {
  const { cached_input_tokens, cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens } =
    usage ?? {};
  if (!cacheWritePartitionMatches(cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens))
    return;
  if (cache_write_tokens !== undefined)
    return BigInt(cached_input_tokens ?? "0") + BigInt(cache_write_tokens);
  if ((cache_write_5m_tokens === undefined) !== (cache_write_1h_tokens === undefined)) return;
  return (
    BigInt(cached_input_tokens ?? "0") +
    BigInt(cache_write_5m_tokens ?? "0") +
    BigInt(cache_write_1h_tokens ?? "0")
  );
}

function estimatedUncachedInput(total: number, observed: Usage | undefined): number | undefined {
  if (!Number.isSafeInteger(total) || total < 0) return;
  const cache = observedPromptCacheTokens(observed);
  if (cache === undefined || cache > BigInt(total)) return;
  return total - Number(cache);
}

export function streamUsageForSettlement(
  usage: Usage | undefined,
  finalOutputUsage: boolean,
): Usage | undefined {
  if (!usage || finalOutputUsage || usage.output_tokens !== "0") return usage;
  const { output_tokens: _temporaryZero, ...observed } = usage;
  return observed;
}

export function buildEstimatedStreamUsage(input: {
  operation: Operation;
  customerPrice: PriceVersionRecord;
  supplierPrice: PriceVersionRecord;
  customerPricing: Pricing;
  supplierPricing: Pricing;
  customerSnapshot?: PricingSnapshot;
  supplierSnapshot?: PricingSnapshot;
  authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null;
  observedUsage: Usage | undefined;
  preparedBody: string | Uint8Array;
  inputChars: number | undefined;
  outputStats: PlaintextStats;
  tokenizerEstimate?: { input_tokens?: number; output_tokens?: number };
  streamCompleted: boolean;
  finalOutputUsage?: boolean;
  allowEstimation?: boolean;
  heldCustomerAtoms: bigint;
  heldSupplierAtoms: bigint;
}): { usage: Usage; estimated: boolean } | null {
  const {
    operation,
    customerPrice,
    supplierPrice,
    customerPricing,
    supplierPricing,
    customerSnapshot,
    supplierSnapshot,
    authorizedHostedTools,
    observedUsage: rawObservedUsage,
    preparedBody,
    inputChars,
    outputStats,
    tokenizerEstimate,
    streamCompleted,
    finalOutputUsage = false,
    allowEstimation = true,
    heldCustomerAtoms,
    heldSupplierAtoms,
  } = input;
  const observedUsage = completeUnrequestedHostedToolUsage(
    streamUsageForSettlement(rawObservedUsage, finalOutputUsage),
    input,
  );
  if (
    hasUnobservedNonTokenPricing(
      observedUsage,
      customerSnapshot,
      supplierSnapshot,
      authorizedHostedTools,
    )
  ) {
    return null;
  }
  const customerBasis = customerSnapshot?.basis ?? customerPrice.basis;
  const supplierBasis = supplierSnapshot?.basis ?? supplierPrice.basis;
  if (
    operation !== "chat" &&
    operation !== "responses" &&
    operation !== "messages" &&
    operation !== "gemini"
  ) {
    return null;
  }
  if (!streamCompleted) {
    if (!finalOutputUsage && (!allowEstimation || outputStats.chunks === 0)) return null;
    if (customerBasis !== "PROVIDER_USAGE" || supplierBasis !== "PROVIDER_USAGE") {
      return null;
    }
  }

  const fitsHold = (usage: Usage): boolean => {
    try {
      if (customerBasis === "PROVIDER_USAGE") {
        const custAtoms = customerSnapshot
          ? evaluateSnapshotAtoms(customerSnapshot, usage)
          : pricedSettlementCost(usage, customerPricing);
        if (custAtoms > heldCustomerAtoms) return false;
      }
      if (supplierBasis === "PROVIDER_USAGE") {
        const supAtoms = supplierSnapshot
          ? evaluateSnapshotAtoms(supplierSnapshot, usage)
          : pricedSettlementCost(usage, supplierPricing);
        if (supAtoms > heldSupplierAtoms) return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  const build = (usage: Usage) =>
    buildUsageForOperation(
      operation,
      customerPrice,
      supplierPrice,
      usage,
      undefined,
      undefined,
      customerSnapshot,
      supplierSnapshot,
      authorizedHostedTools,
    );
  if (!streamCompleted && finalOutputUsage && observedUsage?.output_tokens !== undefined) {
    const exact = build(observedUsage);
    if (exact && fitsHold(exact)) return { usage: exact, estimated: false };
  }

  const estimateInput = observedUsage?.input_tokens === undefined;
  const estimateOutput = observedUsage?.output_tokens === undefined;
  if ((estimateInput || estimateOutput) && (!allowEstimation || outputStats.chunks === 0))
    return null;
  const observedReasoning = estimateOutput ? Number(observedUsage?.reasoning_tokens ?? "0") : 0;
  if (!Number.isSafeInteger(observedReasoning) || observedReasoning < 0) return null;
  let estInput = 0;
  if (estimateInput) {
    const measured = tokenizerEstimate?.input_tokens;
    const inputTokens =
      (measured !== undefined ? estimatedUncachedInput(measured, observedUsage) : undefined) ??
      estimatedUncachedInput(estimateInputTokensFromBody(preparedBody, inputChars), observedUsage);
    if (inputTokens === undefined) return null;
    estInput = inputTokens;
  }
  let estOutput = estimateOutput
    ? outputStats.chunks > 0
      ? (tokenizerEstimate?.output_tokens ??
        estimateTokensFromPlaintext(outputStats.asciiChars, outputStats.nonAsciiChars))
      : 0
    : 0;
  estOutput = Math.max(estOutput, observedReasoning);

  if (estimateInput) {
    const ceiling = minPositiveCeiling(
      customerPrice,
      supplierPrice,
      "input_tokens",
      customerSnapshot,
      supplierSnapshot,
    );
    if (ceiling !== undefined && estInput > ceiling) estInput = ceiling;
  }
  if (estimateOutput) {
    const ceiling = minPositiveCeiling(
      customerPrice,
      supplierPrice,
      "output_tokens",
      customerSnapshot,
      supplierSnapshot,
    );
    if (ceiling !== undefined && estOutput > ceiling) estOutput = ceiling;
  }

  if (estOutput < observedReasoning) return null;
  const assemble = (inTokens: number, outTokens: number): Usage => ({
    ...observedUsage,
    ...(estimateInput ? { input_tokens: String(inTokens) } : {}),
    ...(estimateOutput ? { output_tokens: String(Math.max(observedReasoning, outTokens)) } : {}),
  });

  let candidate = assemble(estInput, estOutput);
  if (
    (!customerSnapshot &&
      customerBasis === "PROVIDER_USAGE" &&
      !hasCompleteFlatProviderUsage(candidate, customerPricing)) ||
    (!supplierSnapshot &&
      supplierBasis === "PROVIDER_USAGE" &&
      !hasCompleteFlatProviderUsage(candidate, supplierPricing))
  ) {
    return null;
  }
  if (estimateInput || estimateOutput) {
    const fitted = fitEstimatedUsage(
      assemble,
      { input: estInput, output: estOutput },
      fitsHold,
      customerSnapshot,
      supplierSnapshot,
    );
    if (!fitted || (estimateOutput && estOutput > 0 && fitted.output_tokens === "0")) return null;
    candidate = fitted;
  } else if (!fitsHold(candidate)) return null;
  const built = build(candidate);
  if (!built) return null;
  return { usage: built, estimated: estimateInput || estimateOutput };
}
