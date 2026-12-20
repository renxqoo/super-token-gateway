import { GatewayError } from "@gateway/contracts";
import {
  calculateCompiledCostAtoms,
  getCompiledPricing,
  prepareFlatProviderUsage,
  evaluateSnapshotAtoms,
  resolveSnapshotCliffTier,
  hasCompleteSnapshotUsage,
  hasPricedTokenUsage,
  hasRequiredSnapshotTokenUsage,
  type Pricing,
  type PricingSnapshot,
} from "@gateway/kernel";
import {
  cacheWritePartitionMatches,
  hostedToolDimensions,
  isImageOperation,
  type HostedToolDimension,
  type Operation,
  type Usage,
} from "@gateway/ai/values";
import {
  rateCardFromPriceVersion,
  type InferenceAttemptDiagnostic,
  type PriceVersionRecord,
} from "@gateway/ledger";
import {
  estimateTokensFromPlaintext,
  estimateUncachedInput,
  retainInputEvidence,
  streamUsageForSettlement,
  type PlaintextStats,
} from "@gateway/ai";
import { observedPromptCacheTokens } from "./attempt/usage.ts";
import { cardPricesDimension } from "../pricing.ts";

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
  for (const dim of hostedToolDimensions) {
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
  return observed && usage && observed !== usage ? retainInputEvidence(observed, usage) : usage;
}

type HoldSide = {
  basis: PriceVersionRecord["basis"] | undefined;
  pricing: Pricing;
  snapshot: PricingSnapshot | undefined;
  held: bigint;
};

export function providerUsageAtoms(usage: Usage, pricing: Pricing, snapshot?: PricingSnapshot) {
  return snapshot ? evaluateSnapshotAtoms(snapshot, usage) : pricedSettlementCost(usage, pricing);
}

