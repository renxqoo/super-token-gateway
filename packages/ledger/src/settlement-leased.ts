import {
  chargeSettlementBasis,
  insertFastChargeSettlementBases,
  recordLeasedChargeEvidence,
  type ChargeBasisRow,
} from "./charge-settlement-basis.ts";
import type { SQL } from "bun";
import { carveFromLeaseLots, earliestExpiryOf, type LeasedHoldMeta } from "./leases.ts";
import type {
  ChargeLotAllocation,
  CommitTerminalInput,
  CommitTerminalResult,
  LeaseLotAllocation,
  SupplierHoldEntry,
} from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import { tryLockAllCells } from "./supplier-cell-locks.ts";
import { inferenceAttemptInsert } from "./inference-attempt-diagnostics.ts";
import {
  cellKey,
  fastUuid,
  pgTextArray,
  usageCanonicalAndDigest,
  type JournalLine,
  journalInsert,
  lockLotsById,
  readWalletLotReservations,
  timestampMs,
} from "./funds.ts";

export type FastCommitCandidate = {
  index: number;
  item: CommitTerminalInput;
  meta: LeasedHoldMeta;
  customerAtoms: bigint;
  supplierAtoms: bigint;
};

export async function commitLeasedBatch(
  db: SQL,
  leases: LeaseManager,
  candidates: FastCommitCandidate[],
  results: CommitTerminalResult[],
): Promise<{ index: number; item: CommitTerminalInput }[]> {
  const fallback: { index: number; item: CommitTerminalInput }[] = [];
  if (candidates.length === 0) return fallback;

  const nowMs = Date.now();
  const leaseTtlMs = leases.ttlMs;
  const renewalWindowMs = Math.floor(leaseTtlMs / 2);
  const nowIso = new Date(nowMs).toISOString();
  const nextExpIso = new Date(nowMs + leaseTtlMs).toISOString();
  const renewThresholdIso = new Date(nowMs + renewalWindowMs).toISOString();

  const pChargeIds: string[] = [];
  const pChargeBases: ChargeBasisRow[] = [];
  const pEventIds: string[] = [];
  const pRequestIds: string[] = [];
  const pBillingAccountIds: string[] = [];
  const pWalletIds: string[] = [];
  const pApiKeyIds: (string | null)[] = [];
  const pPricingOverrideIds: (string | null)[] = [];
  const pDiscountNumerators: (string | null)[] = [];
  const pDiscountDenominators: (string | null)[] = [];
  const pWalletLeaseIds: string[] = [];
  const pSupplierLeaseIds: string[] = [];
  const pSelectedAttemptIds: string[] = [];
  const pChannelIds: string[] = [];
  const pModels: string[] = [];
  const pOperations: string[] = [];
  const pCurrencies: string[] = [];
  const pBillingPriceIds: (string | null)[] = [];
  const pCostVersionIds: (string | null)[] = [];
  const pUsages: string[] = [];
  const pUsageDigests: string[] = [];
  const pCustomerAtoms: string[] = [];
  const pSupplierAtoms: string[] = [];
  const pSupplierCurrencies: string[] = [];
  const pPluginAudits: string[] = [];
  const pChargePolicies: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i]!;
    const { item, meta } = cand;
    const usageInfo = usageCanonicalAndDigest(item.usage);
    const chargeId = fastUuid();
    const eventId = fastUuid();
    const customerAtomsText = cand.customerAtoms.toString();
    const supplierAtomsText = cand.supplierAtoms.toString();
    pChargeIds.push(chargeId);
    pChargeBases.push({ charge_id: chargeId, ...chargeSettlementBasis(item) });
    pEventIds.push(eventId);
    pRequestIds.push(item.request_id);
    pBillingAccountIds.push(meta.billingAccountId);
    pWalletIds.push(meta.walletId);
    pApiKeyIds.push(item.api_key_id ?? meta.apiKeyId ?? null);
    pPricingOverrideIds.push(
      item.pricing_override_id === undefined ? meta.pricingOverrideId : item.pricing_override_id,
    );
    pDiscountNumerators.push(
      item.discount_numerator === undefined ? meta.discountNumerator : item.discount_numerator,
    );
    pDiscountDenominators.push(
      item.discount_denominator === undefined
        ? meta.discountDenominator
        : item.discount_denominator,
    );
    pWalletLeaseIds.push(meta.walletLeaseId);
    pSupplierLeaseIds.push(meta.supplierLeaseId);
    pSelectedAttemptIds.push(item.selected_attempt_id);
    pChannelIds.push(item.channel_id);
    pModels.push(meta.model);
    pOperations.push(meta.operation);
    pCurrencies.push(meta.currency);
    pBillingPriceIds.push(item.billing_price_id ?? null);
    pCostVersionIds.push(item.cost_version_id ?? null);
    pUsages.push(usageInfo.json);
    pUsageDigests.push(usageInfo.digest);
    pCustomerAtoms.push(customerAtomsText);
    pSupplierAtoms.push(supplierAtomsText);
    pSupplierCurrencies.push(item.supplier_currency);
    pPluginAudits.push(JSON.stringify(item.plugin_audit ?? []));
    pChargePolicies.push(item.charge_policy ?? "CHARGE_CUSTOMER");
  }

  const diagnostics = candidates.flatMap(({ item }) =>
    item.diagnostics ? [item.diagnostics] : [],
  );
  const [fastRow] = await db<
    {
      res: {
        fast: boolean;
        wl_expiries?: Record<string, number>;
        sl_expiries?: Record<string, number>;
      };
    }[]
  >`
    WITH settlement AS MATERIALIZED (SELECT public.commit_leased_batch(
      ${pgTextArray(pChargeIds)}::uuid[],
      ${pgTextArray(pEventIds)}::uuid[],
      ${pgTextArray(pRequestIds)}::uuid[],
      ${pgTextArray(pBillingAccountIds)}::uuid[],
      ${pgTextArray(pWalletIds)}::uuid[],
      ${pgTextArray(pApiKeyIds)}::uuid[],
      ${pgTextArray(pPricingOverrideIds)}::uuid[],
      ${pgTextArray(pDiscountNumerators)}::numeric[],
      ${pgTextArray(pDiscountDenominators)}::numeric[],
      ${pgTextArray(pWalletLeaseIds)}::uuid[],
      ${pgTextArray(pSupplierLeaseIds)}::uuid[],
      ${pgTextArray(pSelectedAttemptIds)}::uuid[],
      ${pgTextArray(pChannelIds)}::uuid[],
      ${pgTextArray(pModels)}::text[],
      ${pgTextArray(pOperations)}::text[],
      ${pgTextArray(pCurrencies)}::text[],
      ${pgTextArray(pBillingPriceIds)}::uuid[],
      ${pgTextArray(pCostVersionIds)}::uuid[],
      ${pgTextArray(pUsages)}::text[],
      ${pgTextArray(pUsageDigests)}::text[],
      ${pgTextArray(pCustomerAtoms)}::numeric[],
      ${pgTextArray(pSupplierAtoms)}::numeric[],
      ${pgTextArray(pSupplierCurrencies)}::text[],
      ${pgTextArray(pPluginAudits)}::text[],
      ${pgTextArray(pChargePolicies)}::text[],
      ${nextExpIso}::timestamptz,
      ${renewThresholdIso}::timestamptz,
      ${nowIso}::timestamptz
    ) AS res), charge_basis AS (${insertFastChargeSettlementBases(db, pChargeBases)})
    ${
      diagnostics.length
        ? db`, recorded AS (${inferenceAttemptInsert(
            db,
            diagnostics,
            db`EXISTS (SELECT 1 FROM settlement WHERE res->>'fast' = 'true')`,
          )})`
        : db.unsafe("")
    }
    SELECT res FROM settlement
  `;

  if (fastRow?.res?.fast) {
    const wlExp = fastRow.res.wl_expiries ?? {};
    const slExp = fastRow.res.sl_expiries ?? {};
    const postNow = Date.now();
    for (let i = 0; i < candidates.length; i++) {
      const { index, meta, customerAtoms, supplierAtoms } = candidates[i]!;
      const customerAtomsText = pCustomerAtoms[i]!;
      results[index] = {
        ok: true,
        replayed: false,
        charge_id: pChargeIds[i]!,
        outcome: "SETTLED",
        customer_atoms: customerAtomsText,
        funded_atoms: customerAtomsText,
        debt_atoms: "0",
        supplier_cost_atoms: pSupplierAtoms[i]!,
      };
      const wlExpMs = Number(wlExp[meta.walletLeaseId] ?? 0);
      const slExpMs = Number(slExp[meta.supplierLeaseId] ?? 0);
      leases.settleHold(meta, customerAtoms, supplierAtoms, wlExpMs, slExpMs, postNow);
    }
    return fallback;
  }

  const reqIds = [...new Set(candidates.map((c) => c.item.request_id))].sort();
  const wLeaseIds = [...new Set(candidates.map((c) => c.meta.walletLeaseId))].sort();
  const sLeaseIds = [...new Set(candidates.map((c) => c.meta.supplierLeaseId))].sort();
  const walletIds = [...new Set(candidates.map((c) => c.meta.walletId))].sort();

  const slowSerialized = candidates.map((cand, i) => ({
    cand,
    chargeId: pChargeIds[i]!,
    chargeBasis: pChargeBases[i]!,
    eventId: pEventIds[i]!,
    usageJson: pUsages[i]!,
    usageDigest: pUsageDigests[i]!,
    pluginAuditJson: pPluginAudits[i]!,
    customerAtomsText: pCustomerAtoms[i]!,
    supplierAtomsText: pSupplierAtoms[i]!,
    pricingOverrideId: pPricingOverrideIds[i] ?? null,
    discountNumerator: pDiscountNumerators[i] ?? null,
    discountDenominator: pDiscountDenominators[i] ?? null,
  }));
  const committed: FastCommitCandidate[] = [];
  let slowWlExp: Record<string, number> = {};
  let slowSlExp: Record<string, number> = {};

  await db.begin(async (tx) => {
    const holdRows = await tx`
        SELECT request_id, state, wallet_lease_id, supplier_lease_id, key_reserved_atoms::text, supplier_holds
        FROM public.billing_holds
        WHERE request_id = ANY(${reqIds}::uuid[])
        ORDER BY request_id
        FOR NO KEY UPDATE
      `;
    const holdByReq = new Map<
      string,
      {
        state: string;
        wallet_lease_id: string | null;
        supplier_lease_id: string | null;
        key_reserved_atoms: bigint;
        supplier_holds: SupplierHoldEntry[];
      }
    >();
    for (const r of holdRows) {
      holdByReq.set(String(r.request_id), {
        state: String(r.state),
        wallet_lease_id: r.wallet_lease_id ? String(r.wallet_lease_id) : null,
        supplier_lease_id: r.supplier_lease_id ? String(r.supplier_lease_id) : null,
        key_reserved_atoms: BigInt(String(r.key_reserved_atoms ?? "0")),
        supplier_holds: (r.supplier_holds ?? []) as SupplierHoldEntry[],
      });
    }

    const wlRows = await tx`
        SELECT id, wallet_id, currency, lot_allocations, remaining_atoms::text, spent_lot_id, earliest_lot_expires_at, expires_at, state
        FROM public.wallet_leases
        WHERE id = ANY(${wLeaseIds}::uuid[])
        ORDER BY id
        FOR UPDATE
      `;
    const wlById = new Map<
      string,
      {
        id: string;
        wallet_id: string;
        currency: string;
        lots: LeaseLotAllocation[];
        remaining: bigint;
        spentLotId: string | null;
        earliestMs: number | null;
        expiresMs: number;
        state: string;
        dirty: boolean;
      }
    >();
    for (const r of wlRows) {
      wlById.set(String(r.id), {
        id: String(r.id),
        wallet_id: String(r.wallet_id),
        currency: String(r.currency),
        lots: (r.lot_allocations ?? []) as LeaseLotAllocation[],
        remaining: BigInt(String(r.remaining_atoms)),
        spentLotId: r.spent_lot_id ? String(r.spent_lot_id) : null,
        earliestMs: r.earliest_lot_expires_at ? timestampMs(r.earliest_lot_expires_at) : null,
        expiresMs: timestampMs(r.expires_at),
        state: String(r.state),
        dirty: false,
      });
    }

    const slRows = await tx`
        SELECT id, account_id, currency, cell, remaining_atoms::text, expires_at, state
        FROM public.supplier_leases
        WHERE id = ANY(${sLeaseIds}::uuid[])
        ORDER BY id
        FOR UPDATE
      `;
    const slById = new Map<
      string,
      {
        id: string;
        account_id: string;
        currency: string;
        cell: number;
        remaining: bigint;
        expiresMs: number;
        state: string;
        dirty: boolean;
      }
    >();
    for (const r of slRows) {
      slById.set(String(r.id), {
        id: String(r.id),
        account_id: String(r.account_id),
        currency: String(r.currency),
        cell: Number(r.cell),
        remaining: BigInt(String(r.remaining_atoms)),
        expiresMs: timestampMs(r.expires_at),
        state: String(r.state),
        dirty: false,
      });
    }

    const wRows = await tx`
        SELECT id, currency, available_atoms::text, reserved_atoms::text, spent_atoms::text
        FROM public.wallets
        WHERE id = ANY(${walletIds}::uuid[])
        ORDER BY id
        FOR NO KEY UPDATE
      `;
    const wAvailAfter = new Map<string, bigint>();
    for (const r of wRows) {
      wAvailAfter.set(String(r.id), BigInt(String(r.available_atoms)));
    }

    const allLotIds = new Set<string>();
    for (const wl of wlById.values()) {
      const reservations = readWalletLotReservations(wl.lots, wl.remaining);
      if (reservations) for (const lotId of reservations.keys()) allLotIds.add(lotId);
      if (wl.spentLotId) allLotIds.add(wl.spentLotId);
    }
    const lockedLots = await lockLotsById(tx, [...allLotIds]);
    if (!(await tryLockAllCells(tx, [...slById.values()]))) {
      fallback.push(...candidates);
      return;
    }
    const fundedRows = await tx<{ request_id: string }[]>`
      SELECT * FROM public.funded_leased_settlements(
        ${pRequestIds}::uuid[], ${pWalletIds}::uuid[], ${pWalletLeaseIds}::uuid[], ${pSupplierLeaseIds}::uuid[],
        ${pSelectedAttemptIds}::uuid[], ${pCustomerAtoms}::numeric[], ${pSupplierAtoms}::numeric[], clock_timestamp()
      )
    `;
    const fundedRequests = new Set(fundedRows.map(({ request_id }) => request_id));

    const walletSpentDelta = new Map<string, bigint>();
    const lotSpentDelta = new Map<string, bigint>();
    const cellSpentDelta = new Map<
      string,
      { account_id: string; currency: string; cell: number; spent: bigint }
    >();

    type PreparedFastCharge = (typeof slowSerialized)[number] & {
      chargeAllocations: ChargeLotAllocation[];
      customerJournalId: string | null;
      supplierJournalId: string | null;
    };
    const prepared: PreparedFastCharge[] = [];
    const custGroups = new Map<
      string,
      {
        walletId: string;
        currency: string;
        lotDebits: Map<string, bigint>;
        total: bigint;
        items: PreparedFastCharge[];
      }
    >();
    const supGroups = new Map<
      string,
      {
        accountId: string;
        currency: string;
        total: bigint;
        items: PreparedFastCharge[];
      }
    >();

    const [clock] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const databaseNow = clock!.now.getTime();

    for (const data of slowSerialized) {
      const { cand } = data;
      const h = holdByReq.get(cand.item.request_id);
      const wl = wlById.get(cand.meta.walletLeaseId);
      const sl = slById.get(cand.meta.supplierLeaseId);
      if (
        !fundedRequests.has(cand.item.request_id) ||
        !h ||
        h.state !== "HELD" ||
        !h.supplier_holds.some(
          (attempt) =>
            attempt?.attempt_id === cand.item.selected_attempt_id &&
            attempt.channel_id === cand.item.channel_id &&
            attempt.currency === cand.item.supplier_currency &&
            attempt.state === "HELD",
        ) ||
        h.key_reserved_atoms !== 0n ||
        h.wallet_lease_id !== cand.meta.walletLeaseId ||
        h.supplier_lease_id !== cand.meta.supplierLeaseId ||
        !wl ||
        wl.state !== "ACTIVE" ||
        wl.expiresMs <= databaseNow ||
        wl.remaining < cand.customerAtoms ||
        (wl.earliestMs !== null && wl.earliestMs <= databaseNow) ||
        !sl ||
        sl.state !== "ACTIVE" ||
        sl.expiresMs <= databaseNow ||
        sl.remaining < cand.supplierAtoms
      ) {
        fallback.push({ index: cand.index, item: cand.item });
        continue;
      }

      const normalized = wl.lots.map((lot) => ({
        ...lot,
        expires_at_ms: lockedLots.get(lot.lot_id)!.expires_at_ms,
      }));
      const carved = carveFromLeaseLots(normalized, cand.customerAtoms);
      if (carved.taken !== cand.customerAtoms) {
        fallback.push({ index: cand.index, item: cand.item });
        continue;
      }
      wl.lots = carved.remaining;
      wl.remaining -= cand.customerAtoms;
      wl.earliestMs = earliestExpiryOf(wl.lots);
      wl.dirty = true;

      sl.remaining -= cand.supplierAtoms;
      sl.dirty = true;

      if (cand.customerAtoms > 0n) {
        walletSpentDelta.set(
          wl.wallet_id,
          (walletSpentDelta.get(wl.wallet_id) ?? 0n) + cand.customerAtoms,
        );
        for (const alloc of carved.carved) {
          const a = BigInt(alloc.amount_atoms);
          lotSpentDelta.set(alloc.lot_id, (lotSpentDelta.get(alloc.lot_id) ?? 0n) + a);
        }
      }
      if (cand.supplierAtoms > 0n) {
        const ck = cellKey(sl.account_id, sl.currency, sl.cell);
        const prev = cellSpentDelta.get(ck);
        if (prev) prev.spent += cand.supplierAtoms;
        else {
          cellSpentDelta.set(ck, {
            account_id: sl.account_id,
            currency: sl.currency,
            cell: sl.cell,
            spent: cand.supplierAtoms,
          });
        }
      }

      const chargeAllocations: ChargeLotAllocation[] = carved.carved.map((a) => ({
        lot_id: a.lot_id,
        amount_atoms: a.amount_atoms,
        refunded_atoms: "0",
      }));
      const entry: PreparedFastCharge = {
        ...data,
        chargeAllocations,
        customerJournalId: null,
        supplierJournalId: null,
      };
      prepared.push(entry);
      committed.push(cand);

      if (cand.customerAtoms > 0n) {
        const gk = `${wl.wallet_id}:${wl.currency}`;
        let g = custGroups.get(gk);
        if (!g) {
          g = {
            walletId: wl.wallet_id,
            currency: wl.currency,
            lotDebits: new Map(),
            total: 0n,
            items: [],
          };
          custGroups.set(gk, g);
        }
        g.total += cand.customerAtoms;
        g.items.push(entry);
        for (const alloc of carved.carved) {
          const a = BigInt(alloc.amount_atoms);
          g.lotDebits.set(alloc.lot_id, (g.lotDebits.get(alloc.lot_id) ?? 0n) + a);
        }
      }
      if (cand.supplierAtoms > 0n) {
        const sk = `${sl.account_id}:${sl.currency}`;
        let sg = supGroups.get(sk);
        if (!sg) {
          sg = { accountId: sl.account_id, currency: sl.currency, total: 0n, items: [] };
          supGroups.set(sk, sg);
        }
        sg.total += cand.supplierAtoms;
        sg.items.push(entry);
      }
    }

    if (prepared.length === 0) return;

    const journals: JournalLine[] = [];
    for (const g of custGroups.values()) {
      const jid = crypto.randomUUID();
      const singleReqId = g.items.length === 1 ? g.items[0]!.cand.item.request_id : null;
      const ref = singleReqId ? `settle:${singleReqId}` : `settle_batch:${jid}`;
      for (const it of g.items) it.customerJournalId = jid;
      let ord = 0;
      for (const [lotId, amt] of g.lotDebits) {
        journals.push({
          journal_id: jid,
          ordinal: ord++,
          side: "CUSTOMER",
          entity_id: g.walletId,
          request_id: singleReqId,
          reference: ref,
          kind: "SETTLE",
          currency: g.currency,
          account: `lot:${lotId}:available`,
          atoms: -amt,
        });
      }
      journals.push({
        journal_id: jid,
        ordinal: ord,
        side: "CUSTOMER",
        entity_id: g.walletId,
        request_id: singleReqId,
        reference: ref,
        kind: "SETTLE",
        currency: g.currency,
        account: "system:revenue",
        atoms: g.total,
      });
    }

    for (const sg of supGroups.values()) {
      const sj = crypto.randomUUID();
      const singleReqId = sg.items.length === 1 ? sg.items[0]!.cand.item.request_id : null;
      const ref = singleReqId
        ? `supplier_cost:${sg.items[0]!.cand.item.selected_attempt_id}`
        : `supplier_cost_batch:${sj}`;
      for (const it of sg.items) it.supplierJournalId = sj;
      journals.push(
        {
          journal_id: sj,
          ordinal: 0,
          side: "SUPPLIER",
          entity_id: sg.accountId,
          request_id: singleReqId,
          reference: ref,
          kind: "SUPPLIER_COST",
          currency: sg.currency,
          account: "upstream:available",
          atoms: -sg.total,
        },
        {
          journal_id: sj,
          ordinal: 1,
          side: "SUPPLIER",
          entity_id: sg.accountId,
          request_id: singleReqId,
          reference: ref,
          kind: "SUPPLIER_COST",
          currency: sg.currency,
          account: "upstream:expense",
          atoms: sg.total,
        },
      );
    }

    const dirtyWl = [...wlById.values()].filter((w) => w.dirty);
    const dirtySl = [...slById.values()].filter((s) => s.dirty);
    const wEntries = [...walletSpentDelta.entries()];
    const lEntries = [...lotSpentDelta.entries()];
    const cEntries = [...cellSpentDelta.values()];

    const [slowExpRow] = await tx<
      {
        wl_expiries: Record<string, number>;
        sl_expiries: Record<string, number>;
      }[]
    >`
        WITH
          upd_wl AS (
            UPDATE public.wallet_leases AS l SET
              lot_allocations = u.lot_allocations::jsonb,
              remaining_atoms = u.remaining_atoms,
              earliest_lot_expires_at = u.earliest_lot_expires_at,
              expires_at = CASE
                WHEN l.expires_at > clock_timestamp()
                  AND l.expires_at < clock_timestamp() + ${renewalWindowMs} * interval '1 millisecond'
                THEN GREATEST(l.expires_at, clock_timestamp() + ${leaseTtlMs} * interval '1 millisecond')
                ELSE l.expires_at
              END,
              updated_at = now()
            FROM unnest(
              ${dirtyWl.map((w) => w.id)}::uuid[],
              ${dirtyWl.map((w) => JSON.stringify(w.lots))}::text[],
              ${dirtyWl.map((w) => w.remaining.toString())}::numeric[],
              ${dirtyWl.map((w) =>
                w.earliestMs === null ? null : new Date(w.earliestMs).toISOString(),
              )}::timestamptz[]
            ) AS u(id, lot_allocations, remaining_atoms, earliest_lot_expires_at)
            WHERE l.id = u.id
            RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
          ),
          upd_sl AS (
            UPDATE public.supplier_leases AS l SET
              remaining_atoms = u.remaining_atoms,
              expires_at = CASE
                WHEN l.expires_at > clock_timestamp()
                  AND l.expires_at < clock_timestamp() + ${renewalWindowMs} * interval '1 millisecond'
                THEN GREATEST(l.expires_at, clock_timestamp() + ${leaseTtlMs} * interval '1 millisecond')
                ELSE l.expires_at
              END,
              updated_at = now()
            FROM unnest(
              ${dirtySl.map((s) => s.id)}::uuid[],
              ${dirtySl.map((s) => s.remaining.toString())}::numeric[]
            ) AS u(id, remaining_atoms)
            WHERE l.id = u.id
            RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
          ),
          upd_w AS (
            UPDATE public.wallets AS w SET
              reserved_atoms = w.reserved_atoms - u.spent,
              spent_atoms = w.spent_atoms + u.spent
            FROM unnest(
              ${wEntries.map(([id]) => id)}::uuid[],
              ${wEntries.map(([, s]) => s.toString())}::numeric[]
            ) AS u(id, spent)
            WHERE w.id = u.id
          ),
          upd_l AS (
            UPDATE public.wallet_lots AS l SET
              reserved_atoms = l.reserved_atoms - u.spent,
              spent_atoms = l.spent_atoms + u.spent
            FROM unnest(
              ${lEntries.map(([id]) => id)}::uuid[],
              ${lEntries.map(([, s]) => s.toString())}::numeric[]
            ) AS u(id, spent)
            WHERE l.id = u.id
          ),
          upd_c AS (
            UPDATE public.supplier_cells AS c SET
              reserved_atoms = c.reserved_atoms - u.spent,
              balance_atoms = c.balance_atoms - u.spent,
              spent_atoms = c.spent_atoms + u.spent,
              revision = c.revision + 1
            FROM unnest(
              ${cEntries.map((c) => c.account_id)}::uuid[],
              ${cEntries.map((c) => c.currency)}::text[],
              ${cEntries.map((c) => c.cell)}::smallint[],
              ${cEntries.map((c) => c.spent.toString())}::numeric[]
            ) AS u(account_id, currency, cell, spent)
            WHERE c.account_id = u.account_id AND c.currency = u.currency AND c.cell = u.cell
          ),
          upd_h AS (
            UPDATE public.billing_holds
            SET state = 'SETTLED', closed_at = now()
            WHERE request_id = ANY(${prepared.map((p) => p.cand.item.request_id)}::uuid[])
          ),
          ins_ch AS (
            INSERT INTO public.billing_charges (
              id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
              model, operation, currency, billing_price_id, cost_version_id,
              pricing_override_id, discount_numerator, discount_denominator,
              usage, usage_digest,
              customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
              lot_allocations, plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id
            )
            SELECT
              u.id, u.request_id, u.billing_account_id, u.wallet_id, u.api_key_id, u.selected_attempt_id, u.channel_id,
              u.model, u.operation, u.currency, u.billing_price_id, u.cost_version_id,
              u.pricing_override_id, u.discount_numerator, u.discount_denominator,
              u.usage::jsonb, u.usage_digest,
              u.customer_atoms, u.customer_atoms, 0, u.supplier_cost_atoms, u.supplier_currency,
              u.lot_allocations::jsonb, u.plugin_audit::jsonb, u.charge_policy, 'SETTLED',
              u.customer_journal_id, u.supplier_journal_id
            FROM unnest(
              ${prepared.map((p) => p.chargeId)}::uuid[],
              ${prepared.map((p) => p.cand.item.request_id)}::uuid[],
              ${prepared.map((p) => p.cand.meta.billingAccountId)}::uuid[],
              ${prepared.map((p) => p.cand.meta.walletId)}::uuid[],
              ${prepared.map((p) => p.cand.item.api_key_id ?? p.cand.meta.apiKeyId)}::uuid[],
              ${prepared.map((p) => p.cand.item.selected_attempt_id)}::uuid[],
              ${prepared.map((p) => p.cand.item.channel_id)}::uuid[],
              ${prepared.map((p) => p.cand.meta.model)}::text[],
              ${prepared.map((p) => p.cand.meta.operation)}::text[],
              ${prepared.map((p) => p.cand.meta.currency)}::text[],
              ${prepared.map((p) => p.cand.item.billing_price_id)}::uuid[],
              ${prepared.map((p) => p.cand.item.cost_version_id)}::uuid[],
              ${prepared.map((p) => p.pricingOverrideId)}::uuid[],
              ${prepared.map((p) => p.discountNumerator)}::numeric[],
              ${prepared.map((p) => p.discountDenominator)}::numeric[],
              ${prepared.map((p) => p.usageJson)}::text[],
              ${prepared.map((p) => p.usageDigest)}::text[],
              ${prepared.map((p) => p.customerAtomsText)}::numeric[],
              ${prepared.map((p) => p.supplierAtomsText)}::numeric[],
              ${prepared.map((p) => p.cand.item.supplier_currency)}::text[],
              ${prepared.map((p) => JSON.stringify(p.chargeAllocations))}::text[],
              ${prepared.map((p) => p.pluginAuditJson)}::text[],
              ${prepared.map((p) => p.cand.item.charge_policy ?? "CHARGE_CUSTOMER")}::text[],
              ${prepared.map((p) => p.customerJournalId)}::uuid[],
              ${prepared.map((p) => p.supplierJournalId)}::uuid[]
            ) AS u(
              id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
              model, operation, currency, billing_price_id, cost_version_id,
              pricing_override_id, discount_numerator, discount_denominator,
              usage, usage_digest,
              customer_atoms, supplier_cost_atoms, supplier_currency,
              lot_allocations, plugin_audit, charge_policy, customer_journal_id, supplier_journal_id
            )
          ),
          ins_le AS (${journalInsert(tx, journals)})
        SELECT
          COALESCE((SELECT jsonb_object_agg(id::text, expires_ms) FROM upd_wl), '{}'::jsonb) AS wl_expiries,
          COALESCE((SELECT jsonb_object_agg(id::text, expires_ms) FROM upd_sl), '{}'::jsonb) AS sl_expiries
      `;
    if (slowExpRow) {
      slowWlExp = slowExpRow.wl_expiries ?? {};
      slowSlExp = slowExpRow.sl_expiries ?? {};
    }

    await tx`
      SELECT public.publish_outbox_batch(
        ${prepared.map((p) => p.eventId)}::uuid[],
        ${prepared.map(() => "billing.settled")}::text[],
        ${prepared.map((p) => p.cand.item.request_id)}::uuid[],
        ${prepared.map((p) => p.cand.meta.billingAccountId)}::uuid[],
        ARRAY(
          SELECT x::jsonb
          FROM unnest(${prepared.map((p) =>
            JSON.stringify({
              charge_id: p.chargeId,
              request_id: p.cand.item.request_id,
              api_key_id: p.cand.item.api_key_id ?? p.cand.meta.apiKeyId,
              attempt_id: p.cand.item.selected_attempt_id,
              channel_id: p.cand.item.channel_id,
              model: p.cand.meta.model,
              operation: p.cand.meta.operation,
              currency: p.cand.meta.currency,
              pricing_override_id: p.pricingOverrideId,
              usage: p.cand.item.usage,
              customer_atoms: p.customerAtomsText,
              funded_atoms: p.customerAtomsText,
              debt_atoms: "0",
              supplier_cost_atoms: p.supplierAtomsText,
              outcome: "SETTLED",
              wallet_available_atoms: (wAvailAfter.get(p.cand.meta.walletId) ?? 0n).toString(),
            }),
          )}::text[]) WITH ORDINALITY AS t(x, o)
          ORDER BY o
        )
      )
    `;

    await recordLeasedChargeEvidence(tx, prepared);
    for (const p of prepared) {
      results[p.cand.index] = {
        ok: true,
        replayed: false,
        charge_id: p.chargeId,
        outcome: "SETTLED",
        customer_atoms: p.customerAtomsText,
        funded_atoms: p.customerAtomsText,
        debt_atoms: "0",
        supplier_cost_atoms: p.supplierAtomsText,
      };
    }
  });

  const postNow = Date.now();
  for (const candidate of committed) {
    leases.settleHold(
      candidate.meta,
      candidate.customerAtoms,
      candidate.supplierAtoms,
      Number(slowWlExp[candidate.meta.walletLeaseId] ?? 0),
      Number(slowSlExp[candidate.meta.supplierLeaseId] ?? 0),
      postNow,
    );
  }
  return fallback;
}
