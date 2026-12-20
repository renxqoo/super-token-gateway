import { DomainError } from "./errors.ts";
import { calculateCompiledCostAtoms, compilePricing } from "./cost.ts";
import type { BillingQuote, Pricing } from "./values.ts";
import {
  dimensions,
  hostedToolDimensions,
  type HostedToolDimension,
  type Usage,
} from "@gateway/ai/values";
import { compareRational, parseRational, ZERO_RATIONAL } from "./pricing/rational.ts";
import type { ExactRational } from "./pricing/types.ts";
export interface ReservationPrice {
  provider_id: string;
  id: string;
  currency: string;
  rates: Pricing["rates"];
  ceilings: Usage;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
}

export function flatPriceTerms(price: Pick<ReservationPrice, "basis" | "rates" | "ceilings">) {
  const rates: Pricing["rates"] = {};
  const ceilings: Usage = {};
  for (const dim of dimensions) {
    if (
      price.basis !== "PROVIDER_USAGE" &&
      dim !== "requests" &&
      !(price.basis === "INPUT_CHARACTERS" && dim === "characters")
    )
      continue;
    const rate = price.rates[dim];
    if (rate !== undefined) rates[dim] = rate;
    const ceiling = price.ceilings[dim];
    if (ceiling !== undefined) ceilings[dim] = ceiling;
  }
  return { rates, ceilings };
}

export type ReservationMeasurement = {
  inputCharacters?: string | undefined;
  estimatedInputTokens?: number | undefined;
  tokenizerBoundApplied?: boolean;
  visibleInputTokens?: number | undefined;
  images?: unknown;
  authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null | undefined;
  maxToolCalls?: Partial<Record<HostedToolDimension, number>> | undefined;
  maxTotalToolCalls?: number | undefined;
};

export function reservationTextTokens(
  measurement:
    | {
        reservationBasis: "wire" | "wire_with_images" | "provider" | "ceiling";
        visibleTokens: number;
        mediaEstimateTokens: number;
        wireTokens?: number;
        providerInputTokens?: number;
        tokenizerInputTokens?: number;
      }
    | undefined,
  verifiedTokenizerBound?: number,
): number | undefined {
  if (!measurement || measurement.reservationBasis === "ceiling") return undefined;
  const {
    reservationBasis,
    wireTokens,
    providerInputTokens,
    tokenizerInputTokens,
    visibleTokens,
    mediaEstimateTokens,
  } = measurement;
  const base = reservationBasis === "provider" ? providerInputTokens : wireTokens;
  if (base === undefined || !Number.isSafeInteger(base) || base <= 0) return undefined;
  if (reservationBasis === "wire_with_images") {
    if (!Number.isSafeInteger(mediaEstimateTokens) || mediaEstimateTokens <= 0) return undefined;
    const total = Math.max(base, visibleTokens) + mediaEstimateTokens;
    return Number.isSafeInteger(total) ? Math.max(total, providerInputTokens ?? 0) : undefined;
  }
  if (mediaEstimateTokens !== 0) return undefined;
  if (
    reservationBasis === "wire" &&
    verifiedTokenizerBound !== undefined &&
    providerInputTokens === undefined
  )
    return verifiedTokenizerBound;
  return Math.max(base, visibleTokens, providerInputTokens ?? 0, tokenizerInputTokens ?? 0);
}

export function applyHostedToolAuthorization(
  usage: Usage,
  authorized: ReservationMeasurement["authorizedHostedTools"],
): void {
  if (authorized === undefined) return;
  for (const dimension of hostedToolDimensions) {
    if (usage[dimension] !== undefined && !authorized?.has(dimension)) usage[dimension] = "0";
  }
}

