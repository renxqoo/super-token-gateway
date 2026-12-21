import { type HydratedOrgBalance, type QuotaGuard, hydrateOrgBalance } from "@gateway/billing";
import type * as DB from "@gateway/db";
import { fastUuidV7 } from "@gateway/db";
import { MAX_LUA_SAFE_ATOMS, type SettlementCurrency, isLuaSafeAtoms } from "@gateway/kernel";
import type { SQL } from "bun";
import { failPayment } from "./types.ts";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type StrRow<K extends string> = Record<K, string>;
export type LockedWallet = {
  organizationId: string;
  currency: SettlementCurrency;
  cashAtoms: bigint;
  balanceVersion: bigint;
  frozenDebt: boolean;
};
export type DeltaOpt = {
  gb?: readonly DB.WalletTransactionGrantBreakdownItem[];
  subId?: string | null;
  ref?: [string, string | null];
  skipWallet?: boolean;
};
export class RelockRetryError extends Error {
  constructor(public readonly additionalOrgIds: readonly string[]) {
    super("RelockRetry");
  }
}
type WalR = StrRow<"organization_id" | "cash_atoms" | "balance_version"> & {
  currency: SettlementCurrency;
  frozen_debt: boolean;
};

export const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
export const ceilProp = (t: bigint, p: bigint, w: bigint) =>
  t <= 0n || p <= 0n ? 0n : w <= 0n || p >= w ? t : (t * p + w - 1n) / w;
export const gb1 = (id: string, a: bigint): DB.WalletTransactionGrantBreakdownItem[] => [
  { grant_id: id, delta_atoms: `${a}` },
];

export function toBigInt(raw: unknown, field: string): bigint {
  if (typeof raw === "bigint") return raw;
  if (typeof raw === "number" && Number.isInteger(raw)) return BigInt(raw);
  if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) return BigInt(raw.trim());
  failPayment("INVALID_STATE", `Invalid integer for ${field}`, 500);
}

export function assertLuaSafe(atoms: bigint, field: string): void {
  if (!isLuaSafeAtoms(atoms))
    failPayment("ATOMS_OVERFLOW", `${field} exceeds ${MAX_LUA_SAFE_ATOMS}`, 422);
}

export async function lockWalletsAscInTx(tx: SQL, orgIds: readonly string[]) {
  const sorted = [...new Set(orgIds)].sort(cmpAsc);
  const map = new Map<string, LockedWallet>();
  if (!sorted.length) return map;
  const rows: WalR[] =
    await tx`SELECT organization_id, currency, cash_atoms::text, balance_version::text, frozen_debt FROM public.wallets WHERE organization_id = ANY(${tx.array(sorted, "UUID")}) ORDER BY organization_id ASC FOR UPDATE`;
  for (const r of rows)
    map.set(r.organization_id, {
      organizationId: r.organization_id,
      currency: r.currency,
      cashAtoms: toBigInt(r.cash_atoms, "c"),
      balanceVersion: toBigInt(r.balance_version, "v"),
      frozenDebt: r.frozen_debt,
    });
  for (const id of sorted) if (!map.has(id)) failPayment("WALLET_NOT_FOUND", `Missing ${id}`, 404);
  return map;
}

export async function insertWalletGrantInTx(
  tx: SQL,
  w: LockedWallet,
  src: DB.WalletGrantSource,
  amt: bigint,
  exp?: string | null,
  refId?: string | null,
) {
  const [r]: StrRow<"id">[] =
    await tx`INSERT INTO public.wallet_grants (organization_id, currency, source, initial_atoms, remaining_atoms, expires_at, reference_id) VALUES (${w.organizationId}::uuid, ${w.currency}, ${src}, ${`${amt}`}::bigint, ${`${amt}`}::bigint, ${exp ?? null}::timestamptz, ${refId ?? null}) RETURNING id`;
  return r!.id;
}

export async function bumpWalletVersionInTx(tx: SQL, w: LockedWallet) {
  w.balanceVersion += 1n;
  await tx`UPDATE public.wallets SET balance_version = ${`${w.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${w.organizationId}::uuid`;
}

export async function applyWalletDeltaInTx(
  tx: SQL,
  w: LockedWallet,
  idem: string,
  kind: DB.WalletTransactionKind,
  [sub, grant, cash]: [bigint, bigint, bigint],
  o: DeltaOpt = {},
) {
  w.balanceVersion += 1n;
  w.cashAtoms += cash;
  if (!o.skipWallet)
    await tx`UPDATE public.wallets SET cash_atoms = cash_atoms + ${`${cash}`}::bigint, balance_version = ${`${w.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${w.organizationId}::uuid`;
  const id = fastUuidV7();
  await tx`INSERT INTO public.wallet_transactions (id, organization_id, idempotency_key, kind, currency, sub_delta_atoms, grant_delta_atoms, cash_delta_atoms, grant_breakdown, subscription_id, reference_type, reference_id, balance_version) VALUES (${id}::uuid, ${w.organizationId}::uuid, ${idem}, ${kind}, ${w.currency}, ${`${sub}`}::bigint, ${`${grant}`}::bigint, ${`${cash}`}::bigint, ${tx.json(o.gb ?? [])}, ${o.subId ?? null}::uuid, ${o.ref?.[0] ?? null}, ${o.ref?.[1] ?? null}, ${`${w.balanceVersion}`}::bigint)`;
  return id;
}

export async function withLockedWallets<T>(
  db: SQL,
  qg: QuotaGuard | null,
  initIds: readonly string[],
  fn: (tx: SQL, lk: Map<string, LockedWallet>) => Promise<{ val: T; touched: readonly string[] }>,
): Promise<{ val: T; snaps: HydratedOrgBalance[] }> {
  let ids = [...initIds];
  for (let i = 0; i < 3; i++) {
    try {
      const r = await db.begin("isolation level read committed", async (tx) =>
        fn(tx, await lockWalletsAscInTx(tx, ids)),
      );
      const snaps = r.touched.length
        ? await Promise.all([...new Set(r.touched)].map((id) => hydrateOrgBalance(db, id)))
        : [];
      if (qg && snaps.length) await Promise.all(snaps.map((s) => qg.syncBalance(s)));
      return { val: r.val, snaps };
    } catch (e) {
      if (!(e instanceof RelockRetryError)) throw e;
      ids = [...new Set([...ids, ...e.additionalOrgIds])];
    }
  }
  failPayment("RELOCK_EXHAUSTED", "Exceeded wallet relock retries", 409);
}

export function extractPgCode(err: unknown): string | undefined {
  for (let c = err; c && typeof c === "object"; c = (c as { cause?: unknown }).cause) {
    const r = c as Record<string, unknown>;
    if (typeof r.errno === "string" && r.errno.length) return r.errno;
    if (typeof r.code === "string" && /^[0-9A-Z]{5}$/.test(r.code)) return r.code;
  }
  return undefined;
}
