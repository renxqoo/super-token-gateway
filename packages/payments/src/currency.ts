import {
  type ActiveFxRateEntry,
  type SettlementCurrency,
  convertAtomsByActiveFx,
  convertPointsToUsdAtoms,
  convertUsdToPointsAtoms,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { type CommerceSettings, failPayment } from "./types.ts";

export type CurrencyMetadata = {
  code: string;
  decimals: number;
  minorDigits: number;
  fiatPaymentEnabled: boolean;
  settlementEnabled: boolean;
};

export type ActiveFxRate = {
  id: string;
  baseCurrency: string;
  quoteCurrency: string;
  rateNumerator: bigint;
  rateDenominator: bigint;
};

export type FxCreditConversionResult = {
  creditAtoms: bigint;
  fxRateVersionId: string | null;
  fxRateSnapshot: string | null;
};

type CurrencyRow = {
  code: string;
  decimals: number;
  minor_digits: number;
  fiat_payment_enabled: boolean;
  settlement_enabled: boolean;
};

type FxRateVersionRow = {
  id: string;
  base_currency: string;
  quote_currency: string;
  rate_numerator: string;
  rate_denominator: string;
};

export const DEFAULT_POINTS_PER_USD = 1_000n;
const BASIS_POINTS_DENOMINATOR = 10_000n;

function unquoteString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().replace(/^"|"$/g, "") : "";
}

function parsePositiveBigInt(raw: unknown, fallback: bigint): bigint {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "bigint" && raw > 0n) return raw;
  const text = unquoteString(raw);
  return /^[1-9]\d*$/.test(text) ? BigInt(text) : fallback;
}

function parseBasisPoints(raw: unknown, fallback: number): number {
  const text = unquoteString(raw);
  const parsed =
    typeof raw === "number" && Number.isInteger(raw) ? raw : /^\d+$/.test(text) ? Number(text) : -1;
  return parsed >= 0 && parsed <= 10_000 ? parsed : fallback;
}

function toActiveFxRateEntry(rate: ActiveFxRate): ActiveFxRateEntry {
  return {
    base_currency: rate.baseCurrency,
    quote_currency: rate.quoteCurrency,
    rate_numerator: rate.rateNumerator.toString(),
    rate_denominator: rate.rateDenominator.toString(),
  };
}

export async function readCommerceSettings(sql: SQL): Promise<CommerceSettings> {
  const rows: { key: string; value: unknown }[] =
    await sql`SELECT key, value FROM public.platform_settings WHERE key IN ('points_per_usd', 'referral_rate_bps')`;
  const settings: CommerceSettings = {
    pointsPerUsd: DEFAULT_POINTS_PER_USD,
    referralRateBps: 0,
  };
  for (const row of rows) {
    let parsedValue = row.value;
    if (typeof parsedValue === "string") {
      try {
        parsedValue = JSON.parse(parsedValue);
      } catch {}
    }
    if (row.key === "points_per_usd") {
      settings.pointsPerUsd = parsePositiveBigInt(parsedValue, DEFAULT_POINTS_PER_USD);
    } else if (row.key === "referral_rate_bps") {
      settings.referralRateBps = parseBasisPoints(parsedValue, 0);
    }
  }
  return settings;
}

export function convertReferralRewardAtoms(
  baseAtoms: bigint,
  srcCur: SettlementCurrency,
  dstCur: SettlementCurrency,
  rateBps: number,
  pointsPerUsd: bigint,
): bigint {
  if (baseAtoms <= 0n || rateBps <= 0) return 0n;
  if (!Number.isInteger(rateBps) || rateBps > 10_000) {
    failPayment("INVALID_REFERRAL_RATE", "Invalid referral_rate_bps");
  }
  const sourceRewardAtoms = (baseAtoms * BigInt(rateBps)) / BASIS_POINTS_DENOMINATOR;
  if (sourceRewardAtoms <= 0n || srcCur === dstCur) return sourceRewardAtoms;
  return srcCur === "USD"
    ? convertUsdToPointsAtoms(sourceRewardAtoms, pointsPerUsd, "floor")
    : convertPointsToUsdAtoms(sourceRewardAtoms, pointsPerUsd, "floor");
}

export async function readCurrencyMetadata(
  sql: SQL,
  code: string,
): Promise<CurrencyMetadata | null> {
  const [row]: CurrencyRow[] =
    await sql`SELECT code, decimals, minor_digits, fiat_payment_enabled, settlement_enabled FROM public.currencies WHERE code = ${code}`;
  if (!row) return null;
  return {
    code: row.code,
    decimals: Number(row.decimals),
    minorDigits: Number(row.minor_digits),
    fiatPaymentEnabled: Boolean(row.fiat_payment_enabled),
    settlementEnabled: Boolean(row.settlement_enabled),
  };
}

export async function findActiveFxRate(
  sql: SQL,
  baseCurrency: string,
  quoteCurrency: string,
  atIso?: string,
): Promise<ActiveFxRate | null> {
  const effectiveAt = atIso ?? new Date().toISOString();
  const [row]: FxRateVersionRow[] = await sql`
    SELECT id, base_currency, quote_currency, rate_numerator::text, rate_denominator::text
    FROM public.fx_rate_versions
    WHERE base_currency = ${baseCurrency}
      AND quote_currency = ${quoteCurrency}
      AND cancelled_at IS NULL
      AND effective_from <= ${effectiveAt}::timestamptz
      AND (effective_to IS NULL OR effective_to > ${effectiveAt}::timestamptz)
    ORDER BY effective_from DESC
    LIMIT 1
  `;
  if (!row) return null;
  return {
    id: row.id,
    baseCurrency: row.base_currency,
    quoteCurrency: row.quote_currency,
    rateNumerator: BigInt(row.rate_numerator),
    rateDenominator: BigInt(row.rate_denominator),
  };
}

