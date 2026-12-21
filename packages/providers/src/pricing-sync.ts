import {
  readBounded,
  type ModelPricingRates,
  type PricingSyncDiffItem,
  type PricingSyncPreviewResponse,
} from "@gateway/contracts";
import { safeFetch } from "@gateway/runtime";

export type PricingSyncSource = "openrouter" | "litellm";

export type NormalizedCatalogPriceEntry = {
  readonly public_id: string;
  readonly display_name?: string | undefined;
  readonly provider_family?: string | undefined;
  readonly context_window?: number | undefined;
  readonly max_output_tokens?: number | undefined;
  readonly supplier_rates_usd: ModelPricingRates;
};

export type SkippedCatalogPriceEntry = {
  readonly public_id: string;
  readonly reason: string;
};

export type ParsedPricingCatalog = {
  readonly source: PricingSyncSource;
  readonly entries: readonly NormalizedCatalogPriceEntry[];
  readonly skipped: readonly SkippedCatalogPriceEntry[];
};

export type CurrentPricingCatalogModel = {
  readonly model_id: string;
  readonly public_id: string;
  readonly supplier_rates_usd: ModelPricingRates | null;
};

export type PricingSyncDiffOptions = {
  readonly markupBps?: number | undefined;
  readonly modelIds?: readonly string[] | undefined;
  readonly fetchedAt?: string | undefined;
};

export const DEFAULT_OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
export const DEFAULT_LITELLM_CATALOG_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

const RATE_KEYS = [
  "input",
  "output",
  "cache_read",
  "cache_write_5m",
  "cache_write_1h",
  "reasoning",
] as const;

type RateKey = (typeof RATE_KEYS)[number];

type ExactRational = {
  readonly numerator: bigint;
  readonly denominator: bigint;
};

const MAX_DECIMAL_PLACES = 18;
const MAX_CATALOG_BYTES = 16 * 1024 * 1024;
const utf8Decoder = new TextDecoder();

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x === 0n ? 1n : x;
}

function reduceRational(numerator: bigint, denominator: bigint): ExactRational {
  if (denominator <= 0n) throw new RangeError("Denominator must be positive");
  if (numerator === 0n) return { numerator: 0n, denominator: 1n };
  const divisor = gcd(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function formatExactRational(value: ExactRational): string {
  const reduced = reduceRational(value.numerator, value.denominator);
  if (reduced.numerator === 0n) return "0";
  if (reduced.denominator === 1n) return reduced.numerator.toString();

  let remaining = reduced.denominator;
  let twos = 0;
  let fives = 0;
  while (remaining % 2n === 0n) {
    remaining /= 2n;
    twos++;
  }
  while (remaining % 5n === 0n) {
    remaining /= 5n;
    fives++;
  }
  const scale = Math.max(twos, fives);
  if (remaining === 1n && scale <= MAX_DECIMAL_PLACES) {
    const intPart = reduced.numerator / reduced.denominator;
    const rem = reduced.numerator % reduced.denominator;
    const scaled = (rem * 10n ** BigInt(scale)) / reduced.denominator;
    const frac = scaled.toString().padStart(scale, "0").replace(/0+$/, "");
    return frac.length > 0 ? `${intPart.toString()}.${frac}` : intPart.toString();
  }
  return `${reduced.numerator.toString()}/${reduced.denominator.toString()}`;
}

function parseExactPerTokenToPerMillionRational(raw: unknown): ExactRational | null {
  let str: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    str = raw.toString();
  } else if (typeof raw === "string") {
    str = raw.trim();
    if (str.length === 0) return null;
  } else {
    return null;
  }
  if (str.startsWith("-")) return null;
  if (str.startsWith("+")) str = str.slice(1);
  const match = /^([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(str);
  if (!match) return null;
  const intDigits = match[1]!;
  const fracDigits = match[2] ?? "";
  const exponent = match[3] ? Number.parseInt(match[3], 10) : 0;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 64) return null;

  const combinedStr = `${intDigits}${fracDigits}`.replace(/^0+/, "");
  if (combinedStr.length === 0) return { numerator: 0n, denominator: 1n };

  const digits = BigInt(combinedStr);
  const exp10 = exponent - fracDigits.length + 6;
  if (exp10 >= 0) {
    return { numerator: digits * 10n ** BigInt(exp10), denominator: 1n };
  }
  return reduceRational(digits, 10n ** BigInt(-exp10));
}

export function parseRateStringToRational(raw: string): ExactRational | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-")) return null;
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex >= 0) {
    if (trimmed.indexOf("/", slashIndex + 1) >= 0) return null;
    const numStr = trimmed.slice(0, slashIndex);
    const denStr = trimmed.slice(slashIndex + 1);
    if (!/^(0|[1-9][0-9]*)$/.test(numStr) || !/^[1-9][0-9]*$/.test(denStr)) return null;
    return reduceRational(BigInt(numStr), BigInt(denStr));
  }
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(trimmed);
  if (!match) return null;
  const frac = match[2] ?? "";
  const combined = `${match[1]!}${frac}`;
  return reduceRational(BigInt(combined), 10n ** BigInt(frac.length));
}

