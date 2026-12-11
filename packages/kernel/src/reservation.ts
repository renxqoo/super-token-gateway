import { DomainError } from "./errors.ts";
import { calculateCompiledCostAtoms, compilePricing } from "./cost.ts";
import type { BillingQuote, Pricing } from "./values.ts";
import { hostedToolDimensions, type HostedToolDimension, type Usage } from "@gateway/ai/values";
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

export type ReservationMeasurement = {
  inputCharacters?: string | undefined;
  estimatedInputTokens?: number | undefined;
  visibleInputTokens?: number | undefined;
  images?: unknown;
  authorizedHostedTools?: ReadonlySet<HostedToolDimension> | null | undefined;
  maxToolCalls?: Partial<Record<HostedToolDimension, number>> | undefined;
  maxTotalToolCalls?: number | undefined;
};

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
): void {
  if (
    row.basis !== "PROVIDER_USAGE" ||
    estimatedInputTokens === undefined ||
    !Number.isSafeInteger(estimatedInputTokens) ||
    estimatedInputTokens <= 0 ||
    !row.rates.input_tokens
  )
    return;
  const est = BigInt(estimatedInputTokens);
  if (est > BigInt(usage.input_tokens ?? "0")) return;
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
  if (est > BigInt(usage[maxMetric] ?? "0")) return;
  for (const metric of textInputMetrics) {
    delete usage[metric];
  }
  usage[maxMetric] = String(estimatedInputTokens);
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
  let amount = 0n;
  let visibleInputRejected = false;
  for (const row of rows) {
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
    quoteTextInput(row, measurement.estimatedInputTokens, usage);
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
    const cost = calculateCompiledCostAtoms(
      bounded,
      compilePricing({ currency: row.currency, rates: row.rates }),
    );
    if (cost > amount) amount = cost;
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
    input_characters: String(inputCharacters ?? 0),
    prices,
  };
}
