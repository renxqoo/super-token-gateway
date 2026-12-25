import type { Dimension } from "@gateway/ai/values";
import {
  DEFAULT_CURRENCY_DECIMALS,
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  isCurrencyCode,
  type CurrencyCode,
  type CurrencyDecimalsMap,
} from "../money.ts";
import { parseJsonField } from "./hydration.ts";
import {
  UNIT_RATIONAL,
  formatDecimalRational,
  multiplyRational,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  reduceRational,
} from "./rational.ts";
import type { ExactRational, PricingSpec, Rational } from "./types.ts";

export type ActiveFxRateEntry = {
  readonly base_currency: string;
  readonly quote_currency: string;
  readonly rate_numerator: string;
  readonly rate_denominator: string;
};

export type ResolveFxRateFromRowsInput = {
  readonly fromCurrency: CurrencyCode;
  readonly toCurrency: CurrencyCode;
  readonly fxRows: readonly ActiveFxRateEntry[];
  readonly allowInverse?: boolean | undefined;
  readonly pivotCurrency?: CurrencyCode | null | undefined;
  readonly pointsPerUsdFallback?: bigint | undefined;
};

export type ConvertAtomsByActiveFxInput = {
  readonly atoms: bigint;
  readonly fromCurrency: CurrencyCode;
  readonly toCurrency: CurrencyCode;
  readonly fxRows: readonly ActiveFxRateEntry[];
  readonly decimalsMap?: CurrencyDecimalsMap | undefined;
  readonly allowInverse?: boolean | undefined;
  readonly pivotCurrency?: CurrencyCode | null | undefined;
  readonly rounding: "floor" | "ceil";
  readonly pointsPerUsdFallback?: bigint | undefined;
};

export type ConvertSignedAtomsByActiveFxInput = Omit<ConvertAtomsByActiveFxInput, "rounding"> & {
  readonly rounding?: "floor" | "ceil" | undefined;
};

export type LegacyModelPricingRates = {
  input?: string | undefined;
  output?: string | undefined;
  cache_read?: string | undefined;
  cache_write_5m?: string | undefined;
  cache_write_1h?: string | undefined;
  image?: string | undefined;
  reasoning?: string | undefined;
};

const POS_INT_RE = /^[1-9][0-9]*$/;

function parsePositiveRowRate(row: ActiveFxRateEntry): ExactRational | null {
  if (!POS_INT_RE.test(row.rate_numerator) || !POS_INT_RE.test(row.rate_denominator)) {
    return null;
  }
  return reduceRational(BigInt(row.rate_numerator), BigInt(row.rate_denominator));
}

function tryResolveDecimals(
  currency: CurrencyCode,
  decimalsMap?: CurrencyDecimalsMap,
): number | null {
  if (!isCurrencyCode(currency)) return null;
  const known =
    (decimalsMap !== undefined && Object.hasOwn(decimalsMap, currency)) ||
    Object.hasOwn(DEFAULT_CURRENCY_DECIMALS, currency);
  if (!known) return null;
  try {
    return resolveCurrencyDecimals(currency, decimalsMap);
  } catch {
    return null;
  }
}

function findSingleHopRate(
  base: CurrencyCode,
  quote: CurrencyCode,
  fxRows: readonly ActiveFxRateEntry[],
  allowInverse: boolean,
  pointsPerUsdFallback: bigint | undefined,
): ExactRational | null {
  for (let i = 0; i < fxRows.length; i++) {
    const row = fxRows[i]!;
    if (row.base_currency === base && row.quote_currency === quote) {
      const rate = parsePositiveRowRate(row);
      if (rate) return rate;
    }
  }
  if (allowInverse) {
    for (let i = 0; i < fxRows.length; i++) {
      const row = fxRows[i]!;
      if (row.base_currency === quote && row.quote_currency === base) {
        const rate = parsePositiveRowRate(row);
        if (rate) return reduceRational(rate.denominator, rate.numerator);
      }
    }
  }
  if (pointsPerUsdFallback !== undefined && pointsPerUsdFallback > 0n) {
    if (base === "USD" && quote === "POINTS") {
      return { numerator: pointsPerUsdFallback, denominator: 1n };
    }
    if (base === "POINTS" && quote === "USD") {
      return { numerator: 1n, denominator: pointsPerUsdFallback };
    }
  }
  return null;
}

