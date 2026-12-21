import type { SQL } from "bun";
import type { LeaseLotAllocation } from "./types.ts";
import {
  cellKey,
  computeFreezeReason,
  flushDirtyLots,
  flushDirtyWallets,
  insertJournalLines,
  lotExpired,
  postgresState,
  type JournalLine,
} from "./funds.ts";
import {
  decodeSupplierHolds,
  readSupplierLeaseClaim,
  readSupplierReserves,
  supplierCellBacked,
  type SupplierLeaseReservation,
} from "./supplier-reservations.ts";
import { lockExactCells } from "./supplier-cell-locks.ts";
import { lockLeaseAdvisoryTx } from "./lease-advisory.ts";
import { carveFromLeaseLots, lockWalletLeaseFunding, walletLeaseReservations } from "./leases.ts";

export async function closeIdleWalletLeaseBatch(
  db: SQL,
  nodeId: string,
  leaseIds: string[],
): Promise<string[]> {
  if (leaseIds.length === 0) return [];
  return db.begin(async (tx) => {
    await lockLeaseAdvisoryTx(tx, "wallet", leaseIds);
    const locked = await tx<{ id: string }[]>`
      SELECT id FROM public.wallet_leases
      WHERE id = ANY(${leaseIds}::uuid[]) AND node_id = ${nodeId} AND state = 'ACTIVE'
        AND earliest_lot_expires_at IS NULL
        AND remaining_atoms >= 0
        AND (remaining_atoms > 0 OR spent_atoms > 0)
        AND (
          (remaining_atoms > 0 AND jsonb_array_length(lot_allocations) = 1
            AND jsonb_typeof(lot_allocations->0->'amount_atoms') = 'string'
            AND lot_allocations->0->>'amount_atoms' = remaining_atoms::text
            AND lot_allocations->0->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            AND (spent_atoms = 0 OR spent_lot_id::text = lot_allocations->0->>'lot_id'))
          OR
          (remaining_atoms = 0 AND jsonb_array_length(lot_allocations) = 0 AND spent_lot_id IS NOT NULL)
        )
      ORDER BY id FOR UPDATE SKIP LOCKED
    `;
    if (locked.length === 0) return [];
    const closed = await tx<{ id: string }[]>`
      WITH idle AS MATERIALIZED (
        SELECT DISTINCT ON (l.wallet_id)
          l.id,
          l.wallet_id,
          l.remaining_atoms,
          l.spent_atoms,
          (l.remaining_atoms + l.spent_atoms) AS total_reserved,
          CASE WHEN l.spent_atoms > 0 THEN l.spent_lot_id ELSE (l.lot_allocations->0->>'lot_id')::uuid END AS lot_id
        FROM public.wallet_leases l
        WHERE l.id = ANY(${locked.map(({ id }) => id)}::uuid[])
          AND NOT EXISTS (
            SELECT 1 FROM public.billing_holds o
            WHERE o.wallet_lease_id = l.id AND o.state IN ('HELD', 'UNKNOWN')
          )
        ORDER BY l.wallet_id, l.id
      ), locked_wallets AS MATERIALIZED (
        SELECT i.id, i.wallet_id, i.lot_id, i.remaining_atoms, i.spent_atoms, i.total_reserved,
          w.reserved_atoms AS wallet_reserved, w.credit_reserved_atoms AS wallet_credit
        FROM idle i JOIN public.wallets w ON w.id = i.wallet_id
        WHERE w.reserved_atoms >= i.total_reserved
          AND w.freeze_reason IS NULL AND NOT w.manual_frozen AND NOT w.evidence_disputed
          AND w.debt_atoms + w.credit_reserved_atoms <= w.credit_limit_atoms
        ORDER BY w.id FOR NO KEY UPDATE OF w SKIP LOCKED
      ), locked_lots AS MATERIALIZED (
        SELECT w.*, l.reserved_atoms AS lot_reserved
        FROM locked_wallets w JOIN public.wallet_lots l ON l.id = w.lot_id AND l.wallet_id = w.wallet_id
        WHERE (w.remaining_atoms = 0 OR l.expires_at IS NULL)
          AND l.reserved_atoms >= w.total_reserved
        ORDER BY l.id FOR NO KEY UPDATE OF l SKIP LOCKED
      ), all_leases AS MATERIALIZED (
        SELECT id, wallet_id, remaining_atoms, spent_atoms, spent_lot_id, lot_allocations
        FROM public.wallet_leases
        WHERE wallet_id IN (SELECT wallet_id FROM locked_lots) AND state = 'ACTIVE'
      ), direct_holds AS MATERIALIZED (
        SELECT wallet_id, held_atoms, credit_atoms, lot_allocations
        FROM public.billing_holds
        WHERE wallet_id IN (SELECT wallet_id FROM locked_lots)
          AND wallet_lease_id IS NULL AND state IN ('HELD', 'UNKNOWN')
      ), raw_allocs AS (
        SELECT l.wallet_id, l.id AS lease_id,
          CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (entry->>'lot_id')::uuid END AS lot_id,
          CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string'
              AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
            THEN (entry->>'amount_atoms')::numeric END AS atoms
        FROM all_leases l CROSS JOIN LATERAL jsonb_array_elements(l.lot_allocations) entry
        UNION ALL
        SELECT l.wallet_id, NULL::uuid AS lease_id, l.spent_lot_id AS lot_id, l.spent_atoms AS atoms
        FROM all_leases l WHERE l.spent_atoms > 0 AND l.spent_lot_id IS NOT NULL
        UNION ALL
        SELECT h.wallet_id, NULL::uuid AS lease_id,
          CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (entry->>'lot_id')::uuid END AS lot_id,
          CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string'
              AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
            THEN (entry->>'amount_atoms')::numeric END AS atoms
        FROM direct_holds h CROSS JOIN LATERAL jsonb_array_elements(h.lot_allocations) entry
      ), lease_alloc_sums AS (
        SELECT l.id AS lease_id, l.wallet_id, l.remaining_atoms,
          coalesce(sum(a.atoms) FILTER (WHERE a.lot_id IS NOT NULL AND a.atoms IS NOT NULL), 0) AS alloc_sum
        FROM all_leases l
        LEFT JOIN raw_allocs a ON a.lease_id = l.id
        GROUP BY l.id, l.wallet_id, l.remaining_atoms
      ), lot_obligations AS (
        SELECT wallet_id, lot_id, sum(atoms) AS required_atoms
        FROM raw_allocs
        WHERE lot_id IS NOT NULL AND atoms IS NOT NULL
        GROUP BY wallet_id, lot_id
      ), wallet_obligations AS (
        SELECT ll.wallet_id,
          coalesce((SELECT sum(l.remaining_atoms + l.spent_atoms) FROM all_leases l WHERE l.wallet_id = ll.wallet_id), 0)
            + coalesce((SELECT sum(h.held_atoms - h.credit_atoms) FROM direct_holds h WHERE h.wallet_id = ll.wallet_id), 0) AS required_reserved,
          coalesce((SELECT sum(h.credit_atoms) FROM direct_holds h WHERE h.wallet_id = ll.wallet_id), 0) AS required_credit,
          EXISTS (SELECT 1 FROM all_leases l WHERE l.wallet_id = ll.wallet_id AND l.spent_atoms > 0 AND l.spent_lot_id IS NULL)
            OR EXISTS (SELECT 1 FROM lease_alloc_sums ls WHERE ls.wallet_id = ll.wallet_id AND ls.alloc_sum <> ls.remaining_atoms)
            OR EXISTS (SELECT 1 FROM raw_allocs a WHERE a.wallet_id = ll.wallet_id AND (a.lot_id IS NULL OR a.atoms IS NULL)) AS invalid
        FROM locked_lots ll
      ), releasable AS MATERIALIZED (
        SELECT ll.id, ll.wallet_id, ll.lot_id, ll.remaining_atoms, ll.spent_atoms, ll.total_reserved
        FROM locked_lots ll
        JOIN wallet_obligations wo ON wo.wallet_id = ll.wallet_id
        LEFT JOIN lot_obligations lo ON lo.wallet_id = ll.wallet_id AND lo.lot_id = ll.lot_id
        WHERE NOT wo.invalid
          AND ll.wallet_reserved >= wo.required_reserved
          AND ll.wallet_credit >= wo.required_credit
          AND ll.lot_reserved >= coalesce(lo.required_atoms, 0)
      ), credit_lots AS (
        UPDATE public.wallet_lots l
        SET available_atoms = l.available_atoms + r.remaining_atoms,
            reserved_atoms = l.reserved_atoms - r.total_reserved,
            spent_atoms = l.spent_atoms + r.spent_atoms
        FROM releasable r WHERE l.id = r.lot_id
      ), credit_wallets AS (
        UPDATE public.wallets w
        SET available_atoms = w.available_atoms + r.remaining_atoms,
            reserved_atoms = w.reserved_atoms - r.total_reserved,
            spent_atoms = w.spent_atoms + r.spent_atoms
        FROM releasable r WHERE w.id = r.wallet_id
      )
      UPDATE public.wallet_leases l
      SET state = 'CLOSED',
          remaining_atoms = 0,
          spent_atoms = 0,
          spent_lot_id = NULL,
          lot_allocations = '[]'::jsonb,
          updated_at = now()
      FROM releasable r WHERE l.id = r.id
      RETURNING l.id
    `;
    return closed.map(({ id }) => id);
  });
}

