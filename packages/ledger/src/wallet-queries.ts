import type {
  WalletLotBalance,
  WalletLotSnapshot,
  WalletSnapshot,
  WalletWithLotsSnapshot,
} from "./types.ts";
import { POINTS_BONUS_REFUND_REFERENCE_PREFIX, SERVICE_POINTS } from "@gateway/kernel";
import { createDrizzle, walletLots, wallets, type LedgerDrizzle } from "./schema.ts";
import { and, desc, eq, getTableColumns, isNotNull, isNull, sql } from "drizzle-orm";
import type { SQL } from "bun";

export function createWalletQueryOperations(db: SQL, orm: LedgerDrizzle) {
  return {
    async getWallet(billingAccountId: string, currency: string): Promise<WalletSnapshot | null> {
      const rows = await orm
        .select({
          id: wallets.id,
          billingAccountId: wallets.billingAccountId,
          currency: wallets.currency,
          policy: wallets.policy,
          availableAtoms: wallets.availableAtoms,
          reservedAtoms: wallets.reservedAtoms,
          spentAtoms: wallets.spentAtoms,
          expiredAtoms: wallets.expiredAtoms,
          debtAtoms: wallets.debtAtoms,
          creditLimitAtoms: wallets.creditLimitAtoms,
          creditReservedAtoms: wallets.creditReservedAtoms,
          creditPolicyVersion: wallets.creditPolicyVersion,
          manualFrozen: wallets.manualFrozen,
          evidenceDisputed: wallets.evidenceDisputed,
          freezeReason: wallets.freezeReason,
          deferredSpent: sql<string>`coalesce((
            SELECT sum(wl.spent_atoms)
            FROM public.wallet_leases wl
            WHERE wl.wallet_id = "wallets"."id" AND wl.state = 'ACTIVE'
          ), 0)::text`,
        })
        .from(wallets)
        .where(and(eq(wallets.billingAccountId, billingAccountId), eq(wallets.currency, currency)));
      const w = rows[0];
      if (!w) return null;
      const deferredSpent = BigInt(w.deferredSpent);
      return {
        id: w.id,
        billing_account_id: w.billingAccountId,
        currency: w.currency,
        policy: w.policy,
        available_atoms: w.availableAtoms,
        reserved_atoms: (BigInt(w.reservedAtoms) - deferredSpent).toString(),
        spent_atoms: (BigInt(w.spentAtoms) + deferredSpent).toString(),
        expired_atoms: w.expiredAtoms,
        debt_atoms: w.debtAtoms,
        credit_limit_atoms: w.creditLimitAtoms,
        credit_reserved_atoms: w.creditReservedAtoms,
        credit_policy_version: w.creditPolicyVersion,
        manual_frozen: w.manualFrozen,
        evidence_disputed: w.evidenceDisputed,
        freeze_reason: w.freezeReason,
      };
    },

    async getLots(lotIds: readonly string[]): Promise<WalletLotBalance[]> {
      if (lotIds.length === 0) return [];
      const ids = [...lotIds];
      return db<WalletLotBalance[]>`
        WITH ch AS (
          SELECT
            c.wallet_id,
            c.enterprise_source_lot_id AS source_lot_id,
            sum(c.issued_atoms) AS issued,
            sum(c.available_atoms) FILTER (
              WHERE (c.expires_at IS NULL OR c.expires_at > statement_timestamp())
                AND (
                  a.revoked_at IS NOT NULL
                  OR m.revoked_at IS NOT NULL
                  OR (a.expires_at IS NOT NULL AND a.expires_at <= statement_timestamp())
                )
            ) AS returnable_available,
            sum(c.available_atoms) FILTER (
              WHERE NOT (
                (c.expires_at IS NULL OR c.expires_at > statement_timestamp())
                AND (
                  a.revoked_at IS NOT NULL
                  OR m.revoked_at IS NOT NULL
                  OR (a.expires_at IS NOT NULL AND a.expires_at <= statement_timestamp())
                )
              )
            ) AS allocated_available,
            sum(c.reserved_atoms - coalesce(cd.spent, 0)) AS allocated_reserved,
            sum(c.spent_atoms + coalesce(cd.spent, 0)) AS spent,
            sum(c.expired_atoms) AS expired,
            sum(c.adjusted_atoms) AS adjusted
          FROM public.wallet_lots c
          JOIN public.enterprise_allocations a ON a.id = c.enterprise_allocation_id
          JOIN public.enterprise_members m ON m.id = a.member_id
          LEFT JOIN LATERAL (
            SELECT sum(spent_atoms) AS spent FROM public.wallet_leases
            WHERE wallet_id = c.wallet_id AND spent_lot_id = c.id AND state = 'ACTIVE' AND spent_atoms > 0
          ) cd ON true
          WHERE c.enterprise_source_lot_id = ANY(${ids}::uuid[])
          GROUP BY c.wallet_id, c.enterprise_source_lot_id
        )
        SELECT l.id::text, w.billing_account_id::text, w.currency, l.kind,
          (l.issued_atoms + coalesce(ch.issued, 0))::text AS issued_atoms,
          (l.available_atoms + coalesce(ch.returnable_available, 0))::text AS available_atoms,
          (l.reserved_atoms - coalesce(d.spent, 0))::text AS reserved_atoms,
          coalesce(ch.allocated_available, 0)::text AS allocated_available_atoms,
          coalesce(ch.allocated_reserved, 0)::text AS allocated_reserved_atoms,
          (l.spent_atoms + coalesce(d.spent, 0) + coalesce(ch.spent, 0))::text AS spent_atoms,
          (l.expired_atoms + coalesce(ch.expired, 0))::text AS expired_atoms,
          (l.adjusted_atoms + coalesce(ch.adjusted, 0))::text AS adjusted_atoms,
          coalesce(transferred.spent,0)::text AS transferred_spent_atoms,
          coalesce(r.atoms, 0)::text AS refund_adjusted_atoms, l.expires_at,
          (l.expires_at IS NOT NULL AND l.expires_at <= statement_timestamp()) AS expired
        FROM public.wallet_lots l
        JOIN public.wallets w ON w.id = l.wallet_id
        LEFT JOIN ch ON ch.wallet_id = l.wallet_id AND ch.source_lot_id = l.id
        LEFT JOIN LATERAL (
          SELECT sum(spent_atoms) AS spent FROM public.wallet_leases
          WHERE wallet_id = l.wallet_id AND spent_lot_id = l.id AND state = 'ACTIVE' AND spent_atoms > 0
        ) d ON true
        LEFT JOIN LATERAL (
          SELECT sum(t.spent_atoms + coalesce(m.spent,0)) AS spent
          FROM public.wallet_lots t
          LEFT JOIN LATERAL (
            SELECT sum(c.spent_atoms) AS spent FROM public.wallet_lots c WHERE c.enterprise_source_lot_id=t.id
          ) m ON true
          WHERE w.currency = ${SERVICE_POINTS} AND t.transfer_origin_lot_id=l.id
        ) transferred ON true
        LEFT JOIN LATERAL (
          SELECT -sum(f.amount_atoms) AS atoms FROM public.funding_operations f
          WHERE w.currency = ${SERVICE_POINTS} AND l.kind = 'GRANT'
            AND f.side = 'CUSTOMER' AND f.kind = 'ADJUST' AND f.entity_id = l.wallet_id
            AND f.payload ? 'target_lot_id' AND lower(f.payload->>'target_lot_id') = l.id::text
            AND (f.external_ref LIKE ${`${POINTS_BONUS_REFUND_REFERENCE_PREFIX}%`}
              OR f.external_ref LIKE ${`restore:${POINTS_BONUS_REFUND_REFERENCE_PREFIX}%`})
        ) r ON true
        WHERE l.id = ANY(${ids}::uuid[])
        ORDER BY l.id
      `;
    },

    async listWalletSummaries(billingAccountIds: readonly string[]): Promise<WalletSnapshot[]> {
      if (billingAccountIds.length === 0) return [];
      const rows = await db<
        {
          id: string;
          billing_account_id: string;
          currency: string;
          policy: WalletSnapshot["policy"];
          available_atoms: string;
          reserved_atoms: string;
          spent_atoms: string;
          expired_atoms: string;
          debt_atoms: string;
          credit_limit_atoms: string;
          credit_reserved_atoms: string;
          credit_policy_version: string;
          manual_frozen: boolean;
          evidence_disputed: boolean;
          freeze_reason: string | null;
        }[]
      >`
        SELECT
          w.id::text AS id,
          w.billing_account_id::text AS billing_account_id,
          w.currency,
          w.policy,
          w.available_atoms::text AS available_atoms,
          (w.reserved_atoms - coalesce(d.spent, 0))::text AS reserved_atoms,
          (w.spent_atoms + coalesce(d.spent, 0))::text AS spent_atoms,
          w.expired_atoms::text AS expired_atoms,
          w.debt_atoms::text AS debt_atoms,
          w.credit_limit_atoms::text AS credit_limit_atoms,
          w.credit_reserved_atoms::text AS credit_reserved_atoms,
          w.credit_policy_version::text AS credit_policy_version,
          w.manual_frozen,
          w.evidence_disputed,
          w.freeze_reason
        FROM public.wallets w
        LEFT JOIN LATERAL (
          SELECT sum(spent_atoms) AS spent
          FROM public.wallet_leases
          WHERE wallet_id = w.id AND state = 'ACTIVE' AND spent_atoms > 0
        ) d ON true
        WHERE w.billing_account_id = ANY(${[...billingAccountIds]}::uuid[])
        ORDER BY w.billing_account_id ASC, w.currency ASC
      `;
      return rows;
    },

    async getWalletWithLots(
      billingAccountId: string,
      currency: string,
      lotScope: "all" | "pool" | "member" = "all",
    ): Promise<WalletWithLotsSnapshot | null> {
      return db.begin("isolation level repeatable read read only", async (tx) => {
        const txOrm = createDrizzle(tx);
        const rows = await txOrm
          .select()
          .from(wallets)
          .where(
            and(eq(wallets.billingAccountId, billingAccountId), eq(wallets.currency, currency)),
          );
        const w = rows[0];
        if (!w) return null;
        const lotTimestamp = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
        const lotWhere =
          lotScope === "pool"
            ? and(eq(walletLots.walletId, w.id), isNull(walletLots.enterpriseAllocationId))
            : lotScope === "member"
              ? and(eq(walletLots.walletId, w.id), isNotNull(walletLots.enterpriseAllocationId))
              : eq(walletLots.walletId, w.id);
        const lotRows = await txOrm
          .select({
            ...getTableColumns(walletLots),
            expiresAt: sql<
              string | null
            >`to_char(${walletLots.expiresAt} AT TIME ZONE 'UTC', ${lotTimestamp})`,
            createdAt: sql<string>`to_char(${walletLots.createdAt} AT TIME ZONE 'UTC', ${lotTimestamp})`,
          })
          .from(walletLots)
          .where(lotWhere)
          .orderBy(desc(walletLots.createdAt), desc(walletLots.id))
          .limit(200);
        const leaseSpends = await tx<{ spent_lot_id: string | null; spent: string }[]>`
          SELECT spent_lot_id::text AS spent_lot_id, coalesce(sum(spent_atoms), 0)::text AS spent
          FROM public.wallet_leases
          WHERE wallet_id = ${w.id}::uuid AND state = 'ACTIVE' AND spent_atoms > 0
          GROUP BY spent_lot_id
        `;
        const spentByLot = new Map<string, bigint>();
        let totalDeferredSpent = 0n;
        for (const row of leaseSpends) {
          const spent = BigInt(row.spent);
          totalDeferredSpent += spent;
          if (row.spent_lot_id) {
            spentByLot.set(row.spent_lot_id, (spentByLot.get(row.spent_lot_id) ?? 0n) + spent);
          }
        }
        const lots: WalletLotSnapshot[] = lotRows.map((l) => {
          const lotSpent = spentByLot.get(l.id) ?? 0n;
          return {
            id: l.id,
            wallet_id: l.walletId,
            external_ref: l.externalRef,
            kind: l.kind,
            priority: l.priority,
            models: l.models,
            operations: l.operations,
            expires_at: l.expiresAt,
            issued_atoms: l.issuedAtoms,
            available_atoms: l.availableAtoms,
            reserved_atoms: (BigInt(l.reservedAtoms) - lotSpent).toString(),
            spent_atoms: (BigInt(l.spentAtoms) + lotSpent).toString(),
            expired_atoms: l.expiredAtoms,
            adjusted_atoms: l.adjustedAtoms,
            created_at: l.createdAt,
          };
        });
        const reserved = BigInt(w.reservedAtoms) - totalDeferredSpent;
        const [totals] =
          lotScope === "all"
            ? await tx`SELECT
          coalesce(sum(held_atoms-credit_atoms) FILTER(WHERE state='HELD'),0)::text AS executing_atoms,
          coalesce(sum(held_atoms-credit_atoms) FILTER(WHERE state='UNKNOWN'),0)::text AS pending_atoms
          FROM public.billing_holds WHERE wallet_id=${w.id} AND state IN ('HELD','UNKNOWN')`
            : [];
        const other = totals
          ? reserved - BigInt(totals.executing_atoms) - BigInt(totals.pending_atoms)
          : -1n;
        return {
          id: w.id,
          billing_account_id: w.billingAccountId,
          currency: w.currency,
          policy: w.policy,
          available_atoms: w.availableAtoms,
          reserved_atoms: reserved.toString(),
          ...(totals &&
            other >= 0n && {
              reservation_breakdown: {
                executing_atoms: String(totals.executing_atoms),
                pending_atoms: String(totals.pending_atoms),
                other_atoms: String(other),
              },
            }),
          spent_atoms: (BigInt(w.spentAtoms) + totalDeferredSpent).toString(),
          expired_atoms: w.expiredAtoms,
          debt_atoms: w.debtAtoms,
          credit_limit_atoms: w.creditLimitAtoms,
          credit_reserved_atoms: w.creditReservedAtoms,
          credit_policy_version: w.creditPolicyVersion,
          manual_frozen: w.manualFrozen,
          evidence_disputed: w.evidenceDisputed,
          freeze_reason: w.freezeReason,
          lots,
        };
      });
    },
  };
}