export function perTokenUsdToPerMillionRate(raw: unknown): string | null {
  const rational = parseExactPerTokenToPerMillionRational(raw);
  return rational ? formatExactRational(rational) : null;
}

export function applyMarkupToRates(rates: ModelPricingRates, markupBps: number): ModelPricingRates {
  if (!Number.isInteger(markupBps) || markupBps < 0) {
    throw new RangeError("markupBps must be a non-negative integer");
  }
  const multiplier = BigInt(10_000 + markupBps);
  const out: Partial<Record<RateKey, string>> = {};
  for (const key of RATE_KEYS) {
    const raw = rates[key];
    if (raw === undefined) continue;
    const rational = parseRateStringToRational(raw);
    if (!rational) continue;
    if (markupBps === 0) {
      out[key] = formatExactRational(rational);
    } else {
      out[key] = formatExactRational(
        reduceRational(rational.numerator * multiplier, rational.denominator * 10_000n),
      );
    }
  }
  return out;
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function inferProviderFamily(publicId: string, explicit?: unknown): string | undefined {
  if (typeof explicit === "string" && explicit.trim().length > 0) return explicit.trim();
  const slash = publicId.indexOf("/");
  if (slash > 0) return publicId.slice(0, slash);
  return undefined;
}

function extractRates(pairs: readonly (readonly [RateKey, unknown])[]): {
  rates: ModelPricingRates;
  invalidField?: string;
} {
  const rates: Partial<Record<RateKey, string>> = {};
  for (const [key, raw] of pairs) {
    if (raw === undefined || raw === null || raw === "") continue;
    const normalized = perTokenUsdToPerMillionRate(raw);
    if (normalized === null) {
      return { rates: {}, invalidField: key };
    }
    rates[key] = normalized;
  }
  return { rates };
}

export function parseOpenRouterCatalog(payload: unknown): ParsedPricingCatalog {
  const items =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).data
      : undefined;
  if (!Array.isArray(items)) {
    throw new TypeError("OpenRouter catalog payload must contain a data array");
  }
  const entries: NormalizedCatalogPriceEntry[] = [];
  const skipped: SkippedCatalogPriceEntry[] = [];
  const seen = new Set<string>();

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skipped.push({ public_id: "(unknown)", reason: "non_object_entry" });
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const publicId = typeof item.id === "string" ? item.id.trim() : "";
    if (!publicId) {
      skipped.push({ public_id: "(unknown)", reason: "missing_model_id" });
      continue;
    }
    if (seen.has(publicId)) {
      skipped.push({ public_id: publicId, reason: "duplicate_model_id" });
      continue;
    }
    seen.add(publicId);

    const pricing =
      item.pricing && typeof item.pricing === "object" && !Array.isArray(item.pricing)
        ? (item.pricing as Record<string, unknown>)
        : null;
    if (!pricing) {
      skipped.push({ public_id: publicId, reason: "missing_pricing" });
      continue;
    }
    const { rates, invalidField } = extractRates([
      ["input", pricing.prompt],
      ["output", pricing.completion],
      ["cache_read", pricing.input_cache_read],
      ["cache_write_5m", pricing.input_cache_write],
      ["cache_write_1h", pricing.input_cache_write_1h ?? pricing.cache_write_1h],
      ["reasoning", pricing.internal_reasoning],
    ]);
    if (invalidField) {
      skipped.push({ public_id: publicId, reason: `invalid_rate:${invalidField}` });
      continue;
    }
    if (rates.input === undefined && rates.output === undefined) {
      skipped.push({ public_id: publicId, reason: "missing_token_rates" });
      continue;
    }
    const topProvider =
      item.top_provider &&
      typeof item.top_provider === "object" &&
      !Array.isArray(item.top_provider)
        ? (item.top_provider as Record<string, unknown>)
        : undefined;
    const contextWindow =
      asPositiveInt(item.context_length) ?? asPositiveInt(topProvider?.context_length);
    const maxOutputTokens = asPositiveInt(topProvider?.max_completion_tokens);
    const displayName =
      typeof item.name === "string" && item.name.trim().length > 0 ? item.name.trim() : undefined;
    const providerFamily = inferProviderFamily(publicId);
    entries.push({
      public_id: publicId,
      ...(displayName ? { display_name: displayName } : {}),
      ...(providerFamily ? { provider_family: providerFamily } : {}),
      ...(contextWindow !== undefined ? { context_window: contextWindow } : {}),
      ...(maxOutputTokens !== undefined ? { max_output_tokens: maxOutputTokens } : {}),
      supplier_rates_usd: rates,
    });
  }

  return { source: "openrouter", entries, skipped };
}

