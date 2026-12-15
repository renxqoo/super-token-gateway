import 'server-only';

import { isRecord } from '../../../../lib/validation';
import { textCachePrices, type TokenCachePrice } from './catalog-price-rows.server';
import type { ContextTokenRange, ModelPriceRow } from './catalog-pricing-contract';
import { officialContextTokenPrices } from './official-context-token-prices.server';

function compatibleUnit(unit: ModelPriceRow['unit'], officialUnit: unknown): boolean {
  if (unit === 'million_tokens') return officialUnit === 'per_million_tokens';
  if (unit === 'image') return officialUnit === 'per_image';
  return officialUnit === 'per_second';
}

function officialAmount(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^(0|[1-9]\d{0,5})(\.\d{1,8})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  const scaled = BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0'));
  return scaled % 100n === 0n ? String(scaled / 100n) : null;
}

function officialTokenRates(price: unknown) {
  return isRecord(price) &&
    price.currency === 'USD' &&
    price.unit === 'per_million_tokens' &&
    isRecord(price.rates)
    ? price.rates
    : null;
}

export function readOfficialTokenPrice(price: unknown) {
  const rates = officialTokenRates(price);
  const input = officialAmount(rates?.input);
  const output = officialAmount(rates?.output);
  return input !== null && output !== null ? { input, output } : null;
}

export interface DetailCachePrice extends TokenCachePrice {
  officialPriceMicro?: string;
}

export function catalogTextCachePrices(
  model: Record<string, unknown> & { model_name: string },
  metadata: Record<string, unknown>,
): DetailCachePrice[] {
  const rates = officialTokenRates(model.official_price);
  const tier = officialContextTokenPrices.get(model.model_name);
  return textCachePrices(model, metadata).map((price) => {
    if (price.key !== 'cr' || !rates) return price;
    const amount = officialAmount(
      price.contextRange
        ? tier &&
            officialContextRate(price.contextRange, tier.aboveTokens, {
              standard: rates.cache_read,
              long: tier.cacheRead,
            })
        : rates.cache_read,
    );
    return amount === null ? price : { ...price, officialPriceMicro: amount };
  });
}

function officialContextRate(
  range: ContextTokenRange,
  aboveTokens: number,
  { standard, long }: { standard: unknown; long: string | undefined },
): unknown {
  if (range.minExclusive >= aboveTokens) return long;
  if (range.maxInclusive !== undefined && range.maxInclusive <= aboveTokens) return standard;
  return undefined;
}

function officialContextAmount(
  row: ModelPriceRow,
  rates: Record<string, unknown>,
  tier: NonNullable<ReturnType<typeof officialContextTokenPrices.get>>,
): unknown {
  const { contextRange: range, tokenDirection: direction } = row;
  if (!range || !direction) return rates[row.tokenDirection ?? row.code];
  return officialContextRate(range, tier.aboveTokens, {
    standard: rates[direction],
    long: tier[direction],
  });
}

export function officialPrices(
  rows: ModelPriceRow[],
  price: unknown,
  modelName: string,
): ModelPriceRow[] {
  if (!isRecord(price) || price.currency !== 'USD' || !isRecord(price.rates)) return rows;
  const { rates } = price;
  const contextTier =
    price.unit === 'per_million_tokens' ? officialContextTokenPrices.get(modelName) : undefined;
  return rows.map((row) => {
    if (row.standardPriceMicro !== undefined || !compatibleUnit(row.unit, price.unit)) return row;
    if (row.contextRange && !contextTier) return row;
    const amount = officialAmount(
      contextTier
        ? officialContextAmount(row, rates, contextTier)
        : rates[row.unit === 'million_tokens' ? (row.tokenDirection ?? row.code) : 'price'],
    );
    if (amount === null) return row;
    return row.contextRange ||
      row.resolution !== null ||
      row.durations.length > 0 ||
      row.generateAudio !== null
      ? { ...row, officialPriceMicro: amount }
      : { ...row, standardPriceMicro: amount };
  });
}
