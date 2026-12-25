export const BUILTIN_CURRENCIES = ["USD", "CNY", "POINTS"] as const;
export const SETTLEMENT_CURRENCIES = BUILTIN_CURRENCIES;
export type CurrencyCode = string;
export type SettlementCurrency = CurrencyCode;
export type CurrencyDecimalsMap = Readonly<Record<string, number>>;

export const DEFAULT_CURRENCY_DECIMALS: CurrencyDecimalsMap & {
  readonly USD: 9;
  readonly CNY: 9;
  readonly POINTS: 6;
} = {
  USD: 9,
  CNY: 9,
  POINTS: 6,
};

export const CURRENCY_DECIMALS = DEFAULT_CURRENCY_DECIMALS;

export const SERVICE_POINTS: SettlementCurrency = "POINTS";
export const MAX_LUA_SAFE_ATOMS = (1n << 52n) - 1n;

const CURRENCY_CODE_PATTERN = /^[A-Z]{3,8}$/;
const MAX_ATOMS = 10n ** 38n - 1n;
const USD_TO_POINTS_SCALE_DIVISOR =
  10n ** BigInt(DEFAULT_CURRENCY_DECIMALS.USD - DEFAULT_CURRENCY_DECIMALS.POINTS);

export function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x === 0n ? 1n : x;
}

function assertValidDecimals(decimals: number, label: string): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new RangeError(`${label} must be an integer between 0 and 18`);
  }
  return decimals;
}

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && CURRENCY_CODE_PATTERN.test(value);
}

export function isSettlementCurrency(value: unknown): value is SettlementCurrency {
  return isCurrencyCode(value);
}

export function currencyDecimals(currency: string, decimalsMap?: CurrencyDecimalsMap): number {
  if (!isCurrencyCode(currency)) {
    throw new TypeError(`Unsupported currency: ${String(currency)}`);
  }
  const fromMap =
    decimalsMap !== undefined && Object.hasOwn(decimalsMap, currency)
      ? decimalsMap[currency]
      : undefined;
  const resolved =
    fromMap !== undefined
      ? fromMap
      : Object.hasOwn(DEFAULT_CURRENCY_DECIMALS, currency)
        ? DEFAULT_CURRENCY_DECIMALS[currency]
        : undefined;
  if (resolved === undefined) {
    throw new TypeError(`Unsupported currency: ${String(currency)}`);
  }
  return assertValidDecimals(resolved, `decimals for ${currency}`);
}

export function isLuaSafeAtoms(atoms: bigint): boolean {
  return atoms >= -MAX_LUA_SAFE_ATOMS && atoms <= MAX_LUA_SAFE_ATOMS;
}

export function scaleRationalByDecimalsDiff(
  rate: { numerator: bigint; denominator: bigint },
  baseDecimals: number,
  quoteDecimals: number,
): { numerator: bigint; denominator: bigint } {
  if (rate.numerator < 0n) {
    throw new RangeError("rate.numerator must be nonnegative");
  }
  if (rate.denominator <= 0n) {
    throw new RangeError("rate.denominator must be positive");
  }
  assertValidDecimals(baseDecimals, "baseDecimals");
  assertValidDecimals(quoteDecimals, "quoteDecimals");
  if (rate.numerator === 0n) {
    return { numerator: 0n, denominator: 1n };
  }
  const diff = quoteDecimals - baseDecimals;
  const numerator = diff > 0 ? rate.numerator * 10n ** BigInt(diff) : rate.numerator;
  const denominator = diff < 0 ? rate.denominator * 10n ** BigInt(-diff) : rate.denominator;
  const divisor = gcdBigInt(numerator, denominator);
  return {
    numerator: numerator / divisor,
    denominator: denominator / divisor,
  };
}

export function convertAtomsWithFx(input: {
  atoms: bigint;
  rateNumerator: bigint;
  rateDenominator: bigint;
  baseDecimals: number;
  quoteDecimals: number;
  rounding?: "ceil" | "floor";
}): bigint {
  const { atoms, rateNumerator, rateDenominator, baseDecimals, quoteDecimals } = input;
  const rounding = input.rounding ?? "ceil";
  if (atoms < 0n) {
    throw new RangeError("atoms must be nonnegative");
  }
  if (rateNumerator <= 0n) {
    throw new RangeError("rateNumerator must be positive");
  }
  if (rateDenominator <= 0n) {
    throw new RangeError("rateDenominator must be positive");
  }
  if (rounding !== "ceil" && rounding !== "floor") {
    throw new TypeError(`Unsupported rounding mode: ${String(rounding)}`);
  }
  const effective = scaleRationalByDecimalsDiff(
    { numerator: rateNumerator, denominator: rateDenominator },
    baseDecimals,
    quoteDecimals,
  );
  if (atoms === 0n) return 0n;
  const scaled = atoms * effective.numerator;
  if (rounding === "floor") {
    return scaled / effective.denominator;
  }
  return (scaled + effective.denominator - 1n) / effective.denominator;
}

export function convertUsdToPointsAtoms(
  usdAtoms: bigint,
  pointsPerUsd: bigint,
  rounding: "ceil" | "floor" = "ceil",
): bigint {
  if (usdAtoms < 0n) {
    throw new RangeError("usdAtoms must be nonnegative");
  }
  if (pointsPerUsd <= 0n) {
    throw new RangeError("pointsPerUsd must be positive");
  }
  if (rounding !== "ceil" && rounding !== "floor") {
    throw new TypeError(`Unsupported rounding mode: ${String(rounding)}`);
  }
  if (usdAtoms === 0n) return 0n;
  const scaled = usdAtoms * pointsPerUsd;
  if (rounding === "floor") {
    return scaled / USD_TO_POINTS_SCALE_DIVISOR;
  }
  return (scaled + USD_TO_POINTS_SCALE_DIVISOR - 1n) / USD_TO_POINTS_SCALE_DIVISOR;
}