export async function closeWalletLease(
  db: SQL,
  leaseId: string,
  expiredOnly: boolean,
): Promise<boolean | null> {
  return db
    .begin(async (tx) => {
      await lockLeaseAdvisoryTx(tx, "wallet", [leaseId]);
      const wlRows = await tx`
          SELECT id, wallet_id, currency, lot_allocations, remaining_atoms::text,
            spent_atoms::text, spent_lot_id, state
          FROM public.wallet_leases
          WHERE id = ${leaseId}
            AND state = 'ACTIVE'
            AND (NOT ${expiredOnly}::boolean OR expires_at <= clock_timestamp())
          FOR UPDATE
        `;
      if (!wlRows.length) return false;
      const wl = wlRows[0]!;
      const candidateHoldRows = await tx<{ request_id: string }[]>`
          SELECT request_id::text AS request_id
          FROM public.billing_holds
          WHERE state IN ('HELD', 'UNKNOWN') AND wallet_lease_id = ${leaseId}::uuid
          ORDER BY request_id
        `;
      const candidateIds = candidateHoldRows.map((r) => r.request_id);
      const openHolds = candidateIds.length
        ? await tx<{ request_id: string; held_atoms: string; exclusive: boolean }[]>`
            SELECT request_id, held_atoms::text, public.wallet_lease_hold_is_exclusive(
              wallet_id, ${wl.wallet_id}::uuid, credit_atoms, lot_allocations) AS exclusive
            FROM public.billing_holds
            WHERE request_id = ANY(${candidateIds}::uuid[])
              AND wallet_lease_id = ${leaseId}::uuid
              AND state IN ('HELD', 'UNKNOWN')
            ORDER BY request_id
            FOR NO KEY UPDATE NOWAIT
          `
        : [];
      let leaseLots = (wl.lot_allocations ?? []) as LeaseLotAllocation[];
      let remainingAtoms = BigInt(String(wl.remaining_atoms));
      const spentAtoms = BigInt(String(wl.spent_atoms ?? "0"));
      const spentLotId = wl.spent_lot_id ? String(wl.spent_lot_id) : null;
      const openReserved = openHolds.reduce((sum, hold) => sum + BigInt(hold.held_atoms), 0n);
      const reservedByLot = walletLeaseReservations(
        leaseLots,
        remainingAtoms,
        spentAtoms,
        spentLotId,
      );
      if (
        openReserved > remainingAtoms ||
        !reservedByLot ||
        openHolds.some((hold) => !hold.exclusive)
      ) {
        return null;
      }

      const funding = await lockWalletLeaseFunding(tx, {
        walletId: wl.wallet_id,
        reserved: remainingAtoms + spentAtoms,
        reservedByLot,
      });
      if (!funding || funding.wallet.currency !== wl.currency) return null;
      const { wallet, lotsById } = funding;

      for (const oh of openHolds) {
        const amt = BigInt(String(oh.held_atoms));
        const { carved, remaining, taken } = carveFromLeaseLots(leaseLots, amt);
        leaseLots = remaining;
        remainingAtoms -= taken;
        await tx`
            UPDATE public.billing_holds
            SET lot_allocations = ${carved}::jsonb, wallet_lease_id = NULL
            WHERE request_id = ${oh.request_id}
          `;
      }

      const journals: JournalLine[] = [];
      let returnedAvail = 0n;
      let expiredAmt = 0n;
      for (const entry of leaseLots) {
        const amt = BigInt(entry.amount_atoms);
        if (amt <= 0n) continue;
        const lot = lotsById.get(entry.lot_id)!;
        lot.reserved_atoms -= amt;
        if (lotExpired(lot)) {
          lot.expired_atoms += amt;
          expiredAmt += amt;
          const jid = crypto.randomUUID();
          journals.push(
            {
              journal_id: jid,
              ordinal: 0,
              side: "CUSTOMER",
              entity_id: wallet.id,
              request_id: null,
              reference: `lease_expire:${leaseId}:${lot.id}`,
              kind: "EXPIRE",
              currency: wallet.currency,
              account: `lot:${lot.id}:available`,
              atoms: -amt,
            },
            {
              journal_id: jid,
              ordinal: 1,
              side: "CUSTOMER",
              entity_id: wallet.id,
              request_id: null,
              reference: `lease_expire:${leaseId}:${lot.id}`,
              kind: "EXPIRE",
              currency: wallet.currency,
              account: `lot:${lot.id}:expired`,
              atoms: amt,
            },
          );
        } else {
          lot.available_atoms += amt;
          returnedAvail += amt;
        }
        lot.dirty = true;
      }

      if (spentAtoms > 0n && spentLotId) {
        const spentLot = lotsById.get(spentLotId)!;
        spentLot.reserved_atoms -= spentAtoms;
        spentLot.spent_atoms += spentAtoms;
        spentLot.dirty = true;
      }

      if (remainingAtoms > 0n || spentAtoms > 0n) {
        wallet.reserved_atoms -= remainingAtoms + spentAtoms;
        wallet.available_atoms += returnedAvail;
        wallet.expired_atoms += expiredAmt;
        wallet.spent_atoms += spentAtoms;
        wallet.freeze_reason = computeFreezeReason(wallet);
        wallet.dirty = true;
      }

      await flushDirtyWallets(tx, [wallet]);
      await flushDirtyLots(tx, lotsById.values());
      await insertJournalLines(tx, journals);
      await tx`
          UPDATE public.wallet_leases
          SET state = 'CLOSED',
              remaining_atoms = 0,
              spent_atoms = 0,
              spent_lot_id = NULL,
              lot_allocations = '[]'::jsonb,
              updated_at = now()
          WHERE id = ${leaseId}
        `;
      return true;
    })
    .catch((error: unknown) => {
      if (postgresState(error) === "55P03") return null;
      throw error;
    });
}