export function parseLiteLLMCatalog(payload: unknown): ParsedPricingCatalog {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("LiteLLM catalog payload must be a JSON object");
  }
  const entries: NormalizedCatalogPriceEntry[] = [];
  const skipped: SkippedCatalogPriceEntry[] = [];

  for (const [rawKey, rawValue] of Object.entries(payload as Record<string, unknown>)) {
    const publicId = rawKey.trim();
    if (!publicId || publicId === "sample_spec") {
      skipped.push({ public_id: publicId || "(empty)", reason: "metadata_entry" });
      continue;
    }
    if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
      skipped.push({ public_id: publicId, reason: "non_object_entry" });
      continue;
    }
    const spec = rawValue as Record<string, unknown>;
    const { rates, invalidField } = extractRates([
      ["input", spec.input_cost_per_token],
      ["output", spec.output_cost_per_token],
      ["cache_read", spec.cache_read_input_token_cost],
      ["cache_write_5m", spec.cache_creation_input_token_cost],
      [
        "cache_write_1h",
        spec.cache_creation_input_token_cost_above_1hr ?? spec.cache_creation_input_token_cost_1h,
      ],
      ["reasoning", spec.output_cost_per_reasoning_token],
    ]);
    if (invalidField) {
      skipped.push({ public_id: publicId, reason: `invalid_rate:${invalidField}` });
      continue;
    }
    if (rates.input === undefined && rates.output === undefined) {
      skipped.push({ public_id: publicId, reason: "missing_token_rates" });
      continue;
    }
    const contextWindow = asPositiveInt(spec.max_input_tokens) ?? asPositiveInt(spec.max_tokens);
    const maxOutputTokens = asPositiveInt(spec.max_output_tokens) ?? asPositiveInt(spec.max_tokens);
    const providerFamily = inferProviderFamily(publicId, spec.litellm_provider);
    entries.push({
      public_id: publicId,
      ...(providerFamily ? { provider_family: providerFamily } : {}),
      ...(contextWindow !== undefined ? { context_window: contextWindow } : {}),
      ...(maxOutputTokens !== undefined ? { max_output_tokens: maxOutputTokens } : {}),
      supplier_rates_usd: rates,
    });
  }

  return { source: "litellm", entries, skipped };
}

export function parseCommunityPricingCatalog(
  source: PricingSyncSource,
  payload: unknown,
): ParsedPricingCatalog {
  return source === "openrouter" ? parseOpenRouterCatalog(payload) : parseLiteLLMCatalog(payload);
}

function ratesEqualExact(a: ModelPricingRates, b: ModelPricingRates): boolean {
  for (const key of RATE_KEYS) {
    const left = a[key];
    const right = b[key];
    if (left === undefined && right === undefined) continue;
    if (left === undefined || right === undefined) return false;
    const leftRat = parseRateStringToRational(left);
    const rightRat = parseRateStringToRational(right);
    if (!leftRat || !rightRat) return left === right;
    if (leftRat.numerator !== rightRat.numerator || leftRat.denominator !== rightRat.denominator) {
      return false;
    }
  }
  return true;
}

