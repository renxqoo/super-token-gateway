import { type KeySpendRow, keySpendColumns, toKeySpendRow } from "./key-spend.ts";
import {
  type WalletRow,
  toWalletRow,
  walletKey,
  type LotRow,
  sortLots,
  SUPPLIER_CELLS_PER_LANE,
  CELL_COUNT,
  preferredCell,
  walletLane,
  type SupplierCellRow,
  toCellRow,
  supplierKey,
  walletColumns,
  lockLots,
} from "./funds.ts";
import type { AcquireHoldInput } from "./types.ts";
import { readStoredSupplierCell } from "./supplier-reservations.ts";
import type { SQL } from "bun";

async function lockFundedSupplierCell(
  tx: SQL,
  item: AcquireHoldInput,
  supplierAtoms: bigint | null,
) {
  if (supplierAtoms === null) return [];
  const select = tx`
    SELECT account_id, currency, cell, balance_atoms::text, reserved_atoms::text,
      spent_atoms::text, revision::text
    FROM public.supplier_cells
    WHERE account_id = ${item.supplier_account_id} AND currency = ${item.supplier_currency}
      AND balance_atoms - reserved_atoms >= ${supplierAtoms.toString()}::numeric
    ORDER BY (cell - ${preferredCell(item.attempt_id)} + ${CELL_COUNT}) % ${CELL_COUNT}
    LIMIT 1 FOR NO KEY UPDATE
  `;
  const available = await tx`${select} SKIP LOCKED`;
  return available.length ? available : await select;
}

