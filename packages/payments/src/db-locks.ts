import type { HydratedOrgBalance, QuotaGuard } from "@gateway/billing";
import {
  type WalletGrantSource,
  type WalletTransactionGrantBreakdownItem,
  type WalletTransactionKind,
  fastUuidV7,
} from "@gateway/db";
import { MAX_LUA_SAFE_ATOMS, type SettlementCurrency, isLuaSafeAtoms } from "@gateway/kernel";
import type { SQL } from "bun";
import { failPayment } from "./types.ts";

export type StrRow<K extends string> = Record<K, string>;
export type LockedWallet = {
  organizationId: string;
  currency: SettlementCurrency;
  cashAtoms: bigint;
  balanceVersion: bigint;
  frozenDebt: boolean;
};

type WalR = StrRow<"organization_id" | "cash_atoms" | "balance_version"> & {
  currency: SettlementCurrency;
  frozen_debt: boolean;
};
type SnapR = StrRow<
  | "organization_id"
  | "cash_atoms"
  | "balance_version"
  | "hydrated_as_of_ms"
  | "grant_atoms"
  | "sub_atoms"
  | "next_expiry_ms"
> & { currency: SettlementCurrency; frozen_debt: boolean };

export const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const gb1 = (id: string, a: bigint): WalletTransactionGrantBreakdownItem[] => [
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
  for (const r of rows) {
    map.set(r.organization_id, {
      organizationId: r.organization_id,
      currency: r.currency,
      cashAtoms: toBigInt(r.cash_atoms, "c"),
      balanceVersion: toBigInt(r.balance_version, "v"),
      frozenDebt: r.frozen_debt,
    });
  }
  for (const id of sorted) if (!map.has(id)) failPayment("WALLET_NOT_FOUND", `Missing ${id}`, 404);
  return map;
}

export async function readOrgBalancesInTx(
  tx: SQL,
  orgIds: readonly string[],
  asOfMs = Date.now(),
): Promise<HydratedOrgBalance[]> {
  if (!orgIds.length) return [];
  const safeMs = Math.max(0, Math.trunc(asOfMs)).toString();
  const filter = tx.array([...new Set(orgIds)].sort(cmpAsc), "UUID");
  const rows = await tx<SnapR[]>`
    WITH eff AS (SELECT CEIL(EXTRACT(EPOCH FROM GREATEST(now(), to_timestamp(${safeMs}::numeric / 1000))) * 1000)::bigint AS ts_ms),
    eff_ts AS (SELECT ts_ms, to_timestamp(ts_ms::numeric / 1000) AS ts FROM eff)
    SELECT w.organization_id, w.currency, w.cash_atoms::text, w.balance_version::text, w.frozen_debt, eff_ts.ts_ms::text AS hydrated_as_of_ms,
      coalesce(g.ga, 0)::text AS grant_atoms, coalesce(s.sa, 0)::text AS sub_atoms, coalesce(LEAST(g.ng, s.ns), 0)::text AS next_expiry_ms
    FROM public.wallets w CROSS JOIN eff_ts
    LEFT JOIN LATERAL (SELECT coalesce(sum(wg.remaining_atoms), 0)::bigint AS ga, min(CASE WHEN wg.expires_at IS NOT NULL THEN CEIL(EXTRACT(EPOCH FROM wg.expires_at) * 1000)::bigint END) AS ng FROM public.wallet_grants wg WHERE wg.organization_id = w.organization_id AND wg.remaining_atoms > 0 AND (wg.expires_at IS NULL OR wg.expires_at > eff_ts.ts)) g ON true
    LEFT JOIN LATERAL (SELECT coalesce(sum(sub.remaining_atoms), 0)::bigint AS sa, min(CEIL(EXTRACT(EPOCH FROM sub.period_end) * 1000)::bigint) AS ns FROM public.subscriptions sub WHERE sub.organization_id = w.organization_id AND sub.status = 'ACTIVE' AND sub.remaining_atoms > 0 AND sub.period_end > eff_ts.ts) s ON true
    WHERE w.organization_id = ANY(${filter}::uuid[]) ORDER BY w.organization_id ASC`;
  return rows.map((r) => {
    const [cashAtoms, grantAtoms, subscriptionAtoms] = [
      toBigInt(r.cash_atoms, "c"),
      toBigInt(r.grant_atoms, "g"),
      toBigInt(r.sub_atoms, "s"),
    ];
    const frozenDebt = r.frozen_debt === true || cashAtoms < 0n;
    const exactAvailAtoms = frozenDebt ? 0n : cashAtoms + grantAtoms + subscriptionAtoms;
    assertLuaSafe(exactAvailAtoms, "exactAvailAtoms");
    return {
      organizationId: r.organization_id,
      currency: r.currency,
      cashAtoms,
      grantAtoms,
      subscriptionAtoms,
      exactAvailAtoms,
      balanceVersion: toBigInt(r.balance_version, "v"),
      hydratedAsOfMs: Number(r.hydrated_as_of_ms),
      frozenDebt,
      nextExpiryMs: Number(r.next_expiry_ms),
    };
  });
}

