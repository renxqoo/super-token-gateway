import type { SQL } from "bun";
import { postgresState, timestampMs } from "./funds.ts";
import { lockLeaseAdvisoryTx } from "./lease-advisory.ts";
import {
  countKeySpend,
  flushDirtyKeySpends,
  keySpendColumns,
  toKeySpendRow,
  type KeySpendRow,
} from "./key-spend.ts";

export async function closeApiKeyLease(
  db: SQL,
  leaseId: string,
  expiredOnly: boolean,
): Promise<boolean | null> {
  const [meta] = await db<{ api_key_id: string }[]>`
    SELECT api_key_id::text AS api_key_id
    FROM public.api_key_leases
    WHERE id = ${leaseId}::uuid AND state = 'ACTIVE'
  `;
  if (!meta) return false;
  const apiKeyId = meta.api_key_id.toLowerCase();

  return db
    .begin(async (tx) => {
      const keyRows = await tx`
        SELECT ${keySpendColumns(tx)},
          floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
        FROM public.api_keys
        WHERE id = ${apiKeyId}::uuid
        FOR NO KEY UPDATE
      `;
      if (!keyRows.length) return false;
      const keyRow = toKeySpendRow({ ...keyRows[0]!, now_ms: keyRows[0]!.clock_ms });

      await lockLeaseAdvisoryTx(tx, "api_key", [leaseId]);
      const klRows = await tx`
        SELECT id::text AS id, api_key_id::text AS api_key_id,
          billing_account_id::text AS billing_account_id,
          window_start, remaining_atoms::text AS remaining_atoms,
          spent_atoms::text AS spent_atoms, state
        FROM public.api_key_leases
        WHERE id = ${leaseId}::uuid
          AND state = 'ACTIVE'
          AND (NOT ${expiredOnly}::boolean OR expires_at <= clock_timestamp())
        FOR UPDATE
      `;
      if (!klRows.length) return false;
      const kl = klRows[0]!;
      const klKeyId = String(kl.api_key_id).toLowerCase();
      const klAcctId = String(kl.billing_account_id).toLowerCase();
      if (klKeyId !== apiKeyId) return null;

      const candidateHoldRows = await tx<{ request_id: string }[]>`
        SELECT request_id::text AS request_id
        FROM public.billing_holds
        WHERE state IN ('HELD', 'UNKNOWN') AND api_key_lease_id = ${leaseId}::uuid
        ORDER BY request_id
      `;
      const candidateIds = candidateHoldRows.map((r) => r.request_id);
      const openHolds = candidateIds.length
        ? await tx<
            {
              request_id: string;
              api_key_id: string | null;
              billing_account_id: string;
              held_atoms: string;
              key_reserved_atoms: string;
            }[]
          >`
            SELECT request_id::text AS request_id, api_key_id::text AS api_key_id,
              billing_account_id::text AS billing_account_id,
              held_atoms::text AS held_atoms, key_reserved_atoms::text AS key_reserved_atoms
            FROM public.billing_holds
            WHERE request_id = ANY(${candidateIds}::uuid[])
              AND api_key_lease_id = ${leaseId}::uuid
              AND state IN ('HELD', 'UNKNOWN')
            ORDER BY request_id
            FOR NO KEY UPDATE NOWAIT
          `
        : [];

      const remainingAtoms = BigInt(String(kl.remaining_atoms));
      const spentAtoms = BigInt(String(kl.spent_atoms ?? "0"));
      let openReserved = 0n;
      for (const oh of openHolds) {
        if (
          oh.api_key_id?.toLowerCase() !== klKeyId ||
          oh.billing_account_id.toLowerCase() !== klAcctId ||
          BigInt(oh.key_reserved_atoms) !== 0n
        ) {
          return null;
        }
        openReserved += BigInt(oh.held_atoms);
      }
      if (openReserved > remainingAtoms) return null;
      if (keyRow.reserved_atoms < remainingAtoms + spentAtoms) return null;

      if (openHolds.length > 0) {
        await tx`
          UPDATE public.billing_holds AS h
          SET key_reserved_atoms = h.held_atoms,
              api_key_lease_id = NULL
          WHERE h.request_id = ANY(${openHolds.map((h) => h.request_id)}::uuid[])
        `;
      }

      const unused = remainingAtoms - openReserved;
      const totalRelease = unused + spentAtoms;
      if (totalRelease > 0n) {
        keyRow.reserved_atoms -= totalRelease;
        keyRow.dirty = true;
      }
      if (spentAtoms > 0n) {
        countKeySpend(keyRow, timestampMs(kl.window_start), spentAtoms);
      }
      await flushDirtyKeySpends(tx, [keyRow]);
      await tx`
        UPDATE public.api_key_leases
        SET state = 'CLOSED', remaining_atoms = 0, spent_atoms = 0, updated_at = now()
        WHERE id = ${leaseId}::uuid
      `;
      return true;
    })
    .catch((error: unknown) => {
      if (postgresState(error) === "55P03") return null;
      throw error;
    });
}