export function convertPointsToUsdAtoms(
  pointsAtoms: bigint,
  pointsPerUsd: bigint,
  rounding: "ceil" | "floor" = "floor",
): bigint {
  if (pointsAtoms < 0n) {
    throw new RangeError("pointsAtoms must be nonnegative");
  }
  if (pointsPerUsd <= 0n) {
    throw new RangeError("pointsPerUsd must be positive");
  }
  if (rounding !== "ceil" && rounding !== "floor") {
    throw new TypeError(`Unsupported rounding mode: ${String(rounding)}`);
  }
  if (pointsAtoms === 0n) return 0n;
  const scaled = pointsAtoms * USD_TO_POINTS_SCALE_DIVISOR;
  if (rounding === "ceil") {
    return (scaled + pointsPerUsd - 1n) / pointsPerUsd;
  }
  return scaled / pointsPerUsd;
}

export function applyCostMultiplierBps(atoms: bigint, costMultiplierBps: number): bigint {
  if (atoms <= 0n || costMultiplierBps === 10_000) return atoms;
  if (!Number.isSafeInteger(costMultiplierBps)) {
    throw new RangeError("costMultiplierBps must be a safe integer");
  }
  if (costMultiplierBps <= 0) return 0n;
  return (atoms * BigInt(costMultiplierBps) + 9_999n) / 10_000n;
}

export type CurrencyOrDecimals =
  | { currency: CurrencyCode; decimalsMap?: CurrencyDecimalsMap | undefined; decimals?: undefined }
  | { decimals: number; currency?: undefined; decimalsMap?: undefined };

export type ParseDecimalOptions = CurrencyOrDecimals & {
  allowNegative?: boolean;
  allowZero?: boolean;
};

export type FormatAtomsOptions = CurrencyOrDecimals & {
  fixedDecimals?: number;
  minDecimals?: number;
  trimTrailingZeros?: boolean;
};

function resolveDecimals(options: CurrencyOrDecimals): number {
  if (options === null || typeof options !== "object") {
    throw new TypeError("Explicit currency or decimals option is required");
  }
  if (options.currency !== undefined && options.decimals !== undefined) {
    throw new TypeError("Specify either currency or decimals, not both");
  }
  if (options.currency !== undefined) {
    return currencyDecimals(options.currency, options.decimalsMap);
  }
  if (options.decimals === undefined) {
    throw new TypeError("Explicit currency or decimals option is required");
  }
  return assertValidDecimals(options.decimals, "decimals");
}

export function parseDecimalToAtoms(raw: string, options: ParseDecimalOptions): string {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new TypeError("Amount must be a non-empty decimal string");
  }
  const decimals = resolveDecimals(options);
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(raw);
  if (!match) {
    throw new TypeError("Invalid decimal amount string");
  }
  const neg = match[1] === "-";
  const intPart = match[2]!;
  const fracPart = match[3] ?? "";
  if (fracPart.length > decimals) {
    throw new RangeError(`Decimal amount exceeds ${decimals} fractional digits`);
  }
  const paddedFrac = fracPart.padEnd(decimals, "0");
  const combined = BigInt(`${intPart}${paddedFrac}`);
  if (combined > MAX_ATOMS) {
    throw new RangeError("Amount exceeds NUMERIC(38,0)");
  }
  if (combined === 0n) {
    if (neg) throw new TypeError("Negative zero is not allowed");
    if (!options.allowZero) throw new RangeError("Amount must be non-zero");
    return "0";
  }
  if (neg && !options.allowNegative) {
    throw new RangeError("Negative amount is not allowed");
  }
  return neg ? `-${combined.toString()}` : combined.toString();
}

export function formatAtomsToDecimal(raw: string | bigint, options: FormatAtomsOptions): string {
  const decimals = resolveDecimals(options);
  let value: bigint;
  if (typeof raw === "bigint") {
    value = raw;
  } else {
    if (!/^-?(0|[1-9][0-9]*)$/.test(raw)) {
      throw new TypeError("Invalid integer atoms string");
    }
    value = BigInt(raw);
  }
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const intPart = (abs / scale).toString();
  if (decimals === 0) {
    return `${neg ? "-" : ""}${intPart}`;
  }
  let frac = (abs % scale).toString().padStart(decimals, "0");
  if (options.fixedDecimals !== undefined && Number.isFinite(options.fixedDecimals)) {
    const fixed = Math.min(decimals, Math.max(0, Math.trunc(options.fixedDecimals)));
    frac = frac.slice(0, fixed);
    return fixed === 0 ? `${neg ? "-" : ""}${intPart}` : `${neg ? "-" : ""}${intPart}.${frac}`;
  }
  if (options.trimTrailingZeros) {
    const rawMinDec =
      options.minDecimals !== undefined && Number.isFinite(options.minDecimals)
        ? options.minDecimals
        : 0;
    const minDec = Math.min(decimals, Math.max(0, Math.trunc(rawMinDec)));
    let end = frac.length;
    while (end > minDec && frac.charCodeAt(end - 1) === 48) end--;
    frac = frac.slice(0, end);
    return frac.length === 0
      ? `${neg ? "-" : ""}${intPart}`
      : `${neg ? "-" : ""}${intPart}.${frac}`;
  }
  return `${neg ? "-" : ""}${intPart}.${frac}`;
}
