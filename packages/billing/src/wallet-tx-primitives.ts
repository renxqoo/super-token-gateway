import {
  type WalletGrantSource,
  type WalletTransactionGrantBreakdownItem,
  type WalletTransactionKind,
  fastUuidV7,
} from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readOrgBalanceInTx } from "./hydration.ts";
import {
  BillingError,
  type HydratedOrgBalance,
  type QuotaGuard,
  assertLuaSafeAtoms,
  cmpAsc,
  extractPgCode,
  minBig,
  toBigInt,
} from "./types.ts";

export { assertLuaSafeAtoms, cmpAsc, extractPgCode, minBig, toBigInt };

export type LockedWallet = {
  organizationId: string;
  currency: SettlementCurrency;
  cashAtoms: bigint;
  balanceVersion: bigint;
  frozenDebt: boolean;
};

export type WalletDeltaOptions = {
  grantBreakdown?: readonly WalletTransactionGrantBreakdownItem[] | undefined;
  subscriptionId?: string | null | undefined;
  reference?: readonly [string, string | null] | undefined;
  skipWalletUpdate?: boolean | undefined;
};

export type ExistingTransactionRow = {
  id: string;
  organization_id: string;
  cash_delta_atoms: string;
  grant_delta_atoms: string;
  grant_breakdown: WalletTransactionGrantBreakdownItem[] | string;
  subscription_id: string | null;
};

type LockedWalletRow = {
  organization_id: string;
  currency: SettlementCurrency;
  cash_atoms: string;
  balance_version: string;
  frozen_debt: boolean;
};

export function failBilling(code: string, message: string, httpStatus = 409): never {
  throw new BillingError(code, message, httpStatus);
}

export function firstGrantId(existingTx: ExistingTransactionRow): string | null {
  const breakdown =
    typeof existingTx.grant_breakdown === "string"
      ? (JSON.parse(existingTx.grant_breakdown) as WalletTransactionGrantBreakdownItem[])
      : existingTx.grant_breakdown;
  return breakdown[0]?.grant_id ?? null;
}

export function assertPositiveAtoms(atoms: bigint, field: string): void {
  if (atoms <= 0n) failBilling("INVALID_ARGUMENT", `${field} must be positive`, 400);
  assertLuaSafeAtoms(atoms, field);
}

export function singleGrantBreakdown(
  grantId: string,
  deltaAtoms: bigint,
): WalletTransactionGrantBreakdownItem[] {
  return [{ grant_id: grantId, delta_atoms: `${deltaAtoms}` }];
}

export function ceilProportion(total: bigint, part: bigint, whole: bigint): bigint {
  if (total <= 0n || part <= 0n) return 0n;
  if (whole <= 0n || part >= whole) return total;
  return (total * part + whole - 1n) / whole;
}

export async function syncBalanceSnapshots(
  quotaGuard: QuotaGuard | null | undefined,
  snapshots: readonly HydratedOrgBalance[],
): Promise<void> {
  if (quotaGuard && snapshots.length > 0) {
    await Promise.all(snapshots.map((snapshot) => quotaGuard.syncBalance(snapshot)));
  }
}

export async function lockWalletsAsc(
  tx: SQL,
  orgIds: readonly string[],
): Promise<Map<string, LockedWallet>> {
  const sortedOrgIds = [...new Set(orgIds)].sort(cmpAsc);
  const lockedByOrg = new Map<string, LockedWallet>();
  if (sortedOrgIds.length === 0) return lockedByOrg;
  const rows: LockedWalletRow[] =
    await tx`SELECT organization_id, currency, cash_atoms::text, balance_version::text, frozen_debt FROM public.wallets WHERE organization_id = ANY(${tx.array(sortedOrgIds, "UUID")}) ORDER BY organization_id ASC FOR UPDATE`;
  for (const row of rows) {
    lockedByOrg.set(row.organization_id, {
      organizationId: row.organization_id,
      currency: row.currency,
      cashAtoms: toBigInt(row.cash_atoms, "cash_atoms"),
      balanceVersion: toBigInt(row.balance_version, "balance_version"),
      frozenDebt: row.frozen_debt,
    });
  }
  for (const orgId of sortedOrgIds) {
    if (!lockedByOrg.has(orgId)) {
      failBilling("WALLET_NOT_FOUND", `Wallet missing: ${orgId}`, 404);
    }
  }
  return lockedByOrg;
}

export async function createWalletGrantInTx(
  tx: SQL,
  wallet: LockedWallet,
  source: WalletGrantSource,
  amountAtoms: bigint,
  expiresAt?: string | null,
  referenceId?: string | null,
): Promise<string> {
  const rows: { id: string }[] =
    await tx`INSERT INTO public.wallet_grants (organization_id, currency, source, initial_atoms, remaining_atoms, expires_at, reference_id) VALUES (${wallet.organizationId}::uuid, ${wallet.currency}, ${source}, ${`${amountAtoms}`}::bigint, ${`${amountAtoms}`}::bigint, ${expiresAt ?? null}::timestamptz, ${referenceId ?? null}) RETURNING id`;
  return rows[0]!.id;
}

