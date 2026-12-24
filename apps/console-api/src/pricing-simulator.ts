import type { Dimension, Operation, Usage } from "@gateway/ai/values";
import {
  GatewayError,
  type SimulatePricingInput,
  type SimulatePricingResponse,
} from "@gateway/contracts";
import {
  compileSnapshot,
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  DomainError,
  evaluateCompiledSnapshotInternal,
  evaluateMargin,
  findActiveFx,
  quoteCompiledSnapshotReservation,
  reduceRational,
  resolvePricingSnapshot,
  resolvePricingSnapshotForCard,
  type CompiledRatingPlan,
  type CompiledSnapshot,
  type CurrencyCode,
  type CurrencyDecimalsMap,
  type MarginEvaluation,
  type MarginPolicy,
  type RateCard,
  type SnapshotReservationMeasurement,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { loadCompiledConsolePricing } from "./pricing-compiler.ts";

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

function resolveNativeSupplierCurrency(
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

function normalizeUsageForSnapshot(compiled: CompiledSnapshot, usage: Usage): Usage {
  const { card } = compiled;
  const hasSplitCacheWrites =
    card.activeDimensions.includes("cache_write_5m_tokens") ||
    card.activeDimensions.includes("cache_write_1h_tokens");
  const hasAggregateCacheWrite = card.activeDimensions.includes("cache_write_tokens");
  const hasReasoningRate =
    card.reasoningRate !== null ||
    (card.cliff?.tiers.some((tier) => tier.reasoningRate !== null) ?? false);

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
    normalized = { ...normalized, cache_write_tokens: total.toString() };
  }
  if (
    hasReasoningRate &&
    normalized.output_tokens !== undefined &&
    normalized.reasoning_tokens === undefined
  ) {
    normalized = { ...normalized, reasoning_tokens: "0" };
  }
  return normalized;
}

function applyCostMultiplierBps(atoms: bigint, costMultiplierBps: number): bigint {
  if (atoms <= 0n || costMultiplierBps === 10_000) return atoms;
  if (costMultiplierBps <= 0) return 0n;
  return (atoms * BigInt(costMultiplierBps) + 9_999n) / 10_000n;
}

function computeSupplierUsdAtoms(input: {
  readonly plan: CompiledRatingPlan;
  readonly supplierCurrency: CurrencyCode;
  readonly supplierAtoms: bigint;
  readonly ratedAtMs: number;
  readonly currencyDecimals: CurrencyDecimalsMap;
}): bigint | null {
  if (input.supplierCurrency === "USD") return input.supplierAtoms;
  const fx = findActiveFx(input.plan, input.supplierCurrency, "USD", input.ratedAtMs);
  if (!fx) return null;
  return convertAtomsWithFx({
    atoms: input.supplierAtoms,
    rateNumerator: fx.rate.numerator,
    rateDenominator: fx.rate.denominator,
    baseDecimals: resolveCurrencyDecimals(input.supplierCurrency, input.currencyDecimals),
    quoteDecimals: resolveCurrencyDecimals("USD", input.currencyDecimals),
    rounding: "ceil",
  });
}

function buildSimulatedSideResult(input: {
  readonly compiled: CompiledSnapshot;
  readonly usage: Usage;
  readonly inputCharacters?: string | undefined;
  readonly requestMetrics?: Readonly<Record<string, string>> | undefined;
  readonly customMetrics?: Readonly<Record<string, string>> | undefined;
  readonly attrs?: SimulatePricingInput["attrs"] | undefined;
  readonly modifierNamesById: ReadonlyMap<string, string>;
  readonly costMultiplierBps?: number | undefined;
  readonly reservationMeasurement?: SnapshotReservationMeasurement | undefined;
  readonly reservationOutputBound?: number | "zero" | undefined;
}): SimulatePricingResponse["customer"] {
  const normalizedUsage = normalizeUsageForSnapshot(input.compiled, input.usage);
  const breakdown = evaluateCompiledSnapshotInternal(input.compiled, normalizedUsage, {
    inputCharacters: input.inputCharacters,
    requestMetrics: input.requestMetrics,
    customMetrics: input.customMetrics,
    attrs: input.attrs,
    estimatedInputTokens: input.reservationMeasurement?.estimatedInputTokens,
    outputBound: input.reservationOutputBound === "zero" ? 0 : input.reservationOutputBound,
    collectBreakdown: true,
    requireRatedDimensions: false,
  });
  const totalAtoms =
    input.costMultiplierBps !== undefined && input.costMultiplierBps !== 10_000
      ? applyCostMultiplierBps(breakdown.total_atoms, input.costMultiplierBps)
      : breakdown.total_atoms;

  let reservationAtoms: string | undefined;
  if (input.reservationMeasurement !== undefined && input.reservationOutputBound !== undefined) {
    try {
      reservationAtoms = quoteCompiledSnapshotReservation(
        input.compiled,
        input.reservationMeasurement,
        input.reservationOutputBound,
      ).amount_atoms;
    } catch {
      reservationAtoms = undefined;
    }
  }

  const snap = input.compiled.snapshot;
  const combinedNum = BigInt(snap.combined_multiplier.numerator);
  const combinedDen = BigInt(snap.combined_multiplier.denominator);
  const hasBpsScale = input.costMultiplierBps !== undefined && input.costMultiplierBps !== 10_000;
  const effectiveNum = hasBpsScale
    ? combinedNum * BigInt(Math.max(0, input.costMultiplierBps!))
    : combinedNum;
  const effectiveDen = hasBpsScale ? combinedDen * 10_000n : combinedDen;
  const scaledComponents = breakdown.components.map((comp) => {
    if (effectiveNum === effectiveDen) return comp;
    const scaled = reduceRational(
      BigInt(comp.numerator) * effectiveNum,
      BigInt(comp.denominator) * effectiveDen,
    );
    return {
      ...comp,
      numerator: scaled.numerator.toString(),
      denominator: scaled.denominator.toString(),
    };
  });
  return {
    currency: snap.currency,
    base_currency: snap.base_currency,
    rate_card_id: snap.rate_card_id,
    matched_matrix_index: snap.matched_matrix_index,
    matched_cliff_tier_index: breakdown.matched_cliff_tier_index,
    fx_version_id: snap.fx_version_id,
    fx_rate: snap.fx_rate,
    atom_fx_rate: snap.atom_fx_rate ?? null,
    combined_multiplier: snap.combined_multiplier,
    applied_modifiers: snap.applied_modifiers.map((mod) => ({
      id: mod.id,
      ...(input.modifierNamesById.has(mod.id) ? { name: input.modifierNamesById.get(mod.id) } : {}),
      layer: mod.layer,
      kind: mod.kind,
      stacking: mod.stacking,
      ...(mod.multiplier ? { multiplier: mod.multiplier } : {}),
      ...(mod.rate_card_id ? { rate_card_id: mod.rate_card_id } : {}),
    })),
    components: scaledComponents,
    raw_atoms: breakdown.raw_atoms.toString(),
    clamped_by: breakdown.clamped_by,
    total_atoms: totalAtoms.toString(),
    ...(reservationAtoms !== undefined ? { reservation_atoms: reservationAtoms } : {}),
  };
}

export async function simulatePricing(
  db: SQL,
  input: SimulatePricingInput,
): Promise<SimulatePricingResponse> {
  const ratedAtIso = input.rated_at ?? new Date().toISOString();
  const ratedAtMs = Date.parse(ratedAtIso);

  const [compiled, [orgRow], routeChannelRow] = await Promise.all([
    loadCompiledConsolePricing(db, ratedAtIso),
    input.organization_id
      ? db<{ customer_group_id: string | null }[]>`
          SELECT customer_group_id
          FROM public.organizations
          WHERE id = ${input.organization_id}::uuid
        `
      : Promise.resolve([]),
    input.route_id
      ? db<{ channel_id: string; cost_multiplier_bps: number }[]>`
          SELECT mr.channel_id, ch.cost_multiplier_bps
          FROM public.model_routes mr
          JOIN public.channels ch ON ch.id = mr.channel_id
          WHERE mr.id = ${input.route_id}::uuid
        `
      : input.channel_id
        ? db<{ channel_id: string; cost_multiplier_bps: number }[]>`
            SELECT id AS channel_id, cost_multiplier_bps
            FROM public.channels
            WHERE id = ${input.channel_id}::uuid
          `
        : Promise.resolve([]),
  ]);

  if (!Object.hasOwn(compiled.currencyDecimals, input.currency)) {
    throw new GatewayError(404, "currency_not_found", `Currency not found: ${input.currency}`);
  }

  const effectiveCustomerGroupId =
    input.customer_group_id ?? orgRow?.customer_group_id ?? undefined;
  const effectiveChannelId = routeChannelRow[0]?.channel_id ?? input.channel_id;
  const costMultiplierBps = routeChannelRow[0]?.cost_multiplier_bps ?? 10_000;

  let customerCompiled: CompiledSnapshot;
  try {
    const customerSnap = resolvePricingSnapshot(compiled.pricingPlan, {
      side: "CUSTOMER",
      model: input.model,
      operation: input.operation,
      currency: input.currency,
      rated_at: ratedAtIso,
      execution_mode: input.execution_mode,
      ...(input.organization_id ? { billing_account_id: input.organization_id } : {}),
      ...(effectiveCustomerGroupId ? { customer_group_id: effectiveCustomerGroupId } : {}),
      ...(input.service_tier ? { service_tier: input.service_tier } : {}),
      ...(input.region ? { region: input.region } : {}),
      ...(input.attrs ? { attrs: input.attrs } : {}),
    });
    customerCompiled = compileSnapshot(customerSnap);
  } catch (error) {
    if (error instanceof DomainError) {
      if (error.code === "tariff_unavailable") {
        throw new GatewayError(404, "tariff_unavailable", error.message);
      }
      if (error.code === "ambiguous_pricing") {
        throw new GatewayError(409, "ambiguous_pricing", error.message);
      }
      throw new GatewayError(400, error.code, error.message);
    }
    throw error;
  }

  const durationSeconds: Partial<Record<"audio_seconds" | "video_seconds", string>> | undefined =
    input.duration_seconds
      ? {
          ...(input.duration_seconds.audio_seconds !== undefined
            ? { audio_seconds: input.duration_seconds.audio_seconds }
            : {}),
          ...(input.duration_seconds.video_seconds !== undefined
            ? { video_seconds: input.duration_seconds.video_seconds }
            : {}),
        }
      : undefined;
  const reservationMeasurement: SnapshotReservationMeasurement = {
    inputCharacters: input.input_characters ?? input.usage.characters,
    estimatedInputTokens:
      input.estimated_input_tokens ??
      (input.usage.input_tokens !== undefined ? Number(input.usage.input_tokens) : undefined),
    images:
      input.images ?? (input.usage.images !== undefined ? Number(input.usage.images) : undefined),
    pages: input.pages ?? (input.usage.pages !== undefined ? Number(input.usage.pages) : undefined),
    searchUnits:
      input.search_units ??
      (input.usage.search_units !== undefined ? Number(input.usage.search_units) : undefined),
    durationSeconds,
    ...(input.request_metrics ? { requestMetrics: input.request_metrics } : {}),
    ...(input.custom_metrics ? { customMetrics: input.custom_metrics } : {}),
    ...(input.attrs ? { attrs: input.attrs } : {}),
  };
  const rawOutBound =
    input.output_bound ??
    (input.usage.output_tokens !== undefined ? Number(input.usage.output_tokens) : 0);
  const reservationOutputBound: number | "zero" = rawOutBound <= 0 ? "zero" : rawOutBound;

  let customerResult: SimulatePricingResponse["customer"];
  try {
    customerResult = buildSimulatedSideResult({
      compiled: customerCompiled,
      usage: input.usage,
      inputCharacters: input.input_characters,
      requestMetrics: input.request_metrics,
      customMetrics: input.custom_metrics,
      attrs: input.attrs,
      modifierNamesById: compiled.modifierNamesById,
      reservationMeasurement,
      reservationOutputBound,
    });
  } catch (error) {
    if (error instanceof DomainError) {
      throw new GatewayError(400, error.code, error.message);
    }
    throw error;
  }

  let supplierCompiled: CompiledSnapshot | null = null;
  const nativeSupplierCurrency = resolveNativeSupplierCurrency(
    compiled.pricingPlan,
    input.model,
    input.operation,
    effectiveChannelId,
  );
  try {
    const supplierSnap = resolvePricingSnapshot(compiled.pricingPlan, {
      side: "SUPPLIER",
      model: input.model,
      operation: input.operation,
      currency: nativeSupplierCurrency,
      rated_at: ratedAtIso,
      execution_mode: input.execution_mode,
      ...(effectiveChannelId ? { channel_id: effectiveChannelId } : {}),
      ...(input.service_tier ? { service_tier: input.service_tier } : {}),
      ...(input.region ? { region: input.region } : {}),
      ...(input.attrs ? { attrs: input.attrs } : {}),
    });
    supplierCompiled = compileSnapshot(supplierSnap);
  } catch (error) {
    if (!(error instanceof DomainError && error.code === "tariff_unavailable")) {
      if (error instanceof DomainError) {
        throw new GatewayError(
          error.code === "ambiguous_pricing" ? 409 : 400,
          error.code,
          error.message,
        );
      }
      throw error;
    }
  }

  let supplierResult: SimulatePricingResponse["supplier"] = null;
  let marginResult: SimulatePricingResponse["margin"] = null;
  if (supplierCompiled) {
    supplierResult = buildSimulatedSideResult({
      compiled: supplierCompiled,
      usage: input.usage,
      inputCharacters: input.input_characters,
      modifierNamesById: compiled.modifierNamesById,
      costMultiplierBps,
    });
    const supplierCurrency = supplierResult.currency;
    const customerCurrency = customerResult.currency;
    const supplierAtoms = BigInt(supplierResult.total_atoms);
    const customerAtoms = BigInt(customerResult.total_atoms);
    const supplierToCustomerFx =
      supplierCurrency === customerCurrency
        ? null
        : (findActiveFx(compiled.pricingPlan, supplierCurrency, customerCurrency, ratedAtMs)?.raw
            .rate ?? null);
    const policy: MarginPolicy | undefined = input.margin_policy
      ? {
          ...(input.margin_policy.allow_negative_margin !== undefined
            ? { allow_negative_margin: input.margin_policy.allow_negative_margin }
            : {}),
          ...(input.margin_policy.min_margin_bps !== undefined
            ? { min_margin_bps: BigInt(input.margin_policy.min_margin_bps) }
            : {}),
          ...(input.margin_policy.max_loss_atoms !== undefined
            ? { max_loss_atoms: BigInt(input.margin_policy.max_loss_atoms) }
            : {}),
        }
      : undefined;

    const evaluated = evaluateMargin({
      customerCurrency,
      customerAtoms,
      supplierCurrency,
      supplierAtoms,
      supplierToCustomerFx,
      decimalsMap: compiled.currencyDecimals,
      ...(policy ? { policy } : {}),
    });
    const supplierUsdAtoms = computeSupplierUsdAtoms({
      plan: compiled.pricingPlan,
      supplierCurrency,
      supplierAtoms,
      ratedAtMs,
      currencyDecimals: compiled.currencyDecimals,
    });
    marginResult = {
      comparable: evaluated.comparable,
      customer_currency: evaluated.customer_currency,
      supplier_currency: evaluated.supplier_currency,
      customer_atoms: evaluated.customer_atoms.toString(),
      supplier_atoms: evaluated.supplier_atoms.toString(),
      normalized_supplier_atoms:
        evaluated.normalized_supplier_atoms !== null
          ? evaluated.normalized_supplier_atoms.toString()
          : null,
      supplier_usd_atoms: supplierUsdAtoms !== null ? supplierUsdAtoms.toString() : null,
      gross_margin_atoms:
        evaluated.gross_margin_atoms !== null ? evaluated.gross_margin_atoms.toString() : null,
      margin_bps: evaluated.margin_bps !== null ? evaluated.margin_bps.toString() : null,
      is_negative_margin: evaluated.is_negative_margin,
      allowed: evaluated.allowed,
      reason: evaluated.reason,
    };
  }

  return {
    rated_at: ratedAtIso,
    customer: customerResult,
    supplier: supplierResult,
    margin: marginResult,
  };
}

function inferProbeOperation(card: RateCard): Operation {
  if (card.operation && card.operation !== "*") return card.operation;
  const dims = new Set<string>(Object.keys(card.rates));
  if (card.matrix) {
    for (const entry of card.matrix) {
      for (const dim of Object.keys(entry.rates)) dims.add(dim);
    }
  }
  if (dims.has("images")) return "images";
  if (dims.has("video_seconds") || dims.has("video_ms")) return "videos";
  if (dims.has("characters") || dims.has("audio_seconds") || dims.has("audio_ms")) return "speech";
  if (dims.has("search_units")) return "rerank";
  return "chat";
}

function buildMarginProbeUsage(
  customerCompiled: CompiledSnapshot,
  supplierCompiled: CompiledSnapshot,
): { usage: Usage; inputCharacters?: string } {
  if (
    customerCompiled.snapshot.basis === "REQUEST_COMPLETION" ||
    supplierCompiled.snapshot.basis === "REQUEST_COMPLETION"
  ) {
    return { usage: { requests: "1" } };
  }
  if (
    customerCompiled.snapshot.basis === "INPUT_CHARACTERS" ||
    supplierCompiled.snapshot.basis === "INPUT_CHARACTERS"
  ) {
    return { usage: { characters: "10000" }, inputCharacters: "10000" };
  }
  const dims = new Set<Dimension>([
    ...customerCompiled.card.activeDimensions,
    ...supplierCompiled.card.activeDimensions,
  ]);
  const usage: Usage = {};
  for (const dim of dims) {
    switch (dim) {
      case "input_tokens":
        usage.input_tokens = "100000";
        break;
      case "cached_input_tokens":
        usage.cached_input_tokens = "50000";
        break;
      case "output_tokens":
        usage.output_tokens = "25000";
        break;
      case "images":
        usage.images = "1";
        break;
      case "video_seconds":
        usage.video_seconds = "10";
        break;
      case "audio_seconds":
        usage.audio_seconds = "60";
        break;
      case "audio_ms":
      case "video_ms":
      case "music_ms":
        usage[dim] = "60000";
        break;
      case "characters":
        usage.characters = "10000";
        break;
      case "requests":
        usage.requests = "1";
        break;
      default:
        usage[dim] = "1000";
        break;
    }
  }
  if (Object.keys(usage).length === 0) {
    usage.input_tokens = "100000";
    usage.output_tokens = "25000";
  }
  return { usage };
}

export async function evaluateCandidateCustomerMargin(
  db: SQL,
  input: {
    readonly candidateCard: RateCard;
    readonly modelPublicId: string;
    readonly effectiveFromIso: string;
  },
): Promise<{ evaluation: MarginEvaluation; supplierUsdAtoms: bigint | null } | null> {
  const compiled = await loadCompiledConsolePricing(db, input.effectiveFromIso);
  const ratedAtMs = Date.parse(input.effectiveFromIso);
  const testOp = inferProbeOperation(input.candidateCard);
  const sampleAttrs = input.candidateCard.matrix?.[0]?.match;

  const nativeSupplierCurrency = resolveNativeSupplierCurrency(
    compiled.pricingPlan,
    input.modelPublicId,
    testOp,
  );
  let supplierCompiled: CompiledSnapshot;
  try {
    const supplierSnap = resolvePricingSnapshot(compiled.pricingPlan, {
      side: "SUPPLIER",
      model: input.modelPublicId,
      operation: testOp,
      currency: nativeSupplierCurrency,
      rated_at: input.effectiveFromIso,
      ...(sampleAttrs ? { attrs: sampleAttrs } : {}),
    });
    supplierCompiled = compileSnapshot(supplierSnap);
  } catch (error) {
    if (error instanceof DomainError && error.code === "tariff_unavailable") return null;
    throw error;
  }

  let customerCompiled: CompiledSnapshot;
  try {
    const customerSnap = resolvePricingSnapshotForCard(compiled.pricingPlan, input.candidateCard, {
      side: "CUSTOMER",
      model: input.modelPublicId,
      operation: testOp,
      currency: input.candidateCard.currency,
      rated_at: input.effectiveFromIso,
      ...(sampleAttrs ? { attrs: sampleAttrs } : {}),
    });
    customerCompiled = compileSnapshot(customerSnap);
  } catch (error) {
    if (error instanceof DomainError && error.code === "tariff_unavailable") return null;
    throw error;
  }

  const probe = buildMarginProbeUsage(customerCompiled, supplierCompiled);
  const custEval = evaluateCompiledSnapshotInternal(
    customerCompiled,
    normalizeUsageForSnapshot(customerCompiled, probe.usage),
    {
      inputCharacters: probe.inputCharacters,
      collectBreakdown: false,
      requireRatedDimensions: false,
      skipRequiredTokenCheck: true,
    },
  );
  const supEval = evaluateCompiledSnapshotInternal(
    supplierCompiled,
    normalizeUsageForSnapshot(supplierCompiled, probe.usage),
    {
      inputCharacters: probe.inputCharacters,
      collectBreakdown: false,
      requireRatedDimensions: false,
      skipRequiredTokenCheck: true,
    },
  );

  const supplierCurrency = supplierCompiled.snapshot.currency;
  const customerCurrency = customerCompiled.snapshot.currency;
  const supplierToCustomerFx =
    supplierCurrency === customerCurrency
      ? null
      : (findActiveFx(compiled.pricingPlan, supplierCurrency, customerCurrency, ratedAtMs)?.raw
          .rate ?? null);

  const evaluation = evaluateMargin({
    customerCurrency,
    customerAtoms: custEval.total_atoms,
    supplierCurrency,
    supplierAtoms: supEval.total_atoms,
    supplierToCustomerFx,
    decimalsMap: compiled.currencyDecimals,
    policy: { allow_negative_margin: false },
  });
  const supplierUsdAtoms = computeSupplierUsdAtoms({
    plan: compiled.pricingPlan,
    supplierCurrency,
    supplierAtoms: supEval.total_atoms,
    ratedAtMs,
    currencyDecimals: compiled.currencyDecimals,
  });
  return { evaluation, supplierUsdAtoms };
}