export async function closeSupplierLease(
  db: SQL,
  leaseId: string,
  expiredOnly: boolean,
): Promise<boolean | null> {
  return db
    .begin(async (tx) => {
      await lockLeaseAdvisoryTx(tx, "supplier", [leaseId]);
      const slRows = await tx`
          SELECT id, account_id, currency, cell, remaining_atoms::text, spent_atoms::text, state
          FROM public.supplier_leases
          WHERE id = ${leaseId}
            AND state = 'ACTIVE'
            AND (NOT ${expiredOnly}::boolean OR expires_at <= clock_timestamp())
          FOR UPDATE
        `;
      if (!slRows.length) return false;
      const sl = slRows[0]!;
      const candidateHoldRows = await tx<{ request_id: string }[]>`
          SELECT request_id::text AS request_id
          FROM public.billing_holds
          WHERE state IN ('HELD', 'UNKNOWN') AND supplier_lease_id = ${leaseId}::uuid
          ORDER BY request_id
        `;
      const candidateIds = candidateHoldRows.map((r) => r.request_id);
      const openHolds = candidateIds.length
        ? await tx<{ request_id: string; state: string; supplier_holds: string }[]>`
            SELECT request_id, state, supplier_holds::text
            FROM public.billing_holds
            WHERE request_id = ANY(${candidateIds}::uuid[])
              AND supplier_lease_id = ${leaseId}::uuid
              AND state IN ('HELD', 'UNKNOWN')
            ORDER BY request_id
            FOR NO KEY UPDATE NOWAIT
          `
        : [];
      const reservation: SupplierLeaseReservation = {
        account_id: sl.account_id,
        currency: sl.currency,
        cell: Number(sl.cell),
        state: sl.state,
        remaining: BigInt(sl.remaining_atoms),
        spent: BigInt(sl.spent_atoms),
      };
      let remainingAtoms = reservation.remaining;
      const spentAtoms = reservation.spent;
      for (const oh of openHolds) {
        const claim = readSupplierLeaseClaim(
          reservation,
          decodeSupplierHolds(oh.supplier_holds),
          oh.state,
        );
        if (claim === null) return null;
        remainingAtoms -= claim;
      }
      if (remainingAtoms < 0n) return null;
      const [cell] = await lockExactCells(tx, [reservation]);
      if (!cell) return null;
      const key = cellKey(reservation.account_id, reservation.currency, reservation.cell);
      const required = (await readSupplierReserves(tx, [reservation])).get(key);
      if (!supplierCellBacked(cell.reserved_atoms, required)) return null;
      const totalReserved = remainingAtoms + spentAtoms;
      if (totalReserved > 0n) {
        await tx`
            UPDATE public.supplier_cells
            SET reserved_atoms = reserved_atoms - ${totalReserved.toString()}::numeric,
                balance_atoms = balance_atoms - ${spentAtoms.toString()}::numeric,
                spent_atoms = spent_atoms + ${spentAtoms.toString()}::numeric,
                revision = revision + 1
            WHERE account_id = ${reservation.account_id}::uuid AND currency = ${reservation.currency} AND cell = ${reservation.cell}
          `;
      }
      if (openHolds.length > 0) {
        await tx`
          UPDATE public.billing_holds SET supplier_lease_id = NULL
          WHERE request_id = ANY(${openHolds.map(({ request_id }) => request_id)}::uuid[])
        `;
      }
      await tx`
          UPDATE public.supplier_leases
          SET state = 'CLOSED', remaining_atoms = 0, spent_atoms = 0, updated_at = now()
          WHERE id = ${leaseId}
        `;
      return true;
    })
    .catch((error: unknown) => {
      if (postgresState(error) === "55P03") return null;
      throw error;
    });
}