export async function closeIdleApiKeyLeaseBatch(
  db: SQL,
  nodeId: string,
  leaseIds: string[],
): Promise<string[]> {
  if (leaseIds.length === 0) return [];
  const normalizedIds = [...new Set(leaseIds.map((id) => id.toLowerCase()))].sort();
  return db.begin(async (tx) => {
    const candidateLeases = await tx<{ id: string; api_key_id: string }[]>`
      SELECT id::text AS id, api_key_id::text AS api_key_id
      FROM public.api_key_leases
      WHERE id = ANY(${normalizedIds}::uuid[])
        AND node_id = ${nodeId}
        AND state = 'ACTIVE'
        AND (window_expires_at IS NULL OR window_expires_at > clock_timestamp())
      ORDER BY api_key_id, id
    `;
    if (candidateLeases.length === 0) return [];
    const sortedKeyIds = [
      ...new Set(candidateLeases.map((r) => r.api_key_id.toLowerCase())),
    ].sort();
    const lockedKeyRows = await tx`
      SELECT ${keySpendColumns(tx)},
        floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
      FROM public.api_keys
      WHERE id = ANY(${sortedKeyIds}::uuid[])
      ORDER BY id
      FOR NO KEY UPDATE SKIP LOCKED
    `;
    if (lockedKeyRows.length === 0) return [];
    const keysById = new Map<string, KeySpendRow>();
    for (const raw of lockedKeyRows) {
      const row = toKeySpendRow({ ...raw, now_ms: raw.clock_ms });
      keysById.set(row.id.toLowerCase(), row);
    }
    const lockedKeyIds = [...keysById.keys()].sort();
    const candidateLeaseIds = candidateLeases
      .filter((r) => keysById.has(r.api_key_id.toLowerCase()))
      .map((r) => r.id.toLowerCase());
    if (candidateLeaseIds.length === 0) return [];
    await lockLeaseAdvisoryTx(tx, "api_key", candidateLeaseIds);

    const lockedLeases = await tx<
      {
        id: string;
        api_key_id: string;
        window_start: Date | string;
        remaining_atoms: string;
        spent_atoms: string;
      }[]
    >`
      SELECT l.id::text AS id, l.api_key_id::text AS api_key_id,
        l.window_start, l.remaining_atoms::text AS remaining_atoms,
        l.spent_atoms::text AS spent_atoms
      FROM public.api_key_leases l
      JOIN public.api_keys k ON k.id = l.api_key_id
      WHERE l.id = ANY(${candidateLeaseIds}::uuid[])
        AND l.api_key_id = ANY(${lockedKeyIds}::uuid[])
        AND l.node_id = ${nodeId}
        AND l.state = 'ACTIVE'
        AND l.window_expires_at IS NOT NULL
        AND l.window_expires_at > clock_timestamp()
        AND l.window_start >= date_trunc('milliseconds', k.spend_window_start)
        AND l.window_start >= date_trunc('milliseconds', k.monthly_window_start)
        AND l.window_start >= date_trunc('milliseconds', k.lifetime_window_start)
        AND k.monthly_window_start >= date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        AND (
          k.spend_limit_window <> 'DAILY'
          OR k.spend_window_start >= date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        )
        AND (
          k.spend_limit_window <> 'MONTHLY'
          OR k.spend_window_start >= date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        )
      ORDER BY l.id
      FOR UPDATE OF l SKIP LOCKED
    `;
    if (lockedLeases.length === 0) return [];

    const lockedLeaseIds = lockedLeases.map((l) => l.id.toLowerCase());
    const busyRows = await tx<{ api_key_lease_id: string }[]>`
      SELECT DISTINCT api_key_lease_id::text AS api_key_lease_id
      FROM public.billing_holds
      WHERE api_key_lease_id = ANY(${lockedLeaseIds}::uuid[])
        AND state IN ('HELD', 'UNKNOWN')
    `;
    const busyIds = new Set(busyRows.map((r) => r.api_key_lease_id.toLowerCase()));

    const closableIds: string[] = [];
    const touchedKeys = new Set<KeySpendRow>();
    for (const lease of lockedLeases) {
      const id = lease.id.toLowerCase();
      if (busyIds.has(id)) continue;
      const keyRow = keysById.get(lease.api_key_id.toLowerCase());
      if (!keyRow) continue;
      const remaining = BigInt(lease.remaining_atoms);
      const spent = BigInt(lease.spent_atoms);
      const total = remaining + spent;
      if (keyRow.reserved_atoms < total) continue;
      if (total > 0n) {
        keyRow.reserved_atoms -= total;
        keyRow.dirty = true;
      }
      if (spent > 0n) {
        countKeySpend(keyRow, timestampMs(lease.window_start), spent);
      }
      touchedKeys.add(keyRow);
      closableIds.push(id);
    }
    if (closableIds.length === 0) return [];

    await flushDirtyKeySpends(tx, touchedKeys);
    await tx`
      UPDATE public.api_key_leases
      SET state = 'CLOSED', remaining_atoms = 0, spent_atoms = 0, updated_at = now()
      WHERE id = ANY(${closableIds}::uuid[])
    `;
    return closableIds;
  });
}