export function resolveFxRateFromRows(input: ResolveFxRateFromRowsInput): ExactRational | null {
  const { fromCurrency, toCurrency, fxRows, pointsPerUsdFallback } = input;
  if (fromCurrency === toCurrency) return UNIT_RATIONAL;
  const allowInverse = input.allowInverse ?? true;
  const direct = findSingleHopRate(
    fromCurrency,
    toCurrency,
    fxRows,
    allowInverse,
    pointsPerUsdFallback,
  );
  if (direct) return direct;

  const pivot = input.pivotCurrency === undefined ? "USD" : input.pivotCurrency;
  if (pivot !== null && fromCurrency !== pivot && toCurrency !== pivot) {
    const toPivot = findSingleHopRate(
      fromCurrency,
      pivot,
      fxRows,
      allowInverse,
      pointsPerUsdFallback,
    );
    if (!toPivot) return null;
    const fromPivot = findSingleHopRate(
      pivot,
      toCurrency,
      fxRows,
      allowInverse,
      pointsPerUsdFallback,
    );
    if (!fromPivot) return null;
    return multiplyRational(toPivot, fromPivot);
  }
  return null;
}

export function convertAtomsByActiveFx(input: ConvertAtomsByActiveFxInput): bigint | null {
  if (input.atoms < 0n) {
    throw new RangeError("atoms must be nonnegative");
  }
  if (input.fromCurrency === input.toCurrency) return input.atoms;
  if (input.atoms === 0n) return 0n;

  const baseDecimals = tryResolveDecimals(input.fromCurrency, input.decimalsMap);
  const quoteDecimals = tryResolveDecimals(input.toCurrency, input.decimalsMap);
  if (baseDecimals === null || quoteDecimals === null) return null;

  const rate = resolveFxRateFromRows({
    fromCurrency: input.fromCurrency,
    toCurrency: input.toCurrency,
    fxRows: input.fxRows,
    allowInverse: input.allowInverse,
    pivotCurrency: input.pivotCurrency,
    pointsPerUsdFallback: input.pointsPerUsdFallback,
  });
  if (!rate) return null;

  return convertAtomsWithFx({
    atoms: input.atoms,
    rateNumerator: rate.numerator,
    rateDenominator: rate.denominator,
    baseDecimals,
    quoteDecimals,
    rounding: input.rounding,
  });
}

export function convertSignedAtomsByActiveFx(
  input: ConvertSignedAtomsByActiveFxInput,
): bigint | null {
  if (input.atoms === 0n) return 0n;
  if (input.fromCurrency === input.toCurrency) return input.atoms;
  const sign = input.atoms < 0n ? -1n : 1n;
  const absAtoms = input.atoms < 0n ? -input.atoms : input.atoms;
  const converted = convertAtomsByActiveFx({
    atoms: absAtoms,
    fromCurrency: input.fromCurrency,
    toCurrency: input.toCurrency,
    fxRows: input.fxRows,
    decimalsMap: input.decimalsMap,
    allowInverse: input.allowInverse,
    pivotCurrency: input.pivotCurrency,
    rounding: input.rounding ?? "floor",
    pointsPerUsdFallback: input.pointsPerUsdFallback,
  });
  return converted === null ? null : sign * converted;
}