export function limitTotalHostedTools(
  usage: Usage,
  limit: number | undefined,
  rateFor: (dimension: HostedToolDimension) => ExactRational | undefined,
): Usage {
  if (limit === undefined) return usage;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new DomainError("billing_ceiling", "Invalid total hosted tool call limit");
  }
  let remaining = BigInt(limit);
  const entries = hostedToolDimensions.flatMap((dimension) => {
    const value = BigInt(usage[dimension] ?? "0");
    return value > 0n ? [{ dimension, value, rate: rateFor(dimension) ?? ZERO_RATIONAL }] : [];
  });
  if (entries.reduce((sum, { value }) => sum + value, 0n) <= remaining) return usage;
  const bounded = { ...usage };
  entries.sort((left, right) => compareRational(right.rate, left.rate));
  for (const { dimension, value } of entries) {
    const allowed = value < remaining ? value : remaining;
    bounded[dimension] = String(allowed);
    remaining -= allowed;
  }
  return bounded;
}

const textInputMetrics = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
] as const;

type TextInputMetric = (typeof textInputMetrics)[number];

export function exceedsVisibleInputCeiling(
  ceiling: string | undefined,
  visibleTokens: number | undefined,
): boolean {
  return (
    ceiling !== undefined && visibleTokens !== undefined && BigInt(visibleTokens) > BigInt(ceiling)
  );
}

function quoteTextInput(
  row: ReservationPrice,
  estimatedInputTokens: number | undefined,
  usage: Usage,
): BillingQuote["text_input_source"] {
  if (row.basis !== "PROVIDER_USAGE" || !textInputMetrics.some((metric) => row.rates[metric]))
    return;
  if (
    estimatedInputTokens === undefined ||
    !Number.isSafeInteger(estimatedInputTokens) ||
    estimatedInputTokens <= 0 ||
    !row.rates.input_tokens
  )
    return "ceiling";
  const est = BigInt(estimatedInputTokens);
  if (est > BigInt(usage.input_tokens ?? "0")) return "ceiling";
  let maxMetric: TextInputMetric = "input_tokens";
  let maxRate = row.rates.input_tokens;
  for (let i = 1; i < textInputMetrics.length; i++) {
    const metric = textInputMetrics[i]!;
    const rate = row.rates[metric];
    if (!rate) continue;
    if (
      BigInt(rate.numerator) * BigInt(maxRate.denominator) >
      BigInt(maxRate.numerator) * BigInt(rate.denominator)
    ) {
      maxMetric = metric;
      maxRate = rate;
    }
  }
  if (est > BigInt(usage[maxMetric] ?? "0")) return "ceiling";
  for (const metric of textInputMetrics) {
    delete usage[metric];
  }
  usage[maxMetric] = String(estimatedInputTokens);
  if (maxMetric === "cache_write_12h_tokens")
    usage.cache_write_tokens = String(estimatedInputTokens);
  return "wire";
}

export type ReservationOutputBound = number | "zero";