export async function lockTransactionalHoldState({
  keyIds,
  tx,
  billingAccountIds,
  supplierAccounts,
  batchCellCursor,
  cellOffsets,
  items,
  retryContended,
  parsed,
  idempotencyKeys,
}: {
  keyIds: string[];
  tx: SQL;
  billingAccountIds: string[];
  supplierAccounts: string[];
  batchCellCursor: () => number;
  cellOffsets: Buffer<ArrayBufferLike>;
  items: AcquireHoldInput[];
  retryContended: boolean;
  parsed: { item: AcquireHoldInput; customerAtoms: bigint | null; supplierAtoms: bigint | null }[];
  idempotencyKeys: string[];
}) {
  if (idempotencyKeys.length > 0) {
    const intentScopes = items.flatMap(({ billing_account_id, operation, idempotency_key }) =>
      idempotency_key === null ? [] : [`${billing_account_id}:${operation}:${idempotency_key}`],
    );
    await tx`
      SELECT pg_advisory_xact_lock(lock_id)
      FROM (
        SELECT DISTINCT hashtextextended(scope, 88421017) AS lock_id
        FROM unnest(${intentScopes}::text[]) AS intents(scope)
        ORDER BY lock_id
      ) ordered_intents
    `;
  }
  const keySpendsById = new Map<string, KeySpendRow>();
  const enterpriseKeys = new Map<string, string>();
  if (keyIds.length > 0) {
    const lockedKeys = await tx`
          SELECT ${keySpendColumns(tx)}, enterprise_member_id,
            enabled AND (expires_at IS NULL OR expires_at > clock_timestamp()) AS currently_enabled
          FROM public.api_keys
          WHERE id = ANY(${keyIds}::uuid[])
          ORDER BY id
          FOR NO KEY UPDATE
        `;
    for (const r of lockedKeys) {
      const row = toKeySpendRow(r);
      keySpendsById.set(row.id, row);
      if (r.enterprise_member_id && r.currently_enabled) {
        enterpriseKeys.set(row.id, String(r.enterprise_member_id));
      }
    }
  }

  const lockedWallets = await tx`
        SELECT ${walletColumns(tx)}
        FROM public.wallets w
        WHERE EXISTS (
          SELECT 1
          FROM unnest(
            ${items.map((item) => item.billing_account_id)}::uuid[],
            ${items.map((item) => item.currency)}::text[]
          ) AS requested(account_id, currency)
          WHERE w.billing_account_id = requested.account_id AND w.currency = requested.currency
        )
        ORDER BY w.id
        FOR NO KEY UPDATE OF w
      `;
  const walletsByKey = new Map<string, WalletRow>();
  const walletsById = new Map<string, WalletRow>();
  for (const r of lockedWallets) {
    const w = toWalletRow(r);
    walletsByKey.set(walletKey(w.billing_account_id, w.currency), w);
    walletsById.set(w.id, w);
  }
  const enterpriseAccounts = new Set(
    (
      await tx<{ billing_account_id: string }[]>`
      SELECT billing_account_id FROM public.enterprise_accounts
      WHERE billing_account_id = ANY(${billingAccountIds}::uuid[])
    `
    ).map((row) => row.billing_account_id),
  );

  const walletIds = [...walletsById.keys()];
  const allLots = walletIds.length
    ? await lockLots(tx, tx`wallet_id = ANY(${walletIds}::uuid[]) AND available_atoms > 0`)
    : [];
  const lotsByWallet = new Map<string, LotRow[]>();
  for (const l of allLots) {
    const arr = lotsByWallet.get(l.wallet_id);
    if (arr) arr.push(l);
    else lotsByWallet.set(l.wallet_id, [l]);
  }
  for (const [wid, arr] of lotsByWallet) {
    const w = walletsById.get(wid)!;
    lotsByWallet.set(wid, sortLots(arr, w.policy));
  }

  const accountRows = supplierAccounts.length
    ? await tx`
            SELECT id, state FROM public.upstream_accounts
            WHERE id = ANY(${supplierAccounts}::uuid[])
            ORDER BY id
            FOR SHARE
          `
    : [];
  const activeAccounts = new Set<string>();
  for (const r of accountRows) {
    if (r.state === "ACTIVE") activeAccounts.add(String(r.id));
  }

  const cursor = batchCellCursor() % SUPPLIER_CELLS_PER_LANE;
  const neededLanes = [...new Set(items.map((item) => walletLane(item.billing_account_id)))].sort(
    (a, b) => a - b,
  );
  const laneOffsets = neededLanes.map(
    (lane) => (cellOffsets[lane]! + cursor) % SUPPLIER_CELLS_PER_LANE,
  );
  const lockLaneCells = async (skipLocked: boolean) =>
    tx`
      SELECT c.account_id, c.currency, c.cell, c.balance_atoms::text, c.reserved_atoms::text, c.spent_atoms::text, c.revision::text
      FROM (
        SELECT DISTINCT account_id, currency
        FROM public.supplier_cells
        WHERE account_id = ANY(${supplierAccounts}::uuid[])
        ORDER BY account_id, currency
      ) pairs
      CROSS JOIN unnest(${neededLanes}::smallint[], ${laneOffsets}::smallint[]) AS ln(lane, cell_offset)
      CROSS JOIN LATERAL (
        SELECT c.account_id, c.currency, c.cell, c.balance_atoms, c.reserved_atoms, c.spent_atoms, c.revision
        FROM public.supplier_cells c
        WHERE c.account_id = pairs.account_id
          AND c.currency = pairs.currency
          AND c.cell >= ln.lane * ${SUPPLIER_CELLS_PER_LANE}
          AND c.cell < (ln.lane + 1) * ${SUPPLIER_CELLS_PER_LANE}
        ORDER BY
          (c.balance_atoms - c.reserved_atoms <= 0),
          (
            SELECT count(*)
            FROM public.supplier_leases sl
            WHERE sl.account_id = c.account_id
              AND sl.currency = c.currency
              AND sl.cell = c.cell
              AND sl.state = 'ACTIVE'
              AND sl.expires_at > clock_timestamp()
          ) ASC,
          (c.reserved_atoms > 0) ASC,
          c.revision ASC,
          (((c.cell % ${SUPPLIER_CELLS_PER_LANE}) - ln.cell_offset + ${SUPPLIER_CELLS_PER_LANE}) % ${SUPPLIER_CELLS_PER_LANE}) ASC
        LIMIT 1
        FOR NO KEY UPDATE OF c ${skipLocked ? tx`SKIP LOCKED` : tx``}
      ) c
      ORDER BY c.account_id, c.currency, c.cell
    `;
  let cellRowsRaw;
  if (retryContended) {
    cellRowsRaw = await lockFundedSupplierCell(tx, parsed[0]!.item, parsed[0]!.supplierAtoms);
  } else {
    cellRowsRaw = await lockLaneCells(true);
    if (cellRowsRaw.length === 0 && supplierAccounts.length > 0) {
      cellRowsRaw = await lockLaneCells(false);
    }
  }
  const targetCells = [...new Set(cellRowsRaw.map((r: Record<string, unknown>) => Number(r.cell)))];
  const cellsByAcctCur = new Map<string, SupplierCellRow[]>();
  const allCells: SupplierCellRow[] = [];
  for (const r of cellRowsRaw) {
    const c = toCellRow(r);
    allCells.push(c);
    const k = supplierKey(c.account_id, c.currency);
    const list = cellsByAcctCur.get(k);
    if (list) list.push(c);
    else cellsByAcctCur.set(k, [c]);
  }

  const existingIdem = new Map<
    string,
    {
      request_id: string;
      wallet_id: string;
      fingerprint: string;
      held_atoms: string;
      credit_atoms: string;
      state: string;
      supplier_cell: number | null;
    }
  >();
  if (idempotencyKeys.length > 0) {
    const rows = await tx`
          SELECT request_id, billing_account_id, operation, idempotency_key, wallet_id, fingerprint,
            held_atoms::text, credit_atoms::text, state, (supplier_holds->0->'cell')::text AS supplier_cell
          FROM public.billing_holds
          WHERE billing_account_id = ANY(${billingAccountIds}::uuid[])
            AND idempotency_key = ANY(${idempotencyKeys}::text[])
        `;
    for (const r of rows) {
      existingIdem.set(`${r.billing_account_id}:${r.operation}:${r.idempotency_key}`, {
        request_id: String(r.request_id),
        wallet_id: String(r.wallet_id),
        fingerprint: String(r.fingerprint),
        held_atoms: String(r.held_atoms),
        credit_atoms: String(r.credit_atoms),
        state: String(r.state),
        supplier_cell: readStoredSupplierCell(r.supplier_cell),
      });
    }
  }

  return {
    walletsById,
    enterpriseAccounts,
    enterpriseKeys,
    lotsByWallet,
    walletsByKey,
    activeAccounts,
    keySpendsById,
    cellsByAcctCur,
    targetCells,
    allCells,
    allLots,
    existingIdem,
  };
}