export async function renewOwnedApiKeyLeases(
  db: SQL,
  nodeId: string,
  leaseIds: string[],
  leaseTtlMs: number,
  onFailure?: () => void,
): Promise<Map<string, number>> {
  if (leaseIds.length === 0) return new Map();
  const rows = await db
    .begin(async (tx) => {
      await lockLeaseAdvisoryTx(tx, "api_key", leaseIds);
      return tx<{ id: string; expires_ms: number }[]>`
        WITH eligible AS MATERIALIZED (
          SELECT l.id
          FROM public.api_key_leases l
          JOIN public.api_keys k ON k.id = l.api_key_id
          WHERE l.id = ANY(${leaseIds}::uuid[])
            AND l.node_id = ${nodeId}
            AND l.state = 'ACTIVE'
            AND l.expires_at > clock_timestamp()
            AND (l.window_expires_at IS NULL OR l.window_expires_at > clock_timestamp() + interval '2 seconds')
            AND k.spend_limit_atoms IS NOT NULL
            AND k.spend_limit_window = l.spend_limit_window
            AND k.enabled
            AND (k.expires_at IS NULL OR k.expires_at > clock_timestamp())
          ORDER BY l.id
          FOR NO KEY UPDATE OF l
        )
        UPDATE public.api_key_leases l
        SET expires_at = LEAST(
              GREATEST(l.expires_at, clock_timestamp() + ${leaseTtlMs} * interval '1 millisecond'),
              COALESCE(l.window_expires_at, 'infinity'::timestamptz)
            ),
            updated_at = now()
        FROM eligible
        WHERE l.id = eligible.id
          AND l.expires_at > clock_timestamp()
          AND (l.window_expires_at IS NULL OR l.window_expires_at > clock_timestamp() + interval '2 seconds')
        RETURNING l.id::text AS id, (extract(epoch FROM l.expires_at) * 1000)::float8 AS expires_ms
      `;
    })
    .catch(() => {
      onFailure?.();
      return [];
    });
  return new Map(rows.map((r) => [r.id.toLowerCase(), Number(r.expires_ms)]));
}
