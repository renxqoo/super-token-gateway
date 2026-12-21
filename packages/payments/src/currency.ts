import type { FiatCurrency } from "@gateway/db";
import {
  type SettlementCurrency,
  convertPointsToUsdAtoms,
  convertUsdToPointsAtoms,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { type CommerceSettings, failPayment } from "./types.ts";

export const DEFAULT_POINTS_PER_USD = 1_000n;
export const DEFAULT_CNY_PER_USD_BPS = 72_000n;
const USD_ATOMS_PER_CENT = 10_000_000n;
const BPS = 10_000n;

function parsePosBig(raw: unknown, fb: bigint): bigint {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "bigint" && raw > 0n) return raw;
  const s = typeof raw === "string" ? raw.trim().replace(/^"|"$/g, "") : "";
  return /^[1-9]\d*$/.test(s) ? BigInt(s) : fb;
}

function parseBps(raw: unknown, fb: number): number {
  const s = typeof raw === "string" ? raw.trim().replace(/^"|"$/g, "") : "";
  const n =
    typeof raw === "number" && Number.isInteger(raw) ? raw : /^\d+$/.test(s) ? Number(s) : -1;
  return n >= 0 && n <= 10_000 ? n : fb;
}

export async function readCommerceSettings(sql: SQL): Promise<CommerceSettings> {
  const rows: { key: string; value: unknown }[] =
    await sql`SELECT key, value FROM public.platform_settings WHERE key IN ('points_per_usd', 'referral_rate_bps', 'cny_per_usd_bps')`;
  let pointsPerUsd = DEFAULT_POINTS_PER_USD;
  let referralRateBps = 0;
  let cnyPerUsdBps = DEFAULT_CNY_PER_USD_BPS;
  for (const r of rows) {
    let v = r.value;
    if (typeof v === "string") {
      try {
        v = JSON.parse(v);
      } catch {
        v = r.value;
      }
    }
    if (r.key === "points_per_usd") pointsPerUsd = parsePosBig(v, DEFAULT_POINTS_PER_USD);
    else if (r.key === "referral_rate_bps") referralRateBps = parseBps(v, 0);
    else if (r.key === "cny_per_usd_bps") cnyPerUsdBps = parsePosBig(v, DEFAULT_CNY_PER_USD_BPS);
  }
  return { pointsPerUsd, referralRateBps, cnyPerUsdBps };
}

export function fiatCentsToUsdAtoms(
  fiat: FiatCurrency,
  cents: number,
  cnyPerUsdBps = DEFAULT_CNY_PER_USD_BPS,
): bigint {
  if (!Number.isSafeInteger(cents) || cents <= 0)
    failPayment("INVALID_AMOUNT", "fiatAmountCents must be positive");
  if (cnyPerUsdBps <= 0n)
    failPayment("INVALID_EXCHANGE_RATE", "cnyPerUsdBps must be positive", 500);
  if (fiat === "USD") return BigInt(cents) * USD_ATOMS_PER_CENT;
  if (fiat === "CNY") return (BigInt(cents) * USD_ATOMS_PER_CENT * BPS) / cnyPerUsdBps;
  failPayment("UNSUPPORTED_FIAT_CURRENCY", `Unsupported fiat: ${String(fiat)}`);
}

export function fiatCentsToCreditAtoms(
  fiat: FiatCurrency,
  cents: number,
  creditCurrency: SettlementCurrency,
  s: Pick<CommerceSettings, "pointsPerUsd" | "cnyPerUsdBps">,
): bigint {
  const usd = fiatCentsToUsdAtoms(fiat, cents, s.cnyPerUsdBps);
  return creditCurrency === "USD" ? usd : convertUsdToPointsAtoms(usd, s.pointsPerUsd, "floor");
}

export function convertReferralRewardAtoms(
  baseAtoms: bigint,
  srcCur: SettlementCurrency,
  dstCur: SettlementCurrency,
  rateBps: number,
  pointsPerUsd: bigint,
): bigint {
  if (baseAtoms <= 0n || rateBps <= 0) return 0n;
  if (!Number.isInteger(rateBps) || rateBps > 10_000)
    failPayment("INVALID_REFERRAL_RATE", "Invalid referral_rate_bps");
  const src = (baseAtoms * BigInt(rateBps)) / BPS;
  if (src <= 0n || srcCur === dstCur) return src;
  return srcCur === "USD"
    ? convertUsdToPointsAtoms(src, pointsPerUsd, "floor")
    : convertPointsToUsdAtoms(src, pointsPerUsd, "floor");
}
