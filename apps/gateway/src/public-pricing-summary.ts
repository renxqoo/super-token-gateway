import type { Dimension, Operation } from "@gateway/ai/values";
import {
  currencyDecimals as resolveCurrencyDecimals,
  deriveFormulaDisplayRates,
  evaluateCompiledSnapshotInternal,
  formatDecimalRational,
  multiplyRational,
  scaleAtomsToMajorRational,
  type CompiledRatingPlan,
  type CompiledSnapshot,
  type CurrencyDecimalsMap,
  type ExactRational,
  type SettlementCurrency,
} from "@gateway/kernel";
import { resolveCustomerPricingSnapshot } from "./pricing.ts";

export type PublicPricingSummary = {
  readonly currency: SettlementCurrency;
  readonly unit: "per_token";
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

function parseDisplayRational(raw: string): ExactRational {
  if (raw.includes("/")) {
    const [num, den] = raw.split("/");
    return { numerator: BigInt(num!), denominator: BigInt(den!) };
  }
  const dot = raw.indexOf(".");
  if (dot < 0) return { numerator: BigInt(raw), denominator: 1n };
  const frac = raw.slice(dot + 1);
  return {
    numerator: BigInt(`${raw.slice(0, dot)}${frac}`),
    denominator: 10n ** BigInt(frac.length),
  };
}

function scaleFormulaDisplayRate(compiled: CompiledSnapshot, raw: string | null): string | null {
  if (raw === null) return null;
  const parsed = parseDisplayRational(raw);
  const fx = compiled.snapshot.fx_rate;
  const eff = fx
    ? multiplyRational(parsed, {
        numerator: BigInt(fx.numerator),
        denominator: BigInt(fx.denominator),
      })
    : parsed;
  return formatDecimalRational(eff);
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
  if (compiled.card.formula !== null) {
    const baseDecimals = compiled.baseCurrencyDecimals;
    const baseline = compiled.baselineSupplier;
    const baseRates = deriveFormulaDisplayRates({
      formula: compiled.card.formula,
      runtimeContext: compiled.snapshot.formula_context,
      evaluateBaselineSupplier: baseline
        ? ({ usage }) => {
            const b = evaluateCompiledSnapshotInternal(baseline, usage, {
              collectBreakdown: false,
              requireRatedDimensions: false,
              skipRequiredTokenCheck: true,
            });
            const actualMajor = scaleAtomsToMajorRational(
              { numerator: b.total_atoms, denominator: 1n },
              compiled!.snapshot.base_currency,
              baseDecimals,
            );
            return {
              actualMajor,
              reserveMajor: actualMajor,
              actualAtomsInCustomerCurrency: b.total_atoms,
            };
          }
        : undefined,
    });
    return {
      currency: compiled.snapshot.currency,
      unit: "per_token",
      prompt: scaleFormulaDisplayRate(compiled, baseRates.prompt),
      completion: scaleFormulaDisplayRate(compiled, baseRates.completion),
      cached_input: null,
      cache_write: null,
      request: null,
      image: null,
      active_modifier_count: compiled.snapshot.applied_modifiers.length,
    };
  }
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
    unit: "per_token",
    prompt: formatDim("input_tokens"),
    completion: formatDim("output_tokens"),
    cached_input: formatDim("cached_input_tokens"),
    cache_write: formatDim("cache_write_tokens") ?? formatDim("cache_write_5m_tokens"),
    request: formatDim("requests"),
    image: formatDim("images"),
    active_modifier_count: compiled.snapshot.applied_modifiers.length,
  };
}
