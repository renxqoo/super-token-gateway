import type { SQL } from "bun";
import { timestampMs } from "./funds.ts";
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
  changeKeySpendWindow(row, window, Number(clock!.now_ms));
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

export async function getApiKeySpend(db: SQL, keyId: string): Promise<ApiKeySpendSnapshot | null> {
  const rows = await db`
    SELECT ${keySpendColumns(db)}, spend_window_start::text AS stored_window_start
    FROM public.api_keys WHERE id = ${keyId}
  `;
  if (!rows.length) return null;
  const row = toKeySpendRow(rows[0]!);
  if (row.spend_limit_atoms === null) {
    const [usage] = await db<{ spent_atoms: string }[]>`
      SELECT coalesce(sum(c.customer_atoms - c.refunded_atoms), 0)::text AS spent_atoms
      FROM public.billing_charges c
      LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
      WHERE c.api_key_id = ${keyId} AND coalesce(h.key_reserved_atoms, 0) = 0
        AND coalesce(h.created_at, c.created_at) >= greatest(
          ${new Date(row.current.start_ms).toISOString()}::timestamptz,
          ${String(rows[0]!.stored_window_start)}::timestamptz
        )
    `;
    row.current.spent_atoms += BigInt(usage!.spent_atoms);
  }
  return keySpendSnapshot(row);
}

export async function resetApiKeySpend(
  db: SQL,
  keyId: string,
): Promise<ApiKeySpendSnapshot | null> {
  const rows = await db`
    UPDATE public.api_keys
    SET spent_atoms = 0, spend_window_start = now(),
      monthly_spent_atoms = 0, monthly_window_start = now(),
      lifetime_spent_atoms = 0, lifetime_window_start = now()
    WHERE id = ${keyId}
    RETURNING ${keySpendColumns(db)}
  `;
  return rows.length ? keySpendSnapshot(toKeySpendRow(rows[0]!)) : null;
}