export async function bumpWalletVersionInTx(tx: SQL, wallet: LockedWallet): Promise<void> {
  wallet.balanceVersion += 1n;
  await tx`UPDATE public.wallets SET balance_version = ${`${wallet.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${wallet.organizationId}::uuid`;
}

export async function applyWalletDeltaInTx(
  tx: SQL,
  wallet: LockedWallet,
  idempotencyKey: string,
  kind: WalletTransactionKind,
  deltas: readonly [subDeltaAtoms: bigint, grantDeltaAtoms: bigint, cashDeltaAtoms: bigint],
  options: WalletDeltaOptions = {},
): Promise<string> {
  const [subDeltaAtoms, grantDeltaAtoms, cashDeltaAtoms] = deltas;
  wallet.balanceVersion += 1n;
  wallet.cashAtoms += cashDeltaAtoms;
  if (!options.skipWalletUpdate) {
    await tx`UPDATE public.wallets SET cash_atoms = cash_atoms + ${`${cashDeltaAtoms}`}::bigint, balance_version = ${`${wallet.balanceVersion}`}::bigint, updated_at = now() WHERE organization_id = ${wallet.organizationId}::uuid`;
  }
  const transactionId = fastUuidV7();
  await tx`INSERT INTO public.wallet_transactions (id, organization_id, idempotency_key, kind, currency, sub_delta_atoms, grant_delta_atoms, cash_delta_atoms, grant_breakdown, subscription_id, reference_type, reference_id, balance_version) VALUES (${transactionId}::uuid, ${wallet.organizationId}::uuid, ${idempotencyKey}, ${kind}, ${wallet.currency}, ${`${subDeltaAtoms}`}::bigint, ${`${grantDeltaAtoms}`}::bigint, ${`${cashDeltaAtoms}`}::bigint, ${tx.json(options.grantBreakdown ?? [])}, ${options.subscriptionId ?? null}::uuid, ${options.reference?.[0] ?? null}, ${options.reference?.[1] ?? null}, ${`${wallet.balanceVersion}`}::bigint)`;
  return transactionId;
}

export async function writeAdminAuditLog(
  tx: SQL,
  actorContext: {
    actorUserId?: string | null | undefined;
    organizationId?: string | null | undefined;
    ip?: string | null | undefined;
  },
  action: string,
  target: readonly [string, string],
  payload: Record<string, string>,
): Promise<string> {
  const auditId = fastUuidV7();
  await tx`INSERT INTO public.admin_audit_logs (id, actor_user_id, organization_id, action, target_type, target_id, payload, ip) VALUES (${auditId}::uuid, ${actorContext.actorUserId ?? null}::uuid, ${actorContext.organizationId ?? null}::uuid, ${action}, ${target[0]}, ${target[1]}, ${tx.json(payload)}, ${actorContext.ip ?? null})`;
  return auditId;
}

export async function readNonUsageIdempotency(
  tx: SQL,
  organizationId: string,
  idempotencyKey: string,
): Promise<ExistingTransactionRow | undefined> {
  const [existing]: ExistingTransactionRow[] =
    await tx`SELECT id, organization_id, cash_delta_atoms::text, grant_delta_atoms::text, grant_breakdown, subscription_id FROM public.wallet_transactions WHERE idempotency_key = ${idempotencyKey} AND kind <> 'USAGE_BATCH'`;
  if (existing && existing.organization_id !== organizationId) {
    failBilling("IDEMPOTENCY_KEY_CONFLICT", "Idempotency key belongs to another organization", 409);
  }
  return existing;
}

export async function runOrgMutation<T extends Record<string, unknown>>(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  key: { organizationId: string; idempotencyKey: string },
  mutate: (
    tx: SQL,
    wallet: LockedWallet,
    existingTx?: ExistingTransactionRow,
  ) => Promise<T & { applied?: boolean }>,
): Promise<Omit<T, "applied"> & { applied: boolean; snapshot: HydratedOrgBalance }> {
  const result = await db.begin("isolation level read committed", async (tx) => {
    const wallet = (await lockWalletsAsc(tx, [key.organizationId])).get(key.organizationId)!;
    const existingTx = await readNonUsageIdempotency(tx, key.organizationId, key.idempotencyKey);
    const out = await mutate(tx, wallet, existingTx);
    const applied = out.applied ?? !existingTx;
    return { ...out, applied, snapshot: await readOrgBalanceInTx(tx, key.organizationId) };
  });
  await syncBalanceSnapshots(quotaGuard, [result.snapshot]);
  return result;
}