export function quoteReservation(
  rows: ReservationPrice[],
  currency: string,
  measurement: ReservationMeasurement,
  outputBound: ReservationOutputBound,
): BillingQuote {
  if (!rows.length)
    throw new DomainError(
      "tariff_unavailable",
      "No enabled tariff exists for this model, operation and currency",
    );
  const needsCharacters = rows.some(
    (row) => row.basis === "INPUT_CHARACTERS" && row.rates.characters,
  );
  const inputCharacters = needsCharacters ? measurement.inputCharacters : "0";
  const prices: Record<string, string> = {};
  let amount = -1n;
  let worstCase: Usage = {};
  let source: BillingQuote["text_input_source"];
  let visibleInputRejected = false;
  for (const price of rows) {
    const row = price.basis === "PROVIDER_USAGE" ? price : { ...price, ...flatPriceTerms(price) };
    const compiled = compilePricing({ currency: row.currency, rates: row.rates });
    for (const { dimension } of compiled.entries) {
      if (row.ceilings[dimension] === undefined)
        throw new DomainError("invalid_tariff", `Missing reservation ceiling for ${dimension}`);
    }
    if (
      row.basis === "PROVIDER_USAGE" &&
      row.rates.input_tokens &&
      row.rates.input_tokens.numerator !== "0" &&
      exceedsVisibleInputCeiling(row.ceilings.input_tokens, measurement.visibleInputTokens)
    ) {
      visibleInputRejected = true;
      continue;
    }
    const usage: Usage = { ...row.ceilings };
    applyHostedToolAuthorization(usage, measurement.authorizedHostedTools);
    for (const dimension of hostedToolDimensions) {
      const cap = measurement.maxToolCalls?.[dimension];
      if (cap === undefined || !row.rates[dimension]) continue;
      if (!Number.isSafeInteger(cap) || cap < 0 || BigInt(cap) > BigInt(usage[dimension] ?? "0")) {
        throw new DomainError(
          "billing_ceiling",
          `Requested ${dimension} exceeds reservation ceiling`,
        );
      }
      usage[dimension] = String(cap);
    }
    const inputSource = quoteTextInput(row, measurement.estimatedInputTokens, usage);
    if (row.rates.requests) {
      if (BigInt(usage.requests ?? "0") < 1n)
        throw new DomainError(
          "invalid_tariff",
          "Request tariff requires a positive reservation ceiling",
        );
      usage.requests = "1";
    }
    if (row.rates.output_tokens && (outputBound === "zero" || outputBound > 0)) {
      const tokens = outputBound === "zero" ? 0 : outputBound;
      if (BigInt(tokens) > BigInt(usage.output_tokens ?? "0")) continue;
      usage.output_tokens = String(tokens);
    }
    if (row.basis === "INPUT_CHARACTERS" && row.rates.characters) {
      if (
        inputCharacters === undefined ||
        BigInt(inputCharacters) > BigInt(usage.characters ?? "0")
      )
        continue;
      usage.characters = String(inputCharacters);
    }
    const images = measurement.images;
    if (row.rates.images && images !== undefined) {
      const n = images;
      if (
        !Number.isSafeInteger(n) ||
        Number(n) < 1 ||
        BigInt(Number(n)) > BigInt(usage.images ?? "0")
      )
        continue;
      usage.images = String(n);
    }
    const bounded = limitTotalHostedTools(usage, measurement.maxTotalToolCalls, (dimension) => {
      const rate = row.rates[dimension];
      return rate ? parseRational(rate) : undefined;
    });
    if (
      inputSource === "ceiling" &&
      bounded.cache_write_12h_tokens !== undefined &&
      row.rates.cache_write_tokens &&
      row.rates.cache_write_12h_tokens &&
      compareRational(
        parseRational(row.rates.cache_write_tokens),
        parseRational(row.rates.cache_write_12h_tokens),
      ) > 0
    )
      bounded.cache_write_12h_tokens = "0";
    const cost = calculateCompiledCostAtoms(bounded, compiled);
    if (cost > amount) {
      amount = cost;
      source =
        inputSource === "wire" && measurement.tokenizerBoundApplied ? "tokenizer" : inputSource;
      worstCase = {};
      for (const dimension of dimensions)
        if (row.rates[dimension] && bounded[dimension] !== undefined)
          worstCase[dimension] = bounded[dimension];
    }
    prices[row.provider_id] = row.id;
  }
  if (!Object.keys(prices).length) {
    if (visibleInputRejected) {
      throw new DomainError(
        "input_reservation_ceiling",
        "Visible input estimate exceeds the configured input token ceiling",
      );
    }
    if (inputCharacters === undefined)
      throw new DomainError("invalid_request", "Input character count cannot be determined");
    throw new DomainError(
      "billing_ceiling",
      "Request exceeds the configured billing reservation ceilings",
    );
  }
  return {
    currency,
    amount_atoms: amount.toString(),
    worst_case_usage: worstCase,
    ...(source && { text_input_source: source }),
    input_characters: String(inputCharacters ?? 0),
    prices,
  };
}
