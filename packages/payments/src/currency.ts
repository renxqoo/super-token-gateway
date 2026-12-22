import type * as DB from "@gateway/db";
import {
  type SettlementCurrency,
  convertAtomsWithFx,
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

type FxRow = {
  id: string;
  base_currency: string;
  quote_currency: string;
  rate_numerator: string;
  rate_denominator: string;
};

export const DEFAULT_POINTS_PER_USD = 1_000n;
export const DEFAULT_CNY_PER_USD_BPS = 72_000n;
const [USD_ATOMS_PER_CENT, BPS] = [10_000_000n, 10_000n];

const unquote = (raw: unknown) => (typeof raw === "string" ? raw.trim().replace(/^"|"$/g, "") : "");
function parsePosBig(raw: unknown, fb: bigint): bigint {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "bigint" && raw > 0n) return raw;
  const s = unquote(raw);
  return /^[1-9]\d*$/.test(s) ? BigInt(s) : fb;
}
function parseBps(raw: unknown, fb: number): number {
  const s = unquote(raw);
  const n =
    typeof raw === "number" && Number.isInteger(raw) ? raw : /^\d+$/.test(s) ? Number(s) : -1;
  return n >= 0 && n <= 10_000 ? n : fb;
}

export async function readCommerceSettings(sql: SQL): Promise<CommerceSettings> {
  const rows: { key: string; value: unknown }[] =
    await sql`SELECT key, value FROM public.platform_settings WHERE key IN ('points_per_usd', 'referral_rate_bps', 'cny_per_usd_bps')`;
  const out: CommerceSettings = {
    pointsPerUsd: DEFAULT_POINTS_PER_USD,
    referralRateBps: 0,
    cnyPerUsdBps: DEFAULT_CNY_PER_USD_BPS,
  };
  for (const r of rows) {
    let v = r.value;
    if (typeof v === "string")
      try {
        v = JSON.parse(v);
      } catch {}
    if (r.key === "points_per_usd") out.pointsPerUsd = parsePosBig(v, DEFAULT_POINTS_PER_USD);
    else if (r.key === "referral_rate_bps") out.referralRateBps = parseBps(v, 0);
    else if (r.key === "cny_per_usd_bps")
      out.cnyPerUsdBps = parsePosBig(v, DEFAULT_CNY_PER_USD_BPS);
  }
  return out;
}

export function fiatCentsToUsdAtoms(
  fiat: DB.FiatCurrency,
  cents: number,
  cnyPerUsdBps = DEFAULT_CNY_PER_USD_BPS,
) {
  if (!Number.isSafeInteger(cents) || cents <= 0)
    failPayment("INVALID_AMOUNT", "fiatAmountCents must be positive");
  if (cnyPerUsdBps <= 0n)
    failPayment("INVALID_EXCHANGE_RATE", "cnyPerUsdBps must be positive", 500);
  if (fiat === "USD") return BigInt(cents) * USD_ATOMS_PER_CENT;
  if (fiat === "CNY") return (BigInt(cents) * USD_ATOMS_PER_CENT * BPS) / cnyPerUsdBps;
  failPayment("UNSUPPORTED_FIAT_CURRENCY", `Unsupported fiat: ${String(fiat)}`);
}

export function fiatCentsToCreditAtoms(
  fiat: DB.FiatCurrency,
  cents: number,
  cur: SettlementCurrency,
  s: Pick<CommerceSettings, "pointsPerUsd" | "cnyPerUsdBps">,
) {
  const usd = fiatCentsToUsdAtoms(fiat, cents, s.cnyPerUsdBps);
  return cur === "USD" ? usd : convertUsdToPointsAtoms(usd, s.pointsPerUsd, "floor");
}

export function convertReferralRewardAtoms(
  baseAtoms: bigint,
  srcCur: SettlementCurrency,
  dstCur: SettlementCurrency,
  rateBps: number,
  pointsPerUsd: bigint,
) {
  if (baseAtoms <= 0n || rateBps <= 0) return 0n;
  if (!Number.isInteger(rateBps) || rateBps > 10_000)
    failPayment("INVALID_REFERRAL_RATE", "Invalid referral_rate_bps");
  const src = (baseAtoms * BigInt(rateBps)) / BPS;
  if (src <= 0n || srcCur === dstCur) return src;
  return srcCur === "USD"
    ? convertUsdToPointsAtoms(src, pointsPerUsd, "floor")
    : convertPointsToUsdAtoms(src, pointsPerUsd, "floor");
}

export async function readCurrencyMetadata(
  sql: SQL,
  code: string,
): Promise<CurrencyMetadata | null> {
  const [r]: CurrencyRow[] =
    await sql`SELECT code, decimals, minor_digits, fiat_payment_enabled, settlement_enabled FROM public.currencies WHERE code = ${code}`;
  if (!r) return null;
  return {
    code: r.code,
    decimals: Number(r.decimals),
    minorDigits: Number(r.minor_digits),
    fiatPaymentEnabled: Boolean(r.fiat_payment_enabled),
    settlementEnabled: Boolean(r.settlement_enabled),
  };
}

