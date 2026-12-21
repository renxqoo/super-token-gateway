import type { SQL } from "bun";
import type { SpendLimitWindow } from "./types.ts";
import {
  isRetryableLedgerTransactionError,
  MAX_ATOMS,
  postgresState,
  timestampMs,
} from "./funds.ts";
import {
  flushDirtyKeySpends,
  keySpendColumns,
  toKeySpendRow,
  type KeySpendRow,
} from "./key-spend.ts";
import {
  computeAdaptiveLeaseChunk,
  LEASE_MIN_MULTIPLIER,
  LEASE_MIN_WALLET_CHUNK,
  LEASE_TARGET_MULTIPLIER,
} from "./lease-refill.ts";

const schemaHasKeyLeases = new WeakMap<SQL, boolean>();

export async function hasApiKeyLeaseSchema(tx: SQL, db?: SQL): Promise<boolean> {
  if (db && schemaHasKeyLeases.get(db)) return true;
  const [row] = await tx<{ ok: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM pg_attribute
      WHERE attrelid = 'public.billing_holds'::regclass
        AND attname = 'api_key_lease_id'
        AND NOT attisdropped
    ) AS ok
  `;
  if (row?.ok) {
    if (db) schemaHasKeyLeases.set(db, true);
    return true;
  }
  return false;
}

export type ActiveApiKeyLease = {
  leaseId: string;
  apiKeyId: string;
  billingAccountId: string;
  spendLimitWindow: SpendLimitWindow;
  windowStartMs: number;
  windowExpiresAtMs: number | null;
  initialGrantAtoms: bigint;
  burnedAtoms: bigint;
  burnWindowStartMs: number;
  maxObservedQuote: bigint;
  remainingInPg: bigint;
  freeInMemory: bigint;
  expiresAtMs: number;
  inFlightHolds: number;
  closing: boolean;
  lastUsedAtMs: number;
};

export type NewApiKeyLeaseRow = {
  id: string;
  api_key_id: string;
  billing_account_id: string;
  spend_limit_window: SpendLimitWindow;
  window_start: string;
  window_expires_at: string | null;
  remaining_atoms: string;
  expires_at: string;
};

export type ApiKeyLeaseDemand = {
  keyRow: KeySpendRow;
  walletKey: string;
  maxQuote: bigint;
  count: number;
};

export function apiKeyLeaseKey(apiKeyId: string): string {
  return apiKeyId.toLowerCase();
}

export function nextSpendWindowBoundaryMs(window: SpendLimitWindow, nowMs: number): number {
  const d = new Date(nowMs);
  if (window === "DAILY") {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export function prepareNewApiKeyLeases(
  demands: Map<string, ApiKeyLeaseDemand>,
  leases: {
    hasApiKey: (apiKeyId: string) => boolean;
    hasWallet: (wk: string) => boolean;
    ttlMs: number;
  },
  createdWalletKeys: ReadonlySet<string>,
  dbNowMs: number,
  localNowMs: number,
): { rows: NewApiKeyLeaseRow[]; created: ActiveApiKeyLease[] } {
  const rows: NewApiKeyLeaseRow[] = [];
  const created: ActiveApiKeyLease[] = [];

  for (const [kk, demand] of demands) {
    if (demand.count < 4 || leases.hasApiKey(kk)) continue;
    if (!leases.hasWallet(demand.walletKey) && !createdWalletKeys.has(demand.walletKey)) continue;
    const k = demand.keyRow;
    if (k.spend_limit_atoms === null) continue;
    const windowExpiresAtMs = nextSpendWindowBoundaryMs(k.spend_limit_window, dbNowMs);
    if (windowExpiresAtMs <= dbNowMs + 2000) continue;
    const free = k.spend_limit_atoms - k.current.spent_atoms - k.reserved_atoms;
    if (free < demand.maxQuote * LEASE_MIN_MULTIPLIER) continue;
    const chunk = computeAdaptiveLeaseChunk({
      burnedAtoms: 0n,
      elapsedMs: 0,
      maxQuote: demand.maxQuote,
      baseTargetMultiplier: LEASE_TARGET_MULTIPLIER,
      minChunk: LEASE_MIN_WALLET_CHUNK,
      availableCap: free,
      storageHeadroom: MAX_ATOMS - k.reserved_atoms,
    });
    if (chunk === 0n) continue;

    k.reserved_atoms += chunk;
    k.dirty = true;
    const leaseId = crypto.randomUUID().toLowerCase();
    const apiKeyId = k.id.toLowerCase();
    const billingAccountId = k.billing_account_id.toLowerCase();
    const leaseWindowStartMs = Math.max(
      k.current.start_ms,
      k.monthly.start_ms,
      k.lifetime.start_ms,
    );
    const expiresAtMs = Math.min(dbNowMs + leases.ttlMs, windowExpiresAtMs);
    rows.push({
      id: leaseId,
      api_key_id: apiKeyId,
      billing_account_id: billingAccountId,
      spend_limit_window: k.spend_limit_window,
      window_start: new Date(leaseWindowStartMs).toISOString(),
      window_expires_at: new Date(windowExpiresAtMs).toISOString(),
      remaining_atoms: chunk.toString(),
      expires_at: new Date(expiresAtMs).toISOString(),
    });
    created.push({
      leaseId,
      apiKeyId,
      billingAccountId,
      spendLimitWindow: k.spend_limit_window,
      windowStartMs: leaseWindowStartMs,
      windowExpiresAtMs,
      initialGrantAtoms: chunk,
      burnedAtoms: 0n,
      burnWindowStartMs: localNowMs,
      maxObservedQuote: demand.maxQuote,
      remainingInPg: chunk,
      freeInMemory: chunk,
      expiresAtMs,
      inFlightHolds: 0,
      closing: false,
      lastUsedAtMs: localNowMs,
    });
  }

  return { rows, created };
}

export async function insertApiKeyLeasesTx(
  tx: SQL,
  nodeId: string,
  rows: readonly NewApiKeyLeaseRow[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx`
    INSERT INTO public.api_key_leases (
      id, node_id, api_key_id, billing_account_id, spend_limit_window,
      window_start, window_expires_at, remaining_atoms, spent_atoms, state, expires_at
    )
    SELECT
      u.id, ${nodeId}, u.api_key_id, u.billing_account_id, u.spend_limit_window,
      u.window_start, u.window_expires_at, u.remaining_atoms, 0, 'ACTIVE', u.expires_at
    FROM unnest(
      ${rows.map((l) => l.id)}::uuid[],
      ${rows.map((l) => l.api_key_id)}::uuid[],
      ${rows.map((l) => l.billing_account_id)}::uuid[],
      ${rows.map((l) => l.spend_limit_window)}::text[],
      ${rows.map((l) => l.window_start)}::timestamptz[],
      ${rows.map((l) => l.window_expires_at)}::timestamptz[],
      ${rows.map((l) => l.remaining_atoms)}::numeric[],
      ${rows.map((l) => l.expires_at)}::timestamptz[]
    ) AS u(
      id, api_key_id, billing_account_id, spend_limit_window,
      window_start, window_expires_at, remaining_atoms, expires_at
    )
  `;
}

export async function refillApiKeyLeaseInPg(
  db: SQL,
  nodeId: string,
  currentLease: ActiveApiKeyLease,
  ttlMs: number,
): Promise<ActiveApiKeyLease | null> {
  return db
    .begin(async (tx) => {
      const [raw] = await tx`
        SELECT ${keySpendColumns(tx)},
          enabled,
          expires_at,
          floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
        FROM public.api_keys
        WHERE id = ${currentLease.apiKeyId}::uuid
        FOR NO KEY UPDATE NOWAIT
      `;
      if (!raw) return null;
      const dbNowMs = Number(raw.clock_ms);
      if (raw.enabled !== true) return null;
      if (raw.expires_at !== null && timestampMs(raw.expires_at) <= dbNowMs) return null;
      const row = toKeySpendRow({ ...raw, now_ms: dbNowMs });
      if (
        row.spend_limit_atoms === null ||
        row.billing_account_id.toLowerCase() !== currentLease.billingAccountId.toLowerCase() ||
        row.spend_limit_window !== currentLease.spendLimitWindow
      ) {
        return null;
      }
      const [enterprise] = await tx<{ billing_account_id: string }[]>`
        SELECT billing_account_id
        FROM public.enterprise_accounts
        WHERE billing_account_id = ${row.billing_account_id}::uuid
      `;
      if (enterprise) return null;

      const windowExpiresAtMs = nextSpendWindowBoundaryMs(row.spend_limit_window, dbNowMs);
      if (windowExpiresAtMs <= dbNowMs + 2000) return null;

      const free = row.spend_limit_atoms - row.current.spent_atoms - row.reserved_atoms;
      if (free <= 0n) return null;
      const localNowMs = Date.now();
      const maxQuote = currentLease.maxObservedQuote > 0n ? currentLease.maxObservedQuote : 1n;
      const chunk = computeAdaptiveLeaseChunk({
        burnedAtoms: currentLease.burnedAtoms,
        elapsedMs: localNowMs - currentLease.burnWindowStartMs,
        maxQuote,
        baseTargetMultiplier: LEASE_TARGET_MULTIPLIER,
        minChunk: LEASE_MIN_WALLET_CHUNK,
        availableCap: free,
        storageHeadroom: MAX_ATOMS - row.reserved_atoms,
      });
      if (chunk === 0n) return null;

      row.reserved_atoms += chunk;
      row.dirty = true;
      await flushDirtyKeySpends(tx, [row]);

      const leaseId = crypto.randomUUID().toLowerCase();
      const apiKeyId = row.id.toLowerCase();
      const billingAccountId = row.billing_account_id.toLowerCase();
      const leaseWindowStartMs = Math.max(
        row.current.start_ms,
        row.monthly.start_ms,
        row.lifetime.start_ms,
      );
      const expiresAtMs = Math.min(dbNowMs + ttlMs, windowExpiresAtMs);
      await tx`
        INSERT INTO public.api_key_leases (
          id, node_id, api_key_id, billing_account_id, spend_limit_window,
          window_start, window_expires_at, remaining_atoms, spent_atoms, state, expires_at
        ) VALUES (
          ${leaseId}::uuid,
          ${nodeId},
          ${apiKeyId}::uuid,
          ${billingAccountId}::uuid,
          ${row.spend_limit_window},
          ${new Date(leaseWindowStartMs).toISOString()}::timestamptz,
          ${new Date(windowExpiresAtMs).toISOString()}::timestamptz,
          ${chunk.toString()}::numeric,
          0,
          'ACTIVE',
          ${new Date(expiresAtMs).toISOString()}::timestamptz
        )
      `;
      return {
        leaseId,
        apiKeyId,
        billingAccountId,
        spendLimitWindow: row.spend_limit_window,
        windowStartMs: leaseWindowStartMs,
        windowExpiresAtMs,
        initialGrantAtoms: chunk,
        burnedAtoms: 0n,
        burnWindowStartMs: localNowMs,
        maxObservedQuote: maxQuote,
        remainingInPg: chunk,
        freeInMemory: chunk,
        expiresAtMs,
        inFlightHolds: 0,
        closing: false,
        lastUsedAtMs: localNowMs,
      };
    })
    .catch((error: unknown) => {
      if (postgresState(error) === "55P03" || isRetryableLedgerTransactionError(error)) return null;
      throw error;
    });
}
