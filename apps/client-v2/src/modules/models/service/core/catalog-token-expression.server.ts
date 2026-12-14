import 'server-only';
import type { ContextTokenRange } from './catalog-pricing-contract';

const cacheKeys = ['cr', 'cc', 'cc1h', 'cc12h'] as const;
export type TokenCacheKey = (typeof cacheKeys)[number];

interface TokenTier {
  input: string;
  output: string;
  cache: { key: TokenCacheKey; amount: string }[];
  contextRange?: ContextTokenRange;
}

const tier =
  /^\s*tier\(\s*"[^"\\]*"\s*,\s*p\s*\*\s*(\d+(?:\.\d+)?)\s*\+\s*c\s*\*\s*(\d+(?:\.\d+)?)([^()]*)\)/;
const boundary = /^\s*len\s*(<=|>=)\s*([1-9]\d*)\s*\?\s*/;

function splitRange(range: ContextTokenRange, threshold: number, descending: boolean) {
  if (!Number.isSafeInteger(threshold)) return null;
  const split = descending ? threshold - 1 : threshold;
  if (
    split <= range.minExclusive ||
    (range.maxInclusive !== undefined && split >= range.maxInclusive)
  )
    return null;
  const low = { minExclusive: range.minExclusive, maxInclusive: split };
  const high = { ...range, minExclusive: split };
  return descending ? { current: high, remaining: low } : { current: low, remaining: high };
}

export function tokenTiers(expression: string): TokenTier[] {
  if (expression.length > 8192) return [];
  let rest = expression.trim().replace(/^v1:\s*/, '');
  const operator = boundary.exec(rest)?.[1];
  const descending = operator === '>=';
  let remaining: ContextTokenRange = { minExclusive: 0 };
  const tiers: TokenTier[] = [];
  while (true) {
    const condition = boundary.exec(rest);
    let contextRange: ContextTokenRange | undefined;
    if (condition) {
      if (condition[1] !== operator) return [];
      const ranges = splitRange(remaining, Number(condition[2]), descending);
      if (!ranges) return [];
      const { current, remaining: restRange } = ranges;
      contextRange = current;
      remaining = restRange;
      rest = rest.slice(condition[0].length);
    } else if (operator) contextRange = remaining;
    const parsed = readTier(rest, contextRange);
    if (!parsed) return [];
    tiers.push(parsed.rate);
    rest = rest.slice(parsed.length).trim();
    if (!condition) break;
    if (!rest.startsWith(':') || tiers.length >= 50) return [];
    rest = rest.slice(1);
  }
  if (rest !== '') return [];
  return descending ? tiers.toReversed() : tiers;
}

function readTier(expression: string, contextRange?: ContextTokenRange) {
  const match = tier.exec(expression);
  if (!match) return null;
  const cache = cacheTerms(match[3]);
  if (cache === null) return null;
  return {
    length: match[0].length,
    rate: { input: match[1], output: match[2], cache, ...(contextRange && { contextRange }) },
  };
}

function cacheTerms(value: string): TokenTier['cache'] | null {
  const terms = value.trim();
  if (!terms) return [];
  if (!terms.startsWith('+')) return null;
  const seen = new Set<string>();
  const rates: TokenTier['cache'] = [];
  for (const term of terms.slice(1).split('+')) {
    const match = /^\s*(cr|cc|cc1h|cc12h)\s*\*\s*(\d+(?:\.\d+)?)\s*$/.exec(term);
    const key = cacheKeys.find((candidate) => candidate === match?.[1]);
    if (!match || !key || seen.has(key)) return null;
    seen.add(key);
    rates.push({ key, amount: match[2] });
  }
  return rates;
}