export function convertLegacyRatesToPriceVersionPayload(
  rates: LegacyModelPricingRates,
  currency: CurrencyCode,
  decimalsMap?: CurrencyDecimalsMap,
): {
  rates: Partial<Record<Dimension, Rational>>;
  ceilings: Partial<Record<Dimension, string>>;
  pricingSpec: PricingSpec;
} {
  const dimRates: Partial<Record<Dimension, Rational>> = {};
  const ceilings: Partial<Record<Dimension, string>> = {};
  const pricingSpec: PricingSpec = {};

  if (rates.input !== undefined) {
    dimRates.input_tokens = perMillionRateToAtomRational(rates.input, currency, decimalsMap);
  }
  if (rates.output !== undefined) {
    dimRates.output_tokens = perMillionRateToAtomRational(rates.output, currency, decimalsMap);
  }
  if (rates.cache_read !== undefined) {
    dimRates.cached_input_tokens = perMillionRateToAtomRational(
      rates.cache_read,
      currency,
      decimalsMap,
    );
  }
  if (rates.cache_write_5m !== undefined) {
    dimRates.cache_write_5m_tokens = perMillionRateToAtomRational(
      rates.cache_write_5m,
      currency,
      decimalsMap,
    );
  }
  if (rates.cache_write_1h !== undefined) {
    dimRates.cache_write_1h_tokens = perMillionRateToAtomRational(
      rates.cache_write_1h,
      currency,
      decimalsMap,
    );
  }
  if (rates.image !== undefined) {
    dimRates.images = perUnitRateToAtomRational(rates.image, currency, decimalsMap);
  }
  if (rates.reasoning !== undefined) {
    pricingSpec.reasoning_rate = perMillionRateToAtomRational(
      rates.reasoning,
      currency,
      decimalsMap,
    );
  }
  return { rates: dimRates, ceilings, pricingSpec };
}

export function atomRationalToDisplayRateString(
  rate: Rational | undefined,
  options: {
    readonly currency: CurrencyCode;
    readonly perMillion: boolean;
    readonly decimalsMap?: CurrencyDecimalsMap | undefined;
    readonly fxAtomRate?: { readonly numerator: bigint; readonly denominator: bigint } | undefined;
  },
): string | undefined {
  if (!rate) return undefined;
  const decimals = resolveCurrencyDecimals(options.currency, options.decimalsMap);
  const scale = 10n ** BigInt(decimals);
  let num = BigInt(rate.numerator) * (options.perMillion ? 1_000_000n : 1n);
  let den = BigInt(rate.denominator) * scale;
  if (options.fxAtomRate) {
    num *= options.fxAtomRate.numerator;
    den *= options.fxAtomRate.denominator;
  }
  return formatDecimalRational(reduceRational(num, den));
}

export function extractLegacyRatesFromPriceVersion(
  rawRates: Partial<Record<Dimension, Rational>> | string | null,
  rawSpec: PricingSpec | string | null,
  currency: CurrencyCode,
  decimalsMap?: CurrencyDecimalsMap,
): LegacyModelPricingRates | null {
  const rates = parseJsonField<Partial<Record<Dimension, Rational>> | null>(rawRates, null);
  const spec = parseJsonField<PricingSpec | null>(rawSpec, null);
  if (!rates && !spec) return null;
  const out: LegacyModelPricingRates = {};
  const fmt = (r: Rational | undefined, perMillion: boolean) =>
    atomRationalToDisplayRateString(r, { currency, perMillion, decimalsMap });
  const input = fmt(rates?.input_tokens, true);
  const output = fmt(rates?.output_tokens, true);
  const cacheRead = fmt(rates?.cached_input_tokens, true);
  const cacheWrite5m = fmt(rates?.cache_write_5m_tokens, true);
  const cacheWrite1h = fmt(rates?.cache_write_1h_tokens, true);
  const image = fmt(rates?.images, false);
  const reasoning = fmt(spec?.reasoning_rate, true);
  if (input !== undefined) out.input = input;
  if (output !== undefined) out.output = output;
  if (cacheRead !== undefined) out.cache_read = cacheRead;
  if (cacheWrite5m !== undefined) out.cache_write_5m = cacheWrite5m;
  if (cacheWrite1h !== undefined) out.cache_write_1h = cacheWrite1h;
  if (image !== undefined) out.image = image;
  if (reasoning !== undefined) out.reasoning = reasoning;
  return Object.keys(out).length > 0 ? out : null;
}