export async function fiatCentsToCreditAtomsWithFx(
  sql: SQL,
  input: {
    fiatCurrency: string;
    fiatAmountCents: number;
    creditCurrency: SettlementCurrency;
    atIso?: string;
  },
): Promise<FxCreditConversionResult> {
  if (!Number.isSafeInteger(input.fiatAmountCents) || input.fiatAmountCents <= 0) {
    failPayment("INVALID_AMOUNT", "fiatAmountCents must be positive");
  }
  const [fiatMeta, creditMeta] = await Promise.all([
    readCurrencyMetadata(sql, input.fiatCurrency),
    readCurrencyMetadata(sql, input.creditCurrency),
  ]);
  if (!fiatMeta || !fiatMeta.fiatPaymentEnabled) {
    failPayment("UNSUPPORTED_FIAT_CURRENCY", `Unsupported fiat: ${input.fiatCurrency}`);
  }
  if (!creditMeta || !creditMeta.settlementEnabled) {
    failPayment(
      "UNSUPPORTED_SETTLEMENT_CURRENCY",
      `Unsupported settlement currency: ${input.creditCurrency}`,
    );
  }
  if (fiatMeta.decimals < fiatMeta.minorDigits) {
    failPayment("INVALID_CURRENCY_CONFIG", `Invalid decimals for ${fiatMeta.code}`, 500);
  }
  const fiatAtoms =
    BigInt(input.fiatAmountCents) * 10n ** BigInt(fiatMeta.decimals - fiatMeta.minorDigits);
  if (input.fiatCurrency === input.creditCurrency) {
    return {
      creditAtoms: fiatAtoms,
      fxRateVersionId: null,
      fxRateSnapshot: null,
    };
  }
  const fxRate = await findActiveFxRate(sql, input.fiatCurrency, input.creditCurrency, input.atIso);
  if (!fxRate) {
    failPayment(
      "FX_RATE_UNAVAILABLE",
      `No active FX rate for ${input.fiatCurrency} -> ${input.creditCurrency}`,
      503,
    );
  }
  const creditAtoms = convertAtomsByActiveFx({
    atoms: fiatAtoms,
    fromCurrency: input.fiatCurrency,
    toCurrency: input.creditCurrency,
    fxRows: [toActiveFxRateEntry(fxRate)],
    decimalsMap: {
      [fiatMeta.code]: fiatMeta.decimals,
      [creditMeta.code]: creditMeta.decimals,
    },
    allowInverse: false,
    pivotCurrency: null,
    rounding: "floor",
  });
  if (creditAtoms === null) {
    failPayment(
      "FX_RATE_UNAVAILABLE",
      `No active FX rate for ${input.fiatCurrency} -> ${input.creditCurrency}`,
      503,
    );
  }
  return {
    creditAtoms,
    fxRateVersionId: fxRate.id,
    fxRateSnapshot: `${fxRate.rateNumerator}/${fxRate.rateDenominator}`,
  };
}

export async function convertReferralRewardAtomsWithFx(
  sql: SQL,
  input: {
    baseAtoms: bigint;
    srcCur: SettlementCurrency;
    dstCur: SettlementCurrency;
    rateBps: number;
    pointsPerUsd: bigint;
    atIso?: string;
  },
): Promise<bigint> {
  if (input.baseAtoms <= 0n || input.rateBps <= 0) return 0n;
  if (!Number.isInteger(input.rateBps) || input.rateBps > 10_000) {
    failPayment("INVALID_REFERRAL_RATE", "Invalid referral_rate_bps");
  }
  const sourceRewardAtoms = (input.baseAtoms * BigInt(input.rateBps)) / BASIS_POINTS_DENOMINATOR;
  if (sourceRewardAtoms <= 0n || input.srcCur === input.dstCur) return sourceRewardAtoms;

  const [sourceMeta, targetMeta] = await Promise.all([
    readCurrencyMetadata(sql, input.srcCur),
    readCurrencyMetadata(sql, input.dstCur),
  ]);
  const fxRows: ActiveFxRateEntry[] = [];
  if (sourceMeta && targetMeta) {
    const directRate = await findActiveFxRate(sql, input.srcCur, input.dstCur, input.atIso);
    if (directRate) {
      fxRows.push(toActiveFxRateEntry(directRate));
    } else if (input.srcCur === "POINTS") {
      const inverseRate = await findActiveFxRate(sql, input.dstCur, "POINTS", input.atIso);
      if (inverseRate) {
        fxRows.push(toActiveFxRateEntry(inverseRate));
      }
    }
  }
  const decimalsMap =
    sourceMeta && targetMeta
      ? { [sourceMeta.code]: sourceMeta.decimals, [targetMeta.code]: targetMeta.decimals }
      : undefined;

  const convertedAtoms = convertAtomsByActiveFx({
    atoms: sourceRewardAtoms,
    fromCurrency: input.srcCur,
    toCurrency: input.dstCur,
    fxRows,
    decimalsMap,
    allowInverse: input.srcCur === "POINTS",
    pivotCurrency: null,
    rounding: "floor",
    pointsPerUsdFallback: input.pointsPerUsd,
  });
  if (convertedAtoms !== null) return convertedAtoms;

  failPayment(
    "FX_RATE_UNAVAILABLE",
    `No active FX rate for ${input.srcCur} -> ${input.dstCur}`,
    503,
  );
}
