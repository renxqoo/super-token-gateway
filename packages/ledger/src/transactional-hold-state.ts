import { type KeySpendRow, keySpendColumns, toKeySpendRow } from "./key-spend.ts";
import {
  type WalletRow,
  toWalletRow,
  walletKey,
  type LotRow,
  sortLots,
  SETTLEMENT_LANES,
  supplierCellsPerLane,
  walletLane,
  type SettlementLanes,
  type SupplierCellRow,
  toCellRow,
  supplierKey,
  walletColumns,
  lockLots,
} from "./funds.ts";
import type { AcquireHoldInput } from "./types.ts";
import { readStoredSupplierCell } from "./supplier-reservations.ts";
import { lockWalletTurns } from "./wallet-batches.ts";
import { lockSupplierFunding } from "./supplier-coverage.ts";
import type { SQL } from "bun";

export type SupplierFundingLock = "lane" | "funded_cell" | "account";

export async function lockTransactionalHoldState({
  keyIds,
  tx,
  billingAccountIds,
  supplierAccounts,
  cellOffsets,
  items,
  fundingLock,
  checkExistingCharges,
  settlementLanes = SETTLEMENT_LANES,
}: {
  keyIds: string[];
  tx: SQL;
  billingAccountIds: string[];
  supplierAccounts: string[];
  cellOffsets: Buffer<ArrayBufferLike>;
  items: AcquireHoldInput[];
  fundingLock: SupplierFundingLock;
  checkExistingCharges: boolean;
  settlementLanes?: SettlementLanes;
}) {
  const intents = items.filter((item) => item.idempotency_key !== null);
  if (intents.length > 0) {
    const intentScopes = intents.map(
      ({ billing_account_id, operation, idempotency_key }) =>
        `${billing_account_id}:${operation}:${idempotency_key}`,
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
  if (intents.length > 0) {
    const rows = await tx`
          SELECT request_id, billing_account_id, operation, idempotency_key, wallet_id, fingerprint,
            held_atoms::text, credit_atoms::text, state, (supplier_holds->0->'cell')::text AS supplier_cell
          FROM unnest(${intents.map((i) => i.billing_account_id)}::uuid[],${intents.map((i) => i.operation)}::text[],${intents.map((i) => i.idempotency_key)}::text[]) AS requested(billing_account_id,operation,idempotency_key)
          JOIN public.billing_holds USING (billing_account_id,operation,idempotency_key)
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

  const requestIds = items.map((item) => item.request_id);
  if (requestIds.length > 0) {
    await tx`
      SELECT pg_advisory_xact_lock(88421210, slot)
      FROM (
        SELECT DISTINCT hashtext(lower(id)) AS slot
        FROM unnest(${requestIds}::text[]) AS requested(id)
        ORDER BY slot
      ) ordered_requests
    `;
  }
  const existingReqRows = checkExistingCharges
    ? await tx<{ request_id: string; source: "charge" | "hold" }[]>`
        SELECT request_id::text AS request_id, 'charge'::text AS source
        FROM public.billing_charges
        WHERE request_id = ANY(${requestIds}::uuid[])
        UNION ALL
        SELECT request_id::text AS request_id, 'hold'::text AS source
        FROM public.billing_holds
        WHERE request_id = ANY(${requestIds}::uuid[])
      `
    : await tx<{ request_id: string; source: "charge" | "hold" }[]>`
        SELECT request_id::text AS request_id, 'hold'::text AS source
        FROM public.billing_holds
        WHERE request_id = ANY(${requestIds}::uuid[])
      `;
  const existingChargedIds = new Set<string>();
  const existingHoldIds = new Set<string>();
  for (const row of existingReqRows) {
    const id = row.request_id.toLowerCase();
    if (row.source === "charge") existingChargedIds.add(id);
    else existingHoldIds.add(id);
  }

  await lockWalletTurns(
    tx,
    items.map((item) => walletKey(item.billing_account_id, item.currency)),
  );
  const keySpendsById = new Map<string, KeySpendRow>();
  const enabledKeys = new Set<string>();
  const enterpriseKeys = new Map<string, string>();
  let dbNowMs = Date.now();
  if (keyIds.length > 0) {
    const lockedKeys = await tx`
          SELECT ${keySpendColumns(tx)}, enterprise_member_id,
            enabled AND (expires_at IS NULL OR expires_at > clock_timestamp()) AS currently_enabled,
            floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
          FROM public.api_keys
          WHERE id = ANY(${keyIds}::uuid[])
          ORDER BY id
          FOR NO KEY UPDATE
        `;
    for (const r of lockedKeys) {
      dbNowMs = Number(r.clock_ms);
      const row = toKeySpendRow({ ...r, now_ms: dbNowMs });
      const id = row.id.toLowerCase();
      keySpendsById.set(id, row);
      if (r.currently_enabled) enabledKeys.add(id);
      if (r.enterprise_member_id && r.currently_enabled) {
        enterpriseKeys.set(id, String(r.enterprise_member_id));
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

  const cellsPerLane = supplierCellsPerLane(settlementLanes);
  const neededLanes = [
    ...new Set(items.map((item) => walletLane(item.billing_account_id, settlementLanes))),
  ].sort((a, b) => a - b);
  const laneOffsets = neededLanes.map((lane) => cellOffsets[lane]! % cellsPerLane);
  const lockLaneCells = async () =>
    tx`
      SELECT c.account_id, c.currency, c.cell, c.balance_atoms::text, c.reserved_atoms::text, c.spent_atoms::text, c.revision::text
      FROM (
        SELECT DISTINCT account_id, currency, lane
        FROM unnest(${items.map((item) => item.supplier_account_id)}::uuid[], ${items.map((item) => item.supplier_currency)}::text[], ${items.map((item) => walletLane(item.billing_account_id, settlementLanes))}::smallint[])
          AS requested(account_id, currency, lane)
        ORDER BY account_id, currency, lane
      ) pairs
      JOIN unnest(${neededLanes}::smallint[], ${laneOffsets}::smallint[]) AS ln(lane, cell_offset) USING (lane)
      CROSS JOIN LATERAL (
        SELECT c.account_id, c.currency, c.cell, c.balance_atoms, c.reserved_atoms, c.spent_atoms, c.revision
        FROM public.supplier_cells c
        WHERE c.account_id = pairs.account_id
          AND c.currency = pairs.currency
          AND c.cell >= ln.lane * ${cellsPerLane}
          AND c.cell < (ln.lane + 1) * ${cellsPerLane}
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
          ((c.cell - ln.cell_offset + ${cellsPerLane}::int) % ${cellsPerLane}::int) / 2,
          (c.reserved_atoms > 0) ASC,
          c.revision ASC, c.cell
        LIMIT 1
        FOR NO KEY UPDATE OF c SKIP LOCKED
      ) c
      ORDER BY c.account_id, c.currency, c.cell
    `;
  const { roots, cells: allCells } =
    fundingLock === "account"
      ? await lockSupplierFunding(
          tx,
          items.flatMap((item) =>
            activeAccounts.has(item.supplier_account_id)
              ? [{ account_id: item.supplier_account_id, currency: item.supplier_currency }]
              : [],
          ),
          "defer",
        )
      : {
          roots: [],
          cells:
            fundingLock === "lane"
              ? ((await lockLaneCells()).map(toCellRow) as SupplierCellRow[])
              : [],
        };
  const rootsByAcctCur = new Map(
    roots.map((root) => [supplierKey(root.account_id, root.currency), root]),
  );
  const targetCells = [...new Set(allCells.map((cell) => cell.cell))];
  const cellsByAcctCur = new Map<string, SupplierCellRow[]>();
  for (const c of allCells) {
    const k = supplierKey(c.account_id, c.currency);
    const list = cellsByAcctCur.get(k);
    if (list) list.push(c);
    else cellsByAcctCur.set(k, [c]);
  }

  return {
    walletsById,
    enterpriseAccounts,
    enterpriseKeys,
    enabledKeys,
    dbNowMs,
    lotsByWallet,
    walletsByKey,
    activeAccounts,
    keySpendsById,
    cellsByAcctCur,
    rootsByAcctCur,
    targetCells,
    allCells,
    allLots,
    existingIdem,
    existingChargedIds,
    existingHoldIds,
  };
}
