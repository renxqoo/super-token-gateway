import {
  fastUuidV7,
  type WalletGrantSource,
  type WalletTransactionGrantBreakdownItem,
} from "@gateway/db";
import type { SQL } from "bun";
import { readOrgBalanceInTx } from "./hydration.ts";
import * as B from "./types.ts";
import { lockWalletsAsc } from "./wallet-mutations.ts";

type ExistingTxRow = B.StrRow<"id" | "organization_id" | "grant_delta_atoms">;
type LockedGrantRow = B.StrRow<"id" | "organization_id" | "remaining_atoms"> & {
  source: WalletGrantSource;
  expired_at: string | null;
};

function fail(code: string, message: string, status = 409): never {
  throw new B.BillingError(code, message, status);
}

export async function revokeWalletGrant(
  db: SQL,
  quotaGuard: B.QuotaGuard | null,
  input: B.RevokeWalletGrantInput,
): Promise<B.RevokeWalletGrantResult> {
  const reason = input.reason.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  if (!reason) fail("INVALID_ARGUMENT", "reason is required", 400);
  if (!idempotencyKey) fail("INVALID_ARGUMENT", "idempotencyKey is required", 400);

  const result = await db.begin("isolation level read committed", async (tx) => {
    const wallet = (await lockWalletsAsc(tx, [input.organizationId])).get(input.organizationId)!;
    const [existing]: ExistingTxRow[] = await tx`
      SELECT id, organization_id, grant_delta_atoms::text
      FROM public.wallet_transactions
      WHERE idempotency_key = ${idempotencyKey}
        AND kind <> 'USAGE_BATCH'
    `;
    if (existing) {
      if (existing.organization_id !== input.organizationId) {
        fail("IDEMPOTENCY_KEY_CONFLICT", "Idempotency key belongs to another organization", 409);
      }
      const delta = B.toBigInt(existing.grant_delta_atoms, "grant_delta_atoms");
      return {
        applied: false,
        grantId: input.grantId,
        transactionId: existing.id,
        auditLogId: null,
        revokedAtoms: delta < 0n ? -delta : 0n,
        snapshot: await readOrgBalanceInTx(tx, input.organizationId),
      };
    }

    const [grant]: LockedGrantRow[] = await tx`
      SELECT id, organization_id, source, remaining_atoms::text, expired_at::text
      FROM public.wallet_grants
      WHERE id = ${input.grantId}::uuid
        AND organization_id = ${input.organizationId}::uuid
      FOR UPDATE
    `;
    if (!grant) {
      fail("GRANT_NOT_FOUND", "Wallet grant not found", 404);
    }
    const priorRemaining = B.toBigInt(grant.remaining_atoms, "remaining_atoms");
    if (priorRemaining <= 0n || grant.expired_at !== null) {
      fail("GRANT_ALREADY_EXHAUSTED", "Wallet grant has no remaining atoms to revoke", 409);
    }

    await tx`
      UPDATE public.wallet_grants
      SET remaining_atoms = 0, expired_at = now()
      WHERE id = ${grant.id}::uuid
    `;

    const nextVersion = wallet.balanceVersion + 1n;
    await tx`
      UPDATE public.wallets
      SET balance_version = ${`${nextVersion}`}::bigint, updated_at = now()
      WHERE organization_id = ${wallet.organizationId}::uuid
    `;

    const transactionId = fastUuidV7();
    const breakdown: WalletTransactionGrantBreakdownItem[] = [
      { grant_id: grant.id, delta_atoms: `${-priorRemaining}` },
    ];
    await tx`
      INSERT INTO public.wallet_transactions (
        id, organization_id, idempotency_key, kind, currency,
        sub_delta_atoms, grant_delta_atoms, cash_delta_atoms,
        grant_breakdown, subscription_id, reference_type, reference_id, balance_version
      )
      VALUES (
        ${transactionId}::uuid,
        ${wallet.organizationId}::uuid,
        ${idempotencyKey},
        'GRANT_EXPIRE',
        ${wallet.currency},
        0,
        ${`${-priorRemaining}`}::bigint,
        0,
        ${tx.json(breakdown)},
        NULL,
        'admin_grant_revoke',
        ${grant.id},
        ${`${nextVersion}`}::bigint
      )
    `;

    const auditLogId = fastUuidV7();
    await tx`
      INSERT INTO public.admin_audit_logs (
        id, actor_user_id, organization_id, action, target_type, target_id, payload, ip
      )
      VALUES (
        ${auditLogId}::uuid,
        ${input.actorUserId ?? null}::uuid,
        ${wallet.organizationId}::uuid,
        'wallet.grant_revoke',
        'wallet_grant',
        ${grant.id},
        ${tx.json({
          grant_id: grant.id,
          source: grant.source,
          revoked_atoms: `${priorRemaining}`,
          reason,
          idempotency_key: idempotencyKey,
          transaction_id: transactionId,
        })},
        ${input.ip ?? null}
      )
    `;

    return {
      applied: true,
      grantId: grant.id,
      transactionId,
      auditLogId,
      revokedAtoms: priorRemaining,
      snapshot: await readOrgBalanceInTx(tx, wallet.organizationId),
    };
  });

  if (quotaGuard) {
    await quotaGuard.syncBalance(result.snapshot);
  }
  return result;
}