export type LeaseSweepCursor = { id: string; expires_at: string };

export async function sweepExpiredLeaseBatch(
  db: SQL,
  side: "wallet" | "supplier" | "api_key",
  limit: number,
  after: LeaseSweepCursor | undefined,
  close: (leaseId: string, expiredOnly: boolean) => Promise<boolean>,
): Promise<{ closed: number; next: LeaseSweepCursor | undefined }> {
  const table =
    side === "wallet"
      ? db`public.wallet_leases`
      : side === "supplier"
        ? db`public.supplier_leases`
        : db`public.api_key_leases`;
  const load = (cursor?: LeaseSweepCursor) => db<LeaseSweepCursor[]>`
    SELECT l.id::text, l.expires_at::text FROM ${table} l
    WHERE l.state = 'ACTIVE' AND l.expires_at <= now()
      ${cursor ? db`AND (l.expires_at, l.id) > (${cursor.expires_at}::timestamptz, ${cursor.id}::uuid)` : db``}
    ORDER BY l.expires_at, l.id
    LIMIT ${limit}
  `;
  let rows = await load(after);
  if (after && rows.length === 0) {
    after = undefined;
    rows = await load();
  }
  let closed = 0;
  for (const row of rows) {
    if (await close(row.id, true)) closed++;
  }
  const next = rows.length === limit && (after || closed < rows.length) ? rows.at(-1) : undefined;
  return { closed, next };
}