export function computePricingSyncDiff(
  parsed: ParsedPricingCatalog,
  currentCatalog: readonly CurrentPricingCatalogModel[],
  options: PricingSyncDiffOptions = {},
): PricingSyncPreviewResponse {
  const markupBps = options.markupBps ?? 0;
  const filterSet = options.modelIds ? new Set(options.modelIds) : null;
  const currentMap = new Map(currentCatalog.map((item) => [item.public_id, item]));
  const items: PricingSyncDiffItem[] = [];
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;

  for (const entry of parsed.entries) {
    if (filterSet && !filterSet.has(entry.public_id)) continue;
    const existing = currentMap.get(entry.public_id);
    const proposedCustomer = applyMarkupToRates(entry.supplier_rates_usd, markupBps);

    if (!existing || existing.supplier_rates_usd === null) {
      added++;
      items.push({
        public_id: entry.public_id,
        model_id: existing?.model_id ?? null,
        status: "added",
        current_supplier_rates_usd: null,
        proposed_supplier_rates_usd: entry.supplier_rates_usd,
        proposed_customer_rates_usd: proposedCustomer,
        ...(entry.context_window !== undefined ? { context_window: entry.context_window } : {}),
        ...(entry.max_output_tokens !== undefined
          ? { max_output_tokens: entry.max_output_tokens }
          : {}),
      });
    } else if (ratesEqualExact(existing.supplier_rates_usd, entry.supplier_rates_usd)) {
      unchanged++;
      items.push({
        public_id: entry.public_id,
        model_id: existing.model_id,
        status: "unchanged",
        current_supplier_rates_usd: existing.supplier_rates_usd,
        proposed_supplier_rates_usd: entry.supplier_rates_usd,
        proposed_customer_rates_usd: proposedCustomer,
        ...(entry.context_window !== undefined ? { context_window: entry.context_window } : {}),
        ...(entry.max_output_tokens !== undefined
          ? { max_output_tokens: entry.max_output_tokens }
          : {}),
      });
    } else {
      updated++;
      items.push({
        public_id: entry.public_id,
        model_id: existing.model_id,
        status: "updated",
        current_supplier_rates_usd: existing.supplier_rates_usd,
        proposed_supplier_rates_usd: entry.supplier_rates_usd,
        proposed_customer_rates_usd: proposedCustomer,
        ...(entry.context_window !== undefined ? { context_window: entry.context_window } : {}),
        ...(entry.max_output_tokens !== undefined
          ? { max_output_tokens: entry.max_output_tokens }
          : {}),
      });
    }
  }

  for (const entry of parsed.skipped) {
    if (filterSet && !filterSet.has(entry.public_id)) continue;
    skipped++;
    items.push({
      public_id: entry.public_id,
      model_id: currentMap.get(entry.public_id)?.model_id ?? null,
      status: "skipped",
      reason: entry.reason,
      current_supplier_rates_usd: currentMap.get(entry.public_id)?.supplier_rates_usd ?? null,
      proposed_supplier_rates_usd: null,
      proposed_customer_rates_usd: null,
    });
  }

  return {
    source: parsed.source,
    fetched_at: options.fetchedAt ?? new Date().toISOString(),
    summary: { added, updated, unchanged, skipped },
    items,
  };
}

export async function fetchCommunityPricingCatalog(
  source: PricingSyncSource,
  options: {
    readonly catalogUrl?: string | undefined;
    readonly timeoutMs?: number | undefined;
    readonly allowPrivate?: boolean | undefined;
    readonly privateCidrs?: readonly string[] | undefined;
    readonly signal?: AbortSignal | undefined;
  } = {},
): Promise<ParsedPricingCatalog> {
  const url = new URL(
    options.catalogUrl ??
      (source === "openrouter" ? DEFAULT_OPENROUTER_MODELS_URL : DEFAULT_LITELLM_CATALOG_URL),
  );
  const timeoutMs = options.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("pricing_sync_timeout")), timeoutMs);
  const onAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await safeFetch(
      url,
      {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal,
        dispatchDeadline: performance.now() + timeoutMs,
      },
      options.allowPrivate ?? false,
      options.privateCidrs ?? [],
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(`Community pricing catalog request failed with HTTP ${response.status}`);
    }
    const bytes = await readBounded(response.body, MAX_CATALOG_BYTES, controller.signal);
    const payload: unknown = JSON.parse(utf8Decoder.decode(bytes));
    return parseCommunityPricingCatalog(source, payload);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