function usageFitsHolds(usage: Usage, holds: readonly HoldSide[]): boolean {
  try {
    for (const hold of holds) {
      if (hold.basis !== "PROVIDER_USAGE") continue;
      const atoms = providerUsageAtoms(usage, hold.pricing, hold.snapshot);
      if (atoms > hold.held) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function buildUsageForOperation(
  operation: Operation,
  customerPrice: PriceVersionRecord,
  supplierPrice: PriceVersionRecord,
  rawUsage: Usage | undefined,
  deliveredImages: number | undefined,
  authorizedImages: number | undefined,
  customerSnapshot: PricingSnapshot | undefined,
  supplierSnapshot: PricingSnapshot | undefined,
  authorizedHostedTools: ReadonlySet<HostedToolDimension> | null | undefined,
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
  if (isImageOperation(operation)) {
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
    if (quantity !== undefined) rawUsage = { ...rawUsage, images: quantity };
  }
  if (!rawUsage)
    return customerUsesProviderUsage || supplierUsesProviderUsage ? null : { requests: "1" };
  const usage =
    completeUnrequestedHostedToolUsage(rawUsage, {
      customerPrice,
      supplierPrice,
      customerSnapshot,
      supplierSnapshot,
      authorizedHostedTools: authorizedHostedTools ?? null,
    }) ?? rawUsage;
  for (const [price, snapshot] of [
    [customerPrice, customerSnapshot],
    [supplierPrice, supplierSnapshot],
  ] as const) {
    if ((snapshot?.basis ?? price.basis) !== "PROVIDER_USAGE") continue;
    if (
      snapshot
        ? !hasRequiredSnapshotTokenUsage(snapshot, usage)
        : !hasPricedTokenUsage(usage, price.rates)
    )
      return null;
  }
  return usage;
}

function missingAuthorizedToolUsage(
  usage: Usage | undefined,
  tools?: ReadonlySet<HostedToolDimension> | null,
): boolean {
  if (!tools) return false;
  for (const dimension of tools) if (usage?.[dimension] === undefined) return true;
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

function hasReportedMediaOutput(usage: Usage | undefined): boolean {
  return [
    usage?.audio_output_tokens,
    usage?.image_output_tokens,
    usage?.audio_ms,
    usage?.audio_seconds,
    usage?.images,
  ].some((count) => Number(count) > 0);
}

type EstimateTrace = NonNullable<InferenceAttemptDiagnostic["settlement_estimate"]>;
type EstimateMethod = NonNullable<EstimateTrace["input_tokens"]>["method"];

function reportEstimate(
  observe: ((trace: EstimateTrace) => void) | undefined,
  usage: Usage,
  inputMethod: EstimateMethod | undefined,
  initialInput: number,
  limitedInput: number,
  outputMethod: EstimateMethod | undefined,
  initialOutput: number,
  limitedOutput: number,
) {
  if (!observe) return;
  const trace: EstimateTrace = {};
  if (inputMethod && usage.input_tokens !== undefined)
    trace.input_tokens = {
      method: inputMethod,
      initial: initialInput,
      limited: limitedInput,
      fitted: usage.input_tokens,
    };
  if (outputMethod && usage.output_tokens !== undefined)
    trace.output_tokens = {
      method: outputMethod,
      initial: initialOutput,
      limited: limitedOutput,
      fitted: usage.output_tokens,
    };
  if (trace.input_tokens || trace.output_tokens) observe(trace);
}

export function buildModerationUsageFallback(
  observed: Usage | undefined,
  inputChars: number,
  outputChars: number,
  options: {
    onEstimate?: (trace: EstimateTrace) => void;
    preparedBody: string | Uint8Array;
    visibleInputTokens?: number;
    allowInputEstimation?: boolean;
    outputStats: PlaintextStats;
    customerPrice: PriceVersionRecord;
    supplierPrice: PriceVersionRecord;
    customerPricing: Pricing;
    supplierPricing: Pricing;
    customerSnapshot?: PricingSnapshot;
    supplierSnapshot?: PricingSnapshot;
    authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null;
    heldCustomerAtoms: bigint;
    heldSupplierAtoms: bigint;
  },
): Usage | null {
  const {
    outputStats,
    customerPrice,
    supplierPrice,
    customerPricing,
    supplierPricing,
    customerSnapshot,
    supplierSnapshot,
  } = options;
  observed = completeUnrequestedHostedToolUsage(observed, options);
  if (missingAuthorizedToolUsage(observed, options.authorizedHostedTools)) {
    return null;
  }
  const estimateInput =
    options.allowInputEstimation !== false && observed?.input_tokens === undefined;
  const inputFloor = estimateInput ? Number(estimateUncachedInput(observed, 0n)) : 0;
  const estimateOutput = observed?.output_tokens === undefined;
  if (estimateOutput && hasReportedMediaOutput(observed)) return null;
  const observedReasoning = estimateOutput ? Number(observed?.reasoning_tokens ?? "0") : 0;
  if (!Number.isSafeInteger(observedReasoning) || observedReasoning < 0) return null;
  let initialInput = 0;
  let initialOutput = 0;
  let estInput = 0;
  if (estimateInput) {
    const uncached = estimatedUncachedInput(estimateTextInput(options, inputChars), observed);
    if (uncached === undefined) return null;
    initialInput = uncached;
    const ceiling = minPositiveCeiling(
      customerPrice,
      supplierPrice,
      "input_tokens",
      customerSnapshot,
      supplierSnapshot,
    );
    estInput = ceiling === undefined ? uncached : Math.min(uncached, ceiling);
  }
  let estOutput = observedReasoning;
  if (estimateOutput) {
    const estimated =
      outputStats.chunks > 0
        ? estimateTokensFromPlaintext(outputStats.asciiChars, outputStats.nonAsciiChars)
        : Math.max(1, Math.ceil(outputChars / 4));
    estOutput = Math.max(estimated, observedReasoning);
    initialOutput = estOutput;
    const ceiling = minPositiveCeiling(
      customerPrice,
      supplierPrice,
      "output_tokens",
      customerSnapshot,
      supplierSnapshot,
    );
    if (ceiling !== undefined) estOutput = Math.min(estOutput, ceiling);
  }
  if (!Number.isSafeInteger(inputFloor) || estInput < inputFloor || estOutput < observedReasoning)
    return null;
  const assemble = (inTokens: number, outTokens: number): Usage => {
    const usage = {
      ...observed,
      ...(estimateInput ? { input_tokens: String(Math.max(inputFloor, inTokens)) } : {}),
      ...(estimateOutput ? { output_tokens: String(Math.max(observedReasoning, outTokens)) } : {}),
    };
    return observed ? retainInputEvidence(observed, usage) : usage;
  };
  const candidate = assemble(estInput, estOutput);
  if (
    !cacheWritePartitionMatches(
      candidate.cache_write_tokens,
      candidate.cache_write_5m_tokens,
      candidate.cache_write_1h_tokens,
      candidate.cache_write_12h_tokens,
    )
  ) {
    return null;
  }
  const customerBasis = customerSnapshot?.basis ?? customerPrice.basis;
  const supplierBasis = supplierSnapshot?.basis ?? supplierPrice.basis;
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
  if (!estimateInput && !estimateOutput) {
    if (
      customerSnapshot?.basis === "PROVIDER_USAGE" &&
      !hasCompleteSnapshotUsage(customerSnapshot, candidate)
    )
      return null;
    if (
      supplierSnapshot?.basis === "PROVIDER_USAGE" &&
      !hasCompleteSnapshotUsage(supplierSnapshot, candidate)
    )
      return null;
    return candidate;
  }
  const holds: HoldSide[] = [
    {
      basis: customerBasis,
      pricing: customerPricing,
      snapshot: customerSnapshot,
      held: options.heldCustomerAtoms,
    },
    {
      basis: supplierBasis,
      pricing: supplierPricing,
      snapshot: supplierSnapshot,
      held: options.heldSupplierAtoms,
    },
  ];
  const fitted = fitEstimatedUsage(
    assemble,
    { input: estInput, output: estOutput },
    (usage) => usageFitsHolds(usage, holds),
    customerSnapshot,
    supplierSnapshot,
  );
  if (fitted)
    reportEstimate(
      options.onEstimate,
      fitted,
      estimateInput
        ? options.visibleInputTokens === undefined
          ? "request_body"
          : "prepared_text"
        : undefined,
      initialInput,
      estInput,
      estimateOutput ? "plaintext" : undefined,
      initialOutput,
      estOutput,
    );
  return fitted;
}

function estimateTextInput(
  {
    preparedBody: body,
    visibleInputTokens,
  }: { preparedBody: string | Uint8Array; visibleInputTokens?: number },
  fallbackChars: number | undefined,
): number {
  if (visibleInputTokens !== undefined) return Math.max(1, visibleInputTokens);
  let asciiChars = 0;
  let nonAsciiChars = 0;
  if (typeof body === "string") {
    for (const character of body) {
      if (character.charCodeAt(0) <= 0x7f) asciiChars++;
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

function estimatedUncachedInput(total: number, observed: Usage | undefined): number | undefined {
  if (!Number.isSafeInteger(total) || total < 0) return;
  const cache = observedPromptCacheTokens(observed);
  if (cache === undefined || cache > BigInt(total)) return;
  const uncached = estimateUncachedInput(observed, BigInt(total) - cache);
  return uncached <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(uncached) : undefined;
}

export function buildEstimatedStreamUsage(input: {
  onEstimate?: (trace: EstimateTrace) => void;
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
  visibleInputTokens?: number;
  allowInputEstimation?: boolean;
  outputStats: PlaintextStats;
  tokenizerEstimate?: { input_tokens?: number; output_tokens?: number };
  streamCompleted: boolean;
  finalOutputUsage?: boolean;
  outputTokenFloor?: string | undefined;
  allowEstimation?: boolean;
  interruptedOutputLimit?: number;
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
    inputChars,
    outputStats,
    tokenizerEstimate,
    streamCompleted,
    finalOutputUsage = false,
    allowEstimation = true,
    heldCustomerAtoms,
    heldSupplierAtoms,
  } = input;
  const provisionalOutput =
    streamCompleted && !finalOutputUsage ? rawObservedUsage?.output_tokens : undefined;
  const observedUsage = completeUnrequestedHostedToolUsage(
    streamUsageForSettlement(rawObservedUsage, finalOutputUsage, streamCompleted),
    input,
  );
  if (missingAuthorizedToolUsage(observedUsage, authorizedHostedTools)) {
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

  const holds: HoldSide[] = [
    {
      basis: customerBasis,
      pricing: customerPricing,
      snapshot: customerSnapshot,
      held: heldCustomerAtoms,
    },
    {
      basis: supplierBasis,
      pricing: supplierPricing,
      snapshot: supplierSnapshot,
      held: heldSupplierAtoms,
    },
  ];
  const fitsHold = (usage: Usage): boolean => usageFitsHolds(usage, holds);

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

  const estimateInput =
    input.allowInputEstimation !== false && observedUsage?.input_tokens === undefined;
  const inputFloor = estimateInput ? Number(estimateUncachedInput(observedUsage, 0n)) : 0;
  const estimateOutput = observedUsage?.output_tokens === undefined;
  if (estimateOutput && hasReportedMediaOutput(observedUsage)) return null;
  if ((estimateInput || estimateOutput) && (!allowEstimation || outputStats.chunks === 0))
    return null;
  const outputFloor = estimateOutput
    ? Math.max(
        Number(observedUsage?.reasoning_tokens ?? "0"),
        Number(provisionalOutput ?? "0"),
        Number(input.outputTokenFloor ?? "0"),
      )
    : 0;
  if (!Number.isSafeInteger(outputFloor) || outputFloor < 0) return null;
  let estInput = 0;
  let inputMethod: EstimateMethod | undefined;
  if (estimateInput) {
    const measured = tokenizerEstimate?.input_tokens;
    const counted =
      measured !== undefined ? estimatedUncachedInput(measured, observedUsage) : undefined;
    const inputTokens =
      counted ?? estimatedUncachedInput(estimateTextInput(input, inputChars), observedUsage);
    inputMethod =
      counted !== undefined
        ? "tokenizer"
        : input.visibleInputTokens !== undefined
          ? "prepared_text"
          : "request_body";
    if (inputTokens === undefined) return null;
    estInput = inputTokens;
  }
  let estOutput = estimateOutput
    ? outputStats.chunks > 0
      ? (tokenizerEstimate?.output_tokens ??
        estimateTokensFromPlaintext(outputStats.asciiChars, outputStats.nonAsciiChars))
      : 0
    : 0;
  estOutput = Math.max(estOutput, outputFloor);
  const initialInput = estInput;
  const initialOutput = estOutput;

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
    if (!streamCompleted && input.interruptedOutputLimit !== undefined) {
      estOutput = Math.min(estOutput, input.interruptedOutputLimit);
    }
  }

  if (!Number.isSafeInteger(inputFloor) || estInput < inputFloor || estOutput < outputFloor)
    return null;
  const assemble = (inTokens: number, outTokens: number): Usage => {
    const usage = {
      ...observedUsage,
      ...(estimateInput ? { input_tokens: String(Math.max(inputFloor, inTokens)) } : {}),
      ...(estimateOutput ? { output_tokens: String(Math.max(outputFloor, outTokens)) } : {}),
    };
    return observedUsage ? retainInputEvidence(observedUsage, usage) : usage;
  };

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
  if (estimateInput || estimateOutput)
    reportEstimate(
      input.onEstimate,
      built,
      inputMethod,
      initialInput,
      estInput,
      estimateOutput
        ? tokenizerEstimate?.output_tokens !== undefined
          ? "tokenizer"
          : "plaintext"
        : undefined,
      initialOutput,
      estOutput,
    );
  return { usage: built, estimated: estimateInput || estimateOutput };
}