export async function renewOwnedLeases(
  db: SQL,
  side: "wallet" | "supplier",
  nodeId: string,
  leaseIds: string[],
  leaseTtlMs: number,
  onFailure?: () => void,
): Promise<Map<string, number>> {
  if (leaseIds.length === 0) return new Map();
  const rows = await db
    .begin(async (tx) => {
      await lockLeaseAdvisoryTx(tx, side, leaseIds);
      return side === "wallet"
        ? tx<{ id: string; expires_ms: number }[]>`
            WITH eligible AS MATERIALIZED (
              SELECT l.id
              FROM public.wallet_leases l
              JOIN public.wallets w ON w.id = l.wallet_id
              WHERE l.id = ANY(${leaseIds}::uuid[]) AND l.node_id = ${nodeId}
                AND l.state = 'ACTIVE' AND l.expires_at > clock_timestamp() AND w.freeze_reason IS NULL
              ORDER BY l.id FOR NO KEY UPDATE OF l
            )
            UPDATE public.wallet_leases l
            SET expires_at = GREATEST(l.expires_at, clock_timestamp() + ${leaseTtlMs} * interval '1 millisecond'), updated_at = now()
            FROM eligible
            WHERE l.id = eligible.id AND l.expires_at > clock_timestamp()
            RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::float8 AS expires_ms
          `
        : tx<{ id: string; expires_ms: number }[]>`
            WITH eligible AS MATERIALIZED (
              SELECT l.id
              FROM public.supplier_leases l
              JOIN public.upstream_accounts a ON a.id = l.account_id
              WHERE l.id = ANY(${leaseIds}::uuid[]) AND l.node_id = ${nodeId}
                AND l.state = 'ACTIVE' AND l.expires_at > clock_timestamp() AND a.state = 'ACTIVE'
              ORDER BY l.id FOR NO KEY UPDATE OF l
            )
            UPDATE public.supplier_leases l
            SET expires_at = GREATEST(l.expires_at, clock_timestamp() + ${leaseTtlMs} * interval '1 millisecond'), updated_at = now()
            FROM eligible
            WHERE l.id = eligible.id AND l.expires_at > clock_timestamp()
            RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::float8 AS expires_ms
          `;
    })
    .catch(() => {
      onFailure?.();
      return [];
    });
  return new Map(rows.map((r) => [String(r.id), Number(r.expires_ms)]));
}
