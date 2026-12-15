import 'server-only';
import { isRecord, hasControlCharacters } from '../../../../lib/validation';
import type { ContextTokenRange, ModelPriceRow } from './catalog-pricing-contract';
import { resolutionRates } from './catalog-resolution-expression.server';
import { tokenTiers, type TokenCacheKey } from './catalog-token-expression.server';
import { PublicQuoteError } from './public-quote-error.server';
function invalid(): never {
  throw new PublicQuoteError('invalid-response');
}
function decimal(value: unknown): [bigint, bigint] | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return decimalString(String(value));
}
function decimalString(value: string): [bigint, bigint] | null {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(value);
  if (!match) return null;
  const exponent = Number(match[3] ?? 0) - (match[2]?.length ?? 0);
  if (Math.abs(exponent) > 100) return null;
  const integer = BigInt(match[1] + (match[2] ?? ''));
  return exponent >= 0
    ? [integer * 10n ** BigInt(exponent), 1n]
    : [integer, 10n ** BigInt(-exponent)];
}
function amount(...values: ([bigint, bigint] | null)[]): string | null {
  if (values.some((value) => value === null)) return null;
  let numerator = 1000000n,
    denominator = 1n;
  for (const value of values) {
    if (!value) return null;
    numerator *= value[0];
    denominator *= value[1];
  }
  if (numerator % denominator !== 0n) return null;
  const result = String(numerator / denominator);
  return result.length > 100 ? null : result;
}
function row(code: string, unit: ModelPriceRow['unit'], priceMicro: string): ModelPriceRow {
  return { code, unit, priceMicro, resolution: null, durations: [], generateAudio: null };
}
export function priceRows(
  model: Record<string, unknown>,
  metadata: Record<string, unknown>,
  kind: 'text' | 'image',
): ModelPriceRow[] {
  if (!isRecord(model.pricing)) invalid();
  const { pricing } = model;
  if (pricing.rows !== undefined) return publishedRows(pricing.rows);
  const group = defaultGroup(model, metadata);
  if (!group) return [];
  if (kind === 'image') return imageRows(pricing, group, model.model_name);
  return textRows(pricing, group);
}
function defaultGroup(model: Record<string, unknown>, metadata: Record<string, unknown>) {
  if (!isRecord(metadata.group_ratio) || !Array.isArray(model.enable_groups)) return null;
  return model.enable_groups.includes('default') || model.enable_groups.includes('all')
    ? decimal(metadata.group_ratio.default)
    : null;
}

export interface TokenCachePrice {
  contextRange?: ContextTokenRange;
  key: TokenCacheKey;
  priceMicro: string;
}

export function textCachePrices(model: Record<string, unknown>, metadata: Record<string, unknown>) {
  const { pricing } = model;
  if (!isRecord(pricing) || pricing.rows !== undefined) return [];
  const group = defaultGroup(model, metadata);
  if (!group) return [];
  const prices = tokenCachePrices(pricing, group);
  const signature = JSON.stringify(prices);
  if (
    Array.isArray(pricing.billing_plugin_variants) &&
    !pricing.billing_plugin_variants.every(
      (variant) =>
        isRecord(variant) && JSON.stringify(tokenCachePrices(variant, group)) === signature,
    )
  )
    return [];
  return prices;
}

function tokenCachePrices(pricing: Record<string, unknown>, group: [bigint, bigint]) {
  if (pricing.mode !== 'tiered_expr' || typeof pricing.billing_expr !== 'string') return [];
  return tokenTiers(pricing.billing_expr).flatMap(({ contextRange, cache }) =>
    cache
      .toSorted((left, right) => left.key.localeCompare(right.key))
      .flatMap(({ key, amount: rate }) => {
        const priceMicro = amount(decimalString(rate), group);
        return priceMicro === null ? [] : [{ contextRange, key, priceMicro }];
      }),
  );
}