export async function insertWalletGrantInTx(
  tx: SQL,
  w: LockedWallet,
  src: WalletGrantSource,
  amt: bigint,
  exp?: string | null,
  refId?: string | null,
) {
  const [r]: StrRow<"id">[] =
    await tx`INSERT INTO public.wallet_grants (organization_id, currency, source, initial_atoms, remaining_atoms, expires_at, reference_id) VALUES (${w.organizationId}::uuid, ${w.currency}, ${src}, ${`${amt}`}::bigint, ${`${amt}`}::bigint, ${exp ?? null}::timestamptz, ${refId ?? null}) RETURNING id`;
  return r!.id;
}

export async function applyWalletDeltaInTx(
  tx: SQL,
  w: LockedWallet,
  idem: string,
  kind: WalletTransactionKind,
  [sub, grant, cash]: [bigint, bigint, bigint],
  o: {
    gb?: readonly WalletTransactionGrantBreakdownItem[];
    subId?: string | null;
    ref?: [string, string | null];
    skipWallet?: boolean;
  } = {},
) {
  w.balanceVersion += 1n;
  w.cashAtoms += cash;
  if (!o.skipWallet) {
    await tx`UPDATE public.wallets SET cash_atoms = cash_atoms + ${`${cash}`}::bigint, balance_version = ${`${w.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${w.organizationId}::uuid`;
  }
  const id = fastUuidV7();
  await tx`INSERT INTO public.wallet_transactions (id, organization_id, idempotency_key, kind, currency, sub_delta_atoms, grant_delta_atoms, cash_delta_atoms, grant_breakdown, subscription_id, reference_type, reference_id, balance_version) VALUES (${id}::uuid, ${w.organizationId}::uuid, ${idem}, ${kind}, ${w.currency}, ${`${sub}`}::bigint, ${`${grant}`}::bigint, ${`${cash}`}::bigint, ${tx.json(o.gb ?? [])}, ${o.subId ?? null}::uuid, ${o.ref?.[0] ?? null}, ${o.ref?.[1] ?? null}, ${`${w.balanceVersion}`}::bigint)`;
  return id;
}

export async function syncQuotaSnapshots(
  qg: QuotaGuard | null | undefined,
  snaps: readonly HydratedOrgBalance[],
) {
  if (qg && snaps.length) await Promise.all(snaps.map((s) => qg.syncBalance(s)));
}

export function extractPgCode(err: unknown): string | undefined {
  for (let c = err; c && typeof c === "object"; c = (c as { cause?: unknown }).cause) {
    const r = c as Record<string, unknown>;
    if (typeof r.errno === "string" && r.errno.length) return r.errno;
    if (typeof r.code === "string" && /^[0-9A-Z]{5}$/.test(r.code)) return r.code;
  }
  return undefined;
}
