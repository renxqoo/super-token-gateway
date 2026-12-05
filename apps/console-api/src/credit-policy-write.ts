import { GatewayError } from "@gateway/contracts";
import { eq, sql } from "drizzle-orm";
import { recordAuditLog } from "./auth.ts";
import {
  billingAccountCreditPolicies,
  type ConsoleDrizzle,
  type CreditPolicyWrite,
} from "./db/schema.ts";
import {
  readAccountCreditPolicy,
  matchesCreditWrite,
  upsertAccountPolicyState,
  type AccountCreditPolicyRecord,
  type BillingAccountRow,
} from "./credit-policy.ts";
import type { GatewayClient } from "./gateway-client.ts";
import { errMsg } from "./sync-state.ts";

export type PolicyModes = Pick<
  AccountCreditPolicyRecord,
  "creditLimitMode" | "customCreditLimitAtoms" | "walletPolicyMode" | "customWalletPolicy"
>;

export function currentModes(row: AccountCreditPolicyRecord | null): PolicyModes {
  return {
    creditLimitMode: row?.creditLimitMode ?? "INHERIT",
    customCreditLimitAtoms: row?.customCreditLimitAtoms ?? null,
    walletPolicyMode: row?.walletPolicyMode ?? "INHERIT",
    customWalletPolicy: row?.customWalletPolicy ?? null,
  };
}

export function creditConflict(message: string) {
  return new GatewayError(409, "credit_policy_version_conflict", message);
}

export function isCreditConflict(err: unknown) {
  return err instanceof GatewayError && err.code === "credit_policy_version_conflict";
}

async function finishCreditWrite(
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  account: BillingAccountRow,
  write: CreditPolicyWrite,
  observed: Record<string, unknown>,
  retry: boolean,
) {
  try {
    const nextVersion = (BigInt(write.expectedVersion) + 1n).toString();
    let wallet = observed;
    if (String(wallet.credit_policy_version) === write.expectedVersion) {
      try {
        wallet = await gateway.configureCreditPolicy(account.gatewayBillingAccountId, {
          currency: account.currency,
          expected_version: write.expectedVersion,
          credit_limit_atoms: write.creditLimitAtoms,
          policy: write.policy,
        });
      } catch (err) {
        if (!retry || !isCreditConflict(err)) throw err;
        wallet = await gateway.getWallet(account.gatewayBillingAccountId, account.currency);
      }
    }
    if (!matchesCreditWrite(write, wallet)) {
      throw creditConflict(
        `Gateway wallet differs from pending credit write (expected version ${nextVersion}, limit ${write.creditLimitAtoms}, policy ${write.policy})`,
      );
    }
    await orm.transaction(async (tx) => {
      await tx
        .update(billingAccountCreditPolicies)
        .set({
          gatewayWrite: { ...write, confirmed: true },
          syncStatus: "SYNCED",
          lastSyncError: null,
          syncedRevision: billingAccountCreditPolicies.desiredRevision,
          appliedDefaultRevision: write.defaultRevision,
          lastSyncedGatewayVersion: nextVersion,
          enterpriseResetPending: false,
          updatedAt: sql`now()`,
        })
        .where(eq(billingAccountCreditPolicies.billingAccountId, account.id));
      if (write.audit)
        await recordAuditLog(tx, {
          actor: write.audit.actor,
          action: write.audit.action,
          metadata: { ...write.audit.metadata, gateway_version: nextVersion },
          orgId: account.orgId,
          targetType: "billing_account",
          targetId: account.id,
        });
    });
    return wallet;
  } catch (err) {
    await orm
      .update(billingAccountCreditPolicies)
      .set({
        syncStatus: isCreditConflict(err) ? "CONFLICT" : "FAILED",
        lastSyncError: errMsg(err),
        updatedAt: sql`now()`,
      })
      .where(eq(billingAccountCreditPolicies.billingAccountId, account.id));
    throw err;
  }
}

export async function stageCreditWrite(
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  account: BillingAccountRow,
  existing: AccountCreditPolicyRecord | null,
  modes: PolicyModes,
  desiredRevision: number,
  write: CreditPolicyWrite,
  observed: Record<string, unknown>,
) {
  if (String(observed.credit_policy_version) !== write.expectedVersion)
    throw creditConflict("Credit policy version conflict");
  await upsertAccountPolicyState(orm, {
    billingAccountId: account.id,
    ...modes,
    desiredRevision,
    syncedRevision: existing?.syncedRevision ?? 0,
    appliedDefaultRevision: existing?.appliedDefaultRevision ?? 0,
    lastSyncedGatewayVersion: write.expectedVersion,
    syncStatus: "PENDING",
    lastSyncError: null,
    gatewayWrite: write,
    ...(write.audit?.actor ? { updatedBy: write.audit.actor.id } : {}),
  });
  return finishCreditWrite(orm, gateway, account, write, observed, false);
}

export async function recoverCreditWrite(
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  account: BillingAccountRow,
  existing: AccountCreditPolicyRecord | null,
  observed: Record<string, unknown>,
) {
  const write = existing?.gatewayWrite;
  if (!write || write.confirmed) return { row: existing, wallet: observed };
  if (existing.syncStatus === "CONFLICT")
    throw creditConflict(existing.lastSyncError ?? "Credit policy version conflict");
  const wallet = await finishCreditWrite(orm, gateway, account, write, observed, true);
  return { row: await readAccountCreditPolicy(orm, account.id), wallet };
}
