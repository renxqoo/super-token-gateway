import type { SQL } from "bun";
import { timestampMs } from "./funds.ts";
import { lockActiveApiKeyLeasesAdvisoryTx } from "./lease-advisory.ts";
import type { ApiKeySpendSnapshot, SpendLimitWindow } from "./types.ts";

type KeySpendCounter = { start_ms: number; spent_atoms: bigint };

export type KeySpendRow = {
  id: string;
  billing_account_id: string;
  spend_limit_atoms: bigint | null;
  spend_limit_window: SpendLimitWindow;
  window_changed_at_ms: number;
  current: KeySpendCounter;
  monthly: KeySpendCounter;
  lifetime: KeySpendCounter;
  reserved_atoms: bigint;
  dirty: boolean;
};

export function computeSpendWindowStartMs(
  window: SpendLimitWindow,
  nowMs: number,
  storedStartMs: number,
): number {
  if (window === "LIFETIME") return storedStartMs;
  const d = new Date(nowMs);
  if (window === "DAILY") {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function rolloverKeySpendInMemory(row: KeySpendRow, nowMs: number): void {
  const monthStart = computeSpendWindowStartMs("MONTHLY", nowMs, row.monthly.start_ms);
  if (monthStart > row.monthly.start_ms) {
    row.monthly = { start_ms: monthStart, spent_atoms: 0n };
    row.dirty = true;
  }
  const heldFrom = Math.max(row.current.start_ms, row.window_changed_at_ms);
  const currentStart = computeSpendWindowStartMs(row.spend_limit_window, nowMs, heldFrom);
  if (currentStart > heldFrom) {
    row.current = { start_ms: currentStart, spent_atoms: 0n };
    row.dirty = true;
  }
}

export function countKeySpend(row: KeySpendRow, heldAtMs: number, deltaAtoms: bigint): void {
  for (const counter of [row.current, row.monthly, row.lifetime]) {
    if (heldAtMs < counter.start_ms) continue;
    const spent = counter.spent_atoms + deltaAtoms;
    counter.spent_atoms = spent > 0n ? spent : 0n;
  }
  row.dirty = true;
}

export function changeKeySpendWindow(
  row: KeySpendRow,
  window: SpendLimitWindow,
  nowMs: number,
): void {
  rolloverKeySpendInMemory(row, nowMs);
  const counters = { DAILY: row.current, MONTHLY: row.monthly, LIFETIME: row.lifetime };
  if (counters[window].start_ms < row.current.start_ms) row.current = { ...counters[window] };
  row.spend_limit_window = window;
  row.window_changed_at_ms = nowMs;
  row.dirty = true;
}

export function keySpendColumns(tx: SQL) {
  return tx`
    id, billing_account_id, spend_limit_atoms::text, spend_limit_window, spend_window_changed_at,
    spend_window_start, spent_atoms::text, monthly_window_start, monthly_spent_atoms::text,
    lifetime_window_start, lifetime_spent_atoms::text, reserved_atoms::text,
    floor(extract(epoch from now()) * 1000)::bigint AS now_ms
  `;
}

export function toKeySpendRow(raw: Record<string, unknown>): KeySpendRow {
  const row: KeySpendRow = {
    id: String(raw.id),
    billing_account_id: String(raw.billing_account_id),
    spend_limit_atoms:
      raw.spend_limit_atoms === null || raw.spend_limit_atoms === undefined
        ? null
        : BigInt(String(raw.spend_limit_atoms)),
    spend_limit_window: String(raw.spend_limit_window ?? "LIFETIME") as SpendLimitWindow,
    window_changed_at_ms: timestampMs(raw.spend_window_changed_at),
    current: {
      start_ms: timestampMs(raw.spend_window_start),
      spent_atoms: BigInt(String(raw.spent_atoms ?? "0")),
    },
    monthly: {
      start_ms: timestampMs(raw.monthly_window_start),
      spent_atoms: BigInt(String(raw.monthly_spent_atoms ?? "0")),
    },
    lifetime: {
      start_ms: timestampMs(raw.lifetime_window_start),
      spent_atoms: BigInt(String(raw.lifetime_spent_atoms ?? "0")),
    },
    reserved_atoms: BigInt(String(raw.reserved_atoms ?? "0")),
    dirty: false,
  };
  rolloverKeySpendInMemory(row, Number(raw.now_ms));
  return row;
}

export async function flushDirtyKeySpends(tx: SQL, rows: Iterable<KeySpendRow>): Promise<void> {
  const dirty: KeySpendRow[] = [];
  for (const r of rows) {
    if (r.dirty) dirty.push(r);
  }
  if (dirty.length === 0) return;
  const starts = (name: "current" | "monthly") =>
    dirty.map((r) => new Date(r[name].start_ms).toISOString());
  const spent = (name: "current" | "monthly" | "lifetime") =>
    dirty.map((r) => r[name].spent_atoms.toString());
  await tx`
    UPDATE public.api_keys AS k SET
      spend_window_start = u.spend_window_start,
      spent_atoms = u.spent_atoms,
      monthly_window_start = u.monthly_window_start,
      monthly_spent_atoms = u.monthly_spent_atoms,
      lifetime_spent_atoms = u.lifetime_spent_atoms,
      reserved_atoms = u.reserved_atoms
    FROM unnest(
      ${dirty.map((r) => r.id)}::uuid[],
      ${starts("current")}::timestamptz[],
      ${spent("current")}::numeric[],
      ${starts("monthly")}::timestamptz[],
      ${spent("monthly")}::numeric[],
      ${spent("lifetime")}::numeric[],
      ${dirty.map((r) => r.reserved_atoms.toString())}::numeric[]
    ) AS u(id, spend_window_start, spent_atoms, monthly_window_start, monthly_spent_atoms,
      lifetime_spent_atoms, reserved_atoms)
    WHERE k.id = u.id
  `;
}

export async function flushAndInvalidateApiKeyLeasesTx(
  tx: SQL,
  keyRow: KeySpendRow,
  mode: "flush_only" | "close_or_expire",
): Promise<void> {
  const lockedIds = await lockActiveApiKeyLeasesAdvisoryTx(tx, keyRow.id);
  if (lockedIds.length === 0) return;
  const leases = await tx<
    {
      id: string;
      window_start: Date | string;
      remaining_atoms: string;
      spent_atoms: string;
    }[]
  >`
    SELECT id::text AS id, window_start, remaining_atoms::text AS remaining_atoms,
      spent_atoms::text AS spent_atoms
    FROM public.api_key_leases
    WHERE id = ANY(${lockedIds}::uuid[]) AND state = 'ACTIVE'
    ORDER BY id
    FOR UPDATE
  `;
  if (leases.length === 0) return;

  const busyIds = new Set<string>();
  if (mode === "close_or_expire") {
    const leaseIds = leases.map((l) => l.id);
    const busyRows = await tx<{ api_key_lease_id: string }[]>`
      SELECT DISTINCT api_key_lease_id::text AS api_key_lease_id
      FROM public.billing_holds
      WHERE api_key_lease_id = ANY(${leaseIds}::uuid[])
        AND state IN ('HELD', 'UNKNOWN')
    `;
    for (const r of busyRows) {
      busyIds.add(r.api_key_lease_id.toLowerCase());
    }
  }

  const closeIds: string[] = [];
  const expireIds: string[] = [];
  const flushIds: string[] = [];
  for (const lease of leases) {
    const leaseId = lease.id.toLowerCase();
    const spent = BigInt(lease.spent_atoms);
    const remaining = BigInt(lease.remaining_atoms);
    if (spent > 0n) {
      countKeySpend(keyRow, timestampMs(lease.window_start), spent);
      keyRow.reserved_atoms = keyRow.reserved_atoms >= spent ? keyRow.reserved_atoms - spent : 0n;
      keyRow.dirty = true;
    }
    if (mode === "close_or_expire") {
      if (!busyIds.has(leaseId)) {
        if (remaining > 0n) {
          keyRow.reserved_atoms =
            keyRow.reserved_atoms >= remaining ? keyRow.reserved_atoms - remaining : 0n;
          keyRow.dirty = true;
        }
        closeIds.push(leaseId);
      } else {
        expireIds.push(leaseId);
      }
    } else if (spent > 0n) {
      flushIds.push(leaseId);
    }
  }

  await flushDirtyKeySpends(tx, [keyRow]);
  if (closeIds.length > 0) {
    await tx`
      UPDATE public.api_key_leases
      SET state = 'CLOSED', remaining_atoms = 0, spent_atoms = 0, updated_at = now()
      WHERE id = ANY(${closeIds}::uuid[])
    `;
  }
  if (expireIds.length > 0) {
    await tx`
      UPDATE public.api_key_leases
      SET spent_atoms = 0, expires_at = LEAST(expires_at, clock_timestamp()), updated_at = now()
      WHERE id = ANY(${expireIds}::uuid[])
    `;
  }
  if (flushIds.length > 0) {
    await tx`
      UPDATE public.api_key_leases
      SET spent_atoms = 0, updated_at = now()
      WHERE id = ANY(${flushIds}::uuid[])
    `;
  }
}

export async function moveApiKeySpendWindow(
  tx: SQL,
  keyId: string,
  window: SpendLimitWindow,
): Promise<void> {
  const [locked] = await tx`
    SELECT ${keySpendColumns(tx)} FROM public.api_keys WHERE id = ${keyId} FOR NO KEY UPDATE
  `;
  const [clock] = await tx`
    SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS now_ms
  `;
  const row = toKeySpendRow({ ...locked, ...clock });
  await flushAndInvalidateApiKeyLeasesTx(tx, row, "close_or_expire");
  const [postClock] = await tx`
    SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS now_ms
  `;
  changeKeySpendWindow(row, window, Number(postClock!.now_ms));
  await flushDirtyKeySpends(tx, [row]);
  await tx`
    UPDATE public.api_keys
    SET spend_limit_window = ${row.spend_limit_window},
      spend_window_changed_at = ${new Date(row.window_changed_at_ms).toISOString()}::timestamptz
    WHERE id = ${keyId}
  `;
}

export async function releaseKeyReservationInTx(
  tx: SQL,
  apiKeyId: string | null | undefined,
  keyReservedAtoms: bigint,
): Promise<void> {
  if (!apiKeyId || keyReservedAtoms <= 0n) return;
  await tx`
    UPDATE public.api_keys
    SET reserved_atoms = GREATEST(0, reserved_atoms - ${keyReservedAtoms.toString()}::numeric)
    WHERE id = ${apiKeyId}
  `;
}

function keySpendSnapshot(row: KeySpendRow): ApiKeySpendSnapshot {
  const used = row.current.spent_atoms + row.reserved_atoms;
  const remaining =
    row.spend_limit_atoms === null
      ? null
      : row.spend_limit_atoms > used
        ? (row.spend_limit_atoms - used).toString()
        : "0";
  return {
    id: row.id,
    billing_account_id: row.billing_account_id,
    spend_limit_atoms: row.spend_limit_atoms === null ? null : row.spend_limit_atoms.toString(),
    spend_limit_window: row.spend_limit_window,
    spend_window_start: new Date(row.current.start_ms).toISOString(),
    spent_atoms: row.current.spent_atoms.toString(),
    reserved_atoms: row.reserved_atoms.toString(),
    remaining_atoms: remaining,
  };
}

async function applyActiveKeyLeaseSpend(sql: SQL, row: KeySpendRow): Promise<void> {
  const [leaseSpend] = await sql<
    { current_spent: string; lease_reserved: string; leased_hold_reserved: string }[]
  >`
    SELECT
      coalesce(sum(l.spent_atoms) FILTER (
        WHERE l.window_start >= ${new Date(row.current.start_ms).toISOString()}::timestamptz
      ), 0)::text AS current_spent,
      coalesce(sum(l.remaining_atoms + l.spent_atoms), 0)::text AS lease_reserved,
      coalesce((
        SELECT sum(h.held_atoms)
        FROM public.billing_holds h
        JOIN public.api_key_leases hl ON hl.id = h.api_key_lease_id
        WHERE hl.api_key_id = ${row.id}::uuid
          AND hl.state = 'ACTIVE'
          AND h.state IN ('HELD', 'UNKNOWN')
      ), 0)::text AS leased_hold_reserved
    FROM public.api_key_leases l
    WHERE l.api_key_id = ${row.id}::uuid AND l.state = 'ACTIVE'
  `;
  const currentLeaseSpent = BigInt(leaseSpend?.current_spent ?? "0");
  const leaseReserved = BigInt(leaseSpend?.lease_reserved ?? "0");
  const leasedHoldReserved = BigInt(leaseSpend?.leased_hold_reserved ?? "0");
  row.current.spent_atoms += currentLeaseSpent;
  const directReserved =
    row.reserved_atoms > leaseReserved ? row.reserved_atoms - leaseReserved : 0n;
  row.reserved_atoms = directReserved + leasedHoldReserved;
}

export async function getApiKeySpend(db: SQL, keyId: string): Promise<ApiKeySpendSnapshot | null> {
  return db.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (tx) => {
    const rows = await tx`
      SELECT ${keySpendColumns(tx)}, spend_window_start::text AS stored_window_start,
        floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
      FROM public.api_keys WHERE id = ${keyId}
    `;
    if (!rows.length) return null;
    const row = toKeySpendRow({ ...rows[0]!, now_ms: rows[0]!.clock_ms });
    await applyActiveKeyLeaseSpend(tx, row);
    if (row.spend_limit_atoms === null) {
      const [usage] = await tx<{ spent_atoms: string }[]>`
        SELECT coalesce(sum(c.customer_atoms - c.refunded_atoms), 0)::text AS spent_atoms
        FROM public.billing_charges c
        LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
        WHERE c.billing_account_id = ${row.billing_account_id}::uuid
          AND c.api_key_id = ${keyId}
          AND coalesce(h.key_reserved_atoms, 0) = 0
          AND NOT c.key_spend_counted
          AND c.created_at >= greatest(
            ${new Date(row.current.start_ms).toISOString()}::timestamptz,
            ${String(rows[0]!.stored_window_start)}::timestamptz
          )
          AND coalesce(h.created_at, c.created_at) >= greatest(
            ${new Date(row.current.start_ms).toISOString()}::timestamptz,
            ${String(rows[0]!.stored_window_start)}::timestamptz
          )
      `;
      row.current.spent_atoms += BigInt(usage!.spent_atoms);
    }
    return keySpendSnapshot(row);
  });
}

export async function resetApiKeySpendWithEpoch(
  db: SQL,
  keyId: string,
): Promise<{ spend: ApiKeySpendSnapshot; config_epoch: number } | null> {
  return db.begin(async (tx) => {
    const lockedRows = await tx`
      SELECT ${keySpendColumns(tx)},
        floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
      FROM public.api_keys
      WHERE id = ${keyId}
      FOR UPDATE
    `;
    if (!lockedRows.length) return null;
    await tx`SELECT pg_advisory_xact_lock(88421007, hashtext(${keyId}::uuid::text))`;
    const keyRow = toKeySpendRow({ ...lockedRows[0]!, now_ms: lockedRows[0]!.clock_ms });
    await flushAndInvalidateApiKeyLeasesTx(tx, keyRow, "close_or_expire");
    const rows = await tx`
      WITH ts AS (
        SELECT clock_timestamp() AS now_ts
      )
      UPDATE public.api_keys
      SET spent_atoms = 0, spend_window_start = ts.now_ts,
        monthly_spent_atoms = 0, monthly_window_start = ts.now_ts,
        lifetime_spent_atoms = 0, lifetime_window_start = ts.now_ts
      FROM ts
      WHERE id = ${keyId}
      RETURNING ${keySpendColumns(tx)},
        floor(extract(epoch from ts.now_ts) * 1000)::bigint AS clock_ms
    `;
    if (!rows.length) return null;
    const [epochRow] = await tx<{ version: number }[]>`
      UPDATE public.config_epoch
      SET version = version + 1, updated_at = now()
      WHERE id = 1
      RETURNING version::int AS version
    `;
    const updated = toKeySpendRow({ ...rows[0]!, now_ms: rows[0]!.clock_ms });
    await applyActiveKeyLeaseSpend(tx, updated);
    return {
      spend: keySpendSnapshot(updated),
      config_epoch: Number(epochRow?.version ?? 0),
    };
  });
}

export async function resetApiKeySpend(
  db: SQL,
  keyId: string,
): Promise<ApiKeySpendSnapshot | null> {
  const result = await resetApiKeySpendWithEpoch(db, keyId);
  return result ? result.spend : null;
}