export function publishedVideoBenchmarks(value: unknown) {
  if (!isRecord(value) || value.rows === undefined) return [];
  try {
    return publishedRows(value.rows).filter(
      (entry) =>
        entry.unit === 'second' &&
        entry.durations.length === 0 &&
        entry.standardPriceMicro !== undefined,
    );
  } catch (error) {
    if (error instanceof PublicQuoteError) return [];
    throw error;
  }
}
function publishedRows(value: unknown): ModelPriceRow[] {
  if (!Array.isArray(value) || value.length > 100) invalid();
  return value.map(publishedRow);
}
function publishedRow(value: unknown): ModelPriceRow {
  if (!isRecord(value)) invalid();
  const { code, unit, price_micro: priceMicro } = value;
  if (!publishedCode(code)) invalid();
  if (!publishedUnit(unit) || !publishedPrice(priceMicro)) invalid();
  return { code, unit, priceMicro, ...publishedOptional(value) };
}
function publishedOptional(value: Record<string, unknown>) {
  const {
    standard_price_micro: standard,
    resolution,
    durations,
    generate_audio: generateAudio,
  } = value;
  if (!publishedOptionalPrice(standard)) invalid();
  if (!publishedOptionalResolution(resolution)) invalid();
  if (!publishedOptionalDurations(durations)) invalid();
  if (!publishedOptionalAudio(generateAudio)) invalid();
  return {
    ...(standard === undefined || standard === null ? {} : { standardPriceMicro: standard }),
    resolution: resolution ?? null,
    durations: durations ?? [],
    generateAudio: generateAudio ?? null,
  };
}
function publishedCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 120 &&
    !hasControlCharacters(value)
  );
}
function publishedUnit(value: unknown): value is ModelPriceRow['unit'] {
  return value === 'million_tokens' || value === 'image' || value === 'second';
}
function publishedPrice(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && /^(0|[1-9]\d*)$/.test(value);
}
function publishedOptionalPrice(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || publishedPrice(value);
}
function publishedResolution(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 120;
}
function publishedOptionalResolution(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || publishedResolution(value);
}
function publishedDurations(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every(
      (duration: unknown) =>
        typeof duration === 'number' && Number.isSafeInteger(duration) && duration > 0,
    )
  );
}
function publishedOptionalDurations(value: unknown): value is number[] | undefined {
  return value === undefined || publishedDurations(value);
}
function publishedOptionalAudio(value: unknown): value is boolean | null | undefined {
  return value === undefined || value === null || typeof value === 'boolean';
}
function imageRows(
  pricing: Record<string, unknown>,
  group: [bigint, bigint],
  modelName: unknown,
): ModelPriceRow[] {
  const resolutions = resolutionRows(pricing, group);
  if (resolutions.length > 0) return resolutions;
  if (
    pricing.mode === 'per_request' &&
    typeof modelName === 'string' &&
    !modelName.startsWith('dall-e')
  ) {
    const price = amount(decimal(pricing.model_price), group);
    return price === null ? [] : [row('image', 'image', price)];
  }
  if (pricing.mode === 'tiered_expr' && typeof pricing.billing_expr === 'string') {
    const match =
      /^(?:v1:)?\s*tier\(\s*"[^"\\]*"\s*,\s*fixed\(\s*(\d+(?:\.\d+)?)\s*\)\s*\)\s*\*\s*image_count\s*$/.exec(
        pricing.billing_expr,
      );
    const price = match ? amount(decimalString(match[1]), group) : null;
    return price === null ? [] : [row('image', 'image', price)];
  }
  return [];
}
function textRows(pricing: Record<string, unknown>, group: [bigint, bigint]): ModelPriceRow[] {
  if (pricing.mode === 'ratio') {
    const input = amount(decimal(pricing.model_ratio), [1n, 1n], group);
    const output = amount(
      decimal(pricing.model_ratio),
      [1n, 1n],
      decimal(pricing.completion_ratio),
      group,
    );
    return input !== null && output !== null
      ? [row('input', 'million_tokens', input), row('output', 'million_tokens', output)]
      : [];
  }
  if (pricing.mode === 'tiered_expr' && typeof pricing.billing_expr === 'string') {
    const prices: ModelPriceRow[] = [];
    for (const [index, tier] of tokenTiers(pricing.billing_expr).entries()) {
      if (tier.cache.some(({ amount: rate }) => amount(decimalString(rate), group) === null))
        return [];
      for (const direction of ['input', 'output'] as const) {
        const price = amount(decimalString(tier[direction]), group);
        if (price === null) return [];
        prices.push({
          ...row(tier.contextRange ? `${direction}-${index}` : direction, 'million_tokens', price),
          ...(tier.contextRange
            ? { tokenDirection: direction, contextRange: tier.contextRange }
            : {}),
        });
      }
    }
    return prices;
  }
  return [];
}
function resolutionLabels(schema: unknown): string[] | null {
  if (
    !isRecord(schema) ||
    !isRecord(schema.image_count) ||
    schema.image_count.unit !== 'count' ||
    !isRecord(schema.resolution) ||
    !Array.isArray(schema.resolution.enum)
  )
    return null;
  const labels: unknown[] = schema.resolution.enum;
  if (labels.length === 0 || labels.length > 16 || new Set(labels).size !== labels.length)
    return null;
  if (
    !labels.every(
      (label): label is string => typeof label === 'string' && /^[A-Za-z0-9._-]{1,32}$/.test(label),
    )
  )
    return null;
  return labels;
}

function resolutionRows(
  pricing: Record<string, unknown>,
  group: [bigint, bigint],
): ModelPriceRow[] {
  const expression = pricing.billing_expr;
  const labels = resolutionLabels(pricing.billing_usage_schema);
  if (
    pricing.mode !== 'tiered_expr' ||
    typeof expression !== 'string' ||
    expression.length > 8192 ||
    !labels
  )
    return [];
  const parsed = resolutionRates(expression);
  if (
    !parsed ||
    !labels.includes(parsed.fallback.label) ||
    [...parsed.rates.keys()].some((label) => !labels.includes(label))
  )
    return [];
  const capabilities = pricing.generation_capabilities;
  const visual =
    isRecord(capabilities) && isRecord(capabilities.visual) ? capabilities.visual : null;
  const specifications =
    visual && Array.isArray(visual.specifications) ? visual.specifications : null;
  const supported = specifications?.flatMap((spec: unknown) =>
    isRecord(spec) && typeof spec.resolution === 'string' ? [spec.resolution] : [],
  );
  const result = labels
    .filter(
      (label) =>
        (parsed.rates.has(label) || parsed.fallback.label === label) &&
        (!supported || supported.includes(label)),
    )
    .map((label) => {
      const price = amount(decimalString(parsed.rates.get(label) ?? parsed.fallback.rate), group);
      return price === null ? null : { ...row(label, 'image', price), resolution: label };
    });
  return result.every((value) => value !== null) ? result : [];
}