export async function findActiveFxRate(
  sql: SQL,
  baseCurrency: string,
  quoteCurrency: string,
  atIso?: string,
): Promise<ActiveFxRate | null> {
  const at = atIso ?? new Date().toISOString();
  const [r]: FxRow[] = await sql`
    SELECT id, base_currency, quote_currency, rate_numerator::text, rate_denominator::text
    FROM public.fx_rate_versions
    WHERE base_currency = ${baseCurrency}
      AND quote_currency = ${quoteCurrency}
      AND cancelled_at IS NULL
      AND effective_from <= ${at}::timestamptz
      AND (effective_to IS NULL OR effective_to > ${at}::timestamptz)
    ORDER BY effective_from DESC
    LIMIT 1
  `;
  if (!r) return null;
  return {
    id: r.id,
    baseCurrency: r.base_currency,
    quoteCurrency: r.quote_currency,
    rateNumerator: BigInt(r.rate_numerator),
    rateDenominator: BigInt(r.rate_denominator),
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
  if (!Number.isSafeInteger(input.fiatAmountCents) || input.fiatAmountCents <= 0)
    failPayment("INVALID_AMOUNT", "fiatAmountCents must be positive");
  const [fiatMeta, creditMeta] = await Promise.all([
    readCurrencyMetadata(sql, input.fiatCurrency),
    readCurrencyMetadata(sql, input.creditCurrency),
  ]);
  if (!fiatMeta || !fiatMeta.fiatPaymentEnabled)
    failPayment("UNSUPPORTED_FIAT_CURRENCY", `Unsupported fiat: ${input.fiatCurrency}`);
  if (!creditMeta || !creditMeta.settlementEnabled)
    failPayment(
      "UNSUPPORTED_SETTLEMENT_CURRENCY",
      `Unsupported settlement currency: ${input.creditCurrency}`,
    );
  if (fiatMeta.decimals < fiatMeta.minorDigits)
    failPayment("INVALID_CURRENCY_CONFIG", `Invalid decimals for ${fiatMeta.code}`, 500);
  const fiatAtoms =
    BigInt(input.fiatAmountCents) * 10n ** BigInt(fiatMeta.decimals - fiatMeta.minorDigits);
  if (input.fiatCurrency === input.creditCurrency) {
    return {
      creditAtoms: fiatAtoms,
      fxRateVersionId: null,
      fxRateSnapshot: null,
    };
  }
  const fx = await findActiveFxRate(sql, input.fiatCurrency, input.creditCurrency, input.atIso);
  if (!fx)
    failPayment(
      "FX_RATE_UNAVAILABLE",
      `No active FX rate for ${input.fiatCurrency} -> ${input.creditCurrency}`,
      503,
    );
  const creditAtoms = convertAtomsWithFx({
    atoms: fiatAtoms,
    rateNumerator: fx.rateNumerator,
    rateDenominator: fx.rateDenominator,
    baseDecimals: fiatMeta.decimals,
    quoteDecimals: creditMeta.decimals,
    rounding: "floor",
  });
  return {
    creditAtoms,
    fxRateVersionId: fx.id,
    fxRateSnapshot: `${fx.rateNumerator}/${fx.rateDenominator}`,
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
  if (!Number.isInteger(input.rateBps) || input.rateBps > 10_000)
    failPayment("INVALID_REFERRAL_RATE", "Invalid referral_rate_bps");
  const src = (input.baseAtoms * BigInt(input.rateBps)) / BPS;
  if (src <= 0n || input.srcCur === input.dstCur) return src;
  const [srcMeta, dstMeta] = await Promise.all([
    readCurrencyMetadata(sql, input.srcCur),
    readCurrencyMetadata(sql, input.dstCur),
  ]);
  if (srcMeta && dstMeta) {
    const direct = await findActiveFxRate(sql, input.srcCur, input.dstCur, input.atIso);
    if (direct) {
      return convertAtomsWithFx({
        atoms: src,
        rateNumerator: direct.rateNumerator,
        rateDenominator: direct.rateDenominator,
        baseDecimals: srcMeta.decimals,
        quoteDecimals: dstMeta.decimals,
        rounding: "floor",
      });
    }
    if (input.srcCur === "POINTS") {
      const inverse = await findActiveFxRate(sql, input.dstCur, "POINTS", input.atIso);
      if (inverse) {
        return convertAtomsWithFx({
          atoms: src,
          rateNumerator: inverse.rateDenominator,
          rateDenominator: inverse.rateNumerator,
          baseDecimals: srcMeta.decimals,
          quoteDecimals: dstMeta.decimals,
          rounding: "floor",
        });
      }
    }
  }
  if (
    (input.srcCur === "USD" && input.dstCur === "POINTS") ||
    (input.srcCur === "POINTS" && input.dstCur === "USD")
  ) {
    return convertReferralRewardAtoms(
      input.baseAtoms,
      input.srcCur,
      input.dstCur,
      input.rateBps,
      input.pointsPerUsd,
    );
  }
  failPayment(
    "FX_RATE_UNAVAILABLE",
    `No active FX rate for ${input.srcCur} -> ${input.dstCur}`,
    503,
  );
}
