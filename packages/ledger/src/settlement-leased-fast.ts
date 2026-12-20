import type { SQL } from "bun";
import {
  chargeSettlementBasis,
  insertFastChargeSettlementBases,
  isDefaultObservedBasis,
  shouldPersistCompactDiagnostic,
  type ChargeBasisRow,
} from "./charge-settlement-basis.ts";
import {
  inferenceAttemptInsert,
  type InferenceAttemptWrite,
} from "./inference-attempt-diagnostics.ts";
import type { LeasedHoldMeta } from "./leases.ts";
import type { LeaseManager } from "./lease-manager.ts";
import type { LeasedFastController } from "./leased-fast.ts";
import type { CommitTerminalInput, CommitTerminalResult } from "./types.ts";
import { fastUuid, pgTextArray, usageCanonicalAndDigest } from "./funds.ts";

export type FastCommitCandidate = {
  index: number;
  item: CommitTerminalInput;
  meta: LeasedHoldMeta;
  customerAtoms: bigint;
  supplierAtoms: bigint;
};

export type LeasedSettlementOptions = {
  coalesceOutbox: boolean;
  compactSettlementEvidence: boolean;
};

export type LeasedBatchPayload = {
  pChargeIds: string[];
  pChargeBases: ChargeBasisRow[];
  filteredChargeBases: ChargeBasisRow[];
  filteredDiagnostics: InferenceAttemptWrite[];
  pEventIds: string[];
  pRequestIds: string[];
  pBillingAccountIds: string[];
  pWalletIds: string[];
  pApiKeyIds: (string | null)[];
  pPricingOverrideIds: (string | null)[];
  pDiscountNumerators: (string | null)[];
  pDiscountDenominators: (string | null)[];
  pWalletLeaseIds: string[];
  pSupplierLeaseIds: string[];
  pSelectedAttemptIds: string[];
  pChannelIds: string[];
  pModels: string[];
  pOperations: string[];
  pCurrencies: string[];
  pBillingPriceIds: (string | null)[];
  pCostVersionIds: (string | null)[];
  pUsages: string[];
  pUsageDigests: string[];
  pCustomerAtoms: string[];
  pSupplierAtoms: string[];
  pSupplierCurrencies: string[];
  pPluginAudits: string[];
  pChargePolicies: string[];
  pObservedBases: boolean[];
};

export type FastRpcResponse = {
  fast: boolean;
  wl_expiries?: Record<string, number>;
  sl_expiries?: Record<string, number>;
};

export function prepareLeasedBatchPayload(
  candidates: FastCommitCandidate[],
  compactSettlementEvidence: boolean,
): LeasedBatchPayload {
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

  const pObservedBases = compactSettlementEvidence
    ? pChargeBases.map(isDefaultObservedBasis)
    : pChargeBases.map(() => false);
  const filteredChargeBases = compactSettlementEvidence
    ? pChargeBases.filter((_, idx) => !pObservedBases[idx])
    : pChargeBases;
  const filteredDiagnostics = candidates.flatMap(({ item }) =>
    item.diagnostics &&
    (!compactSettlementEvidence || shouldPersistCompactDiagnostic(item.diagnostics))
      ? [item.diagnostics]
      : [],
  );

  return {
    pChargeIds,
    pChargeBases,
    filteredChargeBases,
    filteredDiagnostics,
    pEventIds,
    pRequestIds,
    pBillingAccountIds,
    pWalletIds,
    pApiKeyIds,
    pPricingOverrideIds,
    pDiscountNumerators,
    pDiscountDenominators,
    pWalletLeaseIds,
    pSupplierLeaseIds,
    pSelectedAttemptIds,
    pChannelIds,
    pModels,
    pOperations,
    pCurrencies,
    pBillingPriceIds,
    pCostVersionIds,
    pUsages,
    pUsageDigests,
    pCustomerAtoms,
    pSupplierAtoms,
    pSupplierCurrencies,
    pPluginAudits,
    pChargePolicies,
    pObservedBases,
  };
}

export async function executeLeasedBatchRpc(
  db: SQL,
  fnName: "commit_leased_batch" | "commit_leased_fast_batch",
  payload: LeasedBatchPayload,
  timing: { nextExpIso: string; renewThresholdIso: string; nowIso: string },
  coalesceOutbox: boolean,
): Promise<FastRpcResponse | undefined> {
  const chargeIds = pgTextArray(payload.pChargeIds);
  const eventIds = pgTextArray(payload.pEventIds);
  const requestIds = pgTextArray(payload.pRequestIds);
  const billingAccountIds = pgTextArray(payload.pBillingAccountIds);
  const walletIds = pgTextArray(payload.pWalletIds);
  const apiKeyIds = pgTextArray(payload.pApiKeyIds);
  const pricingOverrideIds = pgTextArray(payload.pPricingOverrideIds);
  const discountNumerators = pgTextArray(payload.pDiscountNumerators);
  const discountDenominators = pgTextArray(payload.pDiscountDenominators);
  const walletLeaseIds = pgTextArray(payload.pWalletLeaseIds);
  const supplierLeaseIds = pgTextArray(payload.pSupplierLeaseIds);
  const selectedAttemptIds = pgTextArray(payload.pSelectedAttemptIds);
  const channelIds = pgTextArray(payload.pChannelIds);
  const models = pgTextArray(payload.pModels);
  const operations = pgTextArray(payload.pOperations);
  const currencies = pgTextArray(payload.pCurrencies);
  const billingPriceIds = pgTextArray(payload.pBillingPriceIds);
  const costVersionIds = pgTextArray(payload.pCostVersionIds);
  const usages = pgTextArray(payload.pUsages);
  const usageDigests = pgTextArray(payload.pUsageDigests);
  const customerAtoms = pgTextArray(payload.pCustomerAtoms);
  const supplierAtoms = pgTextArray(payload.pSupplierAtoms);
  const supplierCurrencies = pgTextArray(payload.pSupplierCurrencies);
  const pluginAudits = pgTextArray(payload.pPluginAudits);
  const chargePolicies = pgTextArray(payload.pChargePolicies);
  const observedBases = pgTextArray(
    payload.pObservedBases.map((flag) => (flag ? "true" : "false")),
  );
  const hasBases = payload.filteredChargeBases.length > 0;
  const hasDiagnostics = payload.filteredDiagnostics.length > 0;
  if (!hasBases && !hasDiagnostics) {
    if (fnName === "commit_leased_batch") {
      const [row] = await db<{ res: FastRpcResponse }[]>`
        SELECT public.commit_leased_batch(
          ${chargeIds}::uuid[],
          ${eventIds}::uuid[],
          ${requestIds}::uuid[],
          ${billingAccountIds}::uuid[],
          ${walletIds}::uuid[],
          ${apiKeyIds}::uuid[],
          ${pricingOverrideIds}::uuid[],
          ${discountNumerators}::numeric[],
          ${discountDenominators}::numeric[],
          ${walletLeaseIds}::uuid[],
          ${supplierLeaseIds}::uuid[],
          ${selectedAttemptIds}::uuid[],
          ${channelIds}::uuid[],
          ${models}::text[],
          ${operations}::text[],
          ${currencies}::text[],
          ${billingPriceIds}::uuid[],
          ${costVersionIds}::uuid[],
          ${usages}::text[],
          ${usageDigests}::text[],
          ${customerAtoms}::numeric[],
          ${supplierAtoms}::numeric[],
          ${supplierCurrencies}::text[],
          ${pluginAudits}::text[],
          ${chargePolicies}::text[],
          ${timing.nextExpIso}::timestamptz,
          ${timing.renewThresholdIso}::timestamptz,
          ${timing.nowIso}::timestamptz,
          ${coalesceOutbox}::boolean,
          ${observedBases}::boolean[]
        ) AS res
      `;
      return row?.res;
    }
    const [row] = await db<{ res: FastRpcResponse }[]>`
      SELECT public.commit_leased_fast_batch(
        ${chargeIds}::uuid[],
        ${eventIds}::uuid[],
        ${requestIds}::uuid[],
        ${billingAccountIds}::uuid[],
        ${walletIds}::uuid[],
        ${apiKeyIds}::uuid[],
        ${pricingOverrideIds}::uuid[],
        ${discountNumerators}::numeric[],
        ${discountDenominators}::numeric[],
        ${walletLeaseIds}::uuid[],
        ${supplierLeaseIds}::uuid[],
        ${selectedAttemptIds}::uuid[],
        ${channelIds}::uuid[],
        ${models}::text[],
        ${operations}::text[],
        ${currencies}::text[],
        ${billingPriceIds}::uuid[],
        ${costVersionIds}::uuid[],
        ${usages}::text[],
        ${usageDigests}::text[],
        ${customerAtoms}::numeric[],
        ${supplierAtoms}::numeric[],
        ${supplierCurrencies}::text[],
        ${pluginAudits}::text[],
        ${chargePolicies}::text[],
        ${timing.nextExpIso}::timestamptz,
        ${timing.renewThresholdIso}::timestamptz,
        ${timing.nowIso}::timestamptz,
        ${coalesceOutbox}::boolean,
        ${observedBases}::boolean[]
      ) AS res
    `;
    return row?.res;
  }
  const basesSql = hasBases
    ? db`, charge_basis AS (${insertFastChargeSettlementBases(db, payload.filteredChargeBases)})`
    : db.unsafe("");
  const diagnosticsSql = hasDiagnostics
    ? db`, recorded AS (${inferenceAttemptInsert(
        db,
        payload.filteredDiagnostics,
        db`EXISTS (SELECT 1 FROM settlement WHERE res->>'fast' = 'true')`,
      )})`
    : db.unsafe("");
  if (fnName === "commit_leased_batch") {
    const [row] = await db<{ res: FastRpcResponse }[]>`
      WITH settlement AS MATERIALIZED (
        SELECT public.commit_leased_batch(
          ${chargeIds}::uuid[],
          ${eventIds}::uuid[],
          ${requestIds}::uuid[],
          ${billingAccountIds}::uuid[],
          ${walletIds}::uuid[],
          ${apiKeyIds}::uuid[],
          ${pricingOverrideIds}::uuid[],
          ${discountNumerators}::numeric[],
          ${discountDenominators}::numeric[],
          ${walletLeaseIds}::uuid[],
          ${supplierLeaseIds}::uuid[],
          ${selectedAttemptIds}::uuid[],
          ${channelIds}::uuid[],
          ${models}::text[],
          ${operations}::text[],
          ${currencies}::text[],
          ${billingPriceIds}::uuid[],
          ${costVersionIds}::uuid[],
          ${usages}::text[],
          ${usageDigests}::text[],
          ${customerAtoms}::numeric[],
          ${supplierAtoms}::numeric[],
          ${supplierCurrencies}::text[],
          ${pluginAudits}::text[],
          ${chargePolicies}::text[],
          ${timing.nextExpIso}::timestamptz,
          ${timing.renewThresholdIso}::timestamptz,
          ${timing.nowIso}::timestamptz,
          ${coalesceOutbox}::boolean,
          ${observedBases}::boolean[]
        ) AS res
      )
      ${basesSql}
      ${diagnosticsSql}
      SELECT res FROM settlement
    `;
    return row?.res;
  }
  const [row] = await db<{ res: FastRpcResponse }[]>`
    WITH settlement AS MATERIALIZED (
      SELECT public.commit_leased_fast_batch(
        ${chargeIds}::uuid[],
        ${eventIds}::uuid[],
        ${requestIds}::uuid[],
        ${billingAccountIds}::uuid[],
        ${walletIds}::uuid[],
        ${apiKeyIds}::uuid[],
        ${pricingOverrideIds}::uuid[],
        ${discountNumerators}::numeric[],
        ${discountDenominators}::numeric[],
        ${walletLeaseIds}::uuid[],
        ${supplierLeaseIds}::uuid[],
        ${selectedAttemptIds}::uuid[],
        ${channelIds}::uuid[],
        ${models}::text[],
        ${operations}::text[],
        ${currencies}::text[],
        ${billingPriceIds}::uuid[],
        ${costVersionIds}::uuid[],
        ${usages}::text[],
        ${usageDigests}::text[],
        ${customerAtoms}::numeric[],
        ${supplierAtoms}::numeric[],
        ${supplierCurrencies}::text[],
        ${pluginAudits}::text[],
        ${chargePolicies}::text[],
        ${timing.nextExpIso}::timestamptz,
        ${timing.renewThresholdIso}::timestamptz,
        ${timing.nowIso}::timestamptz,
        ${coalesceOutbox}::boolean,
        ${observedBases}::boolean[]
      ) AS res
    )
    ${basesSql}
    ${diagnosticsSql}
    SELECT res FROM settlement
  `;
  return row?.res;
}

export function applyLeasedFastSuccess(
  leases: LeaseManager,
  candidates: FastCommitCandidate[],
  payload: LeasedBatchPayload,
  results: CommitTerminalResult[],
  res: FastRpcResponse,
): void {
  const wlExp = res.wl_expiries ?? {};
  const slExp = res.sl_expiries ?? {};
  const postNow = Date.now();
  for (let i = 0; i < candidates.length; i++) {
    const { index, meta, customerAtoms, supplierAtoms } = candidates[i]!;
    const customerAtomsText = payload.pCustomerAtoms[i]!;
    results[index] = {
      ok: true,
      replayed: false,
      charge_id: payload.pChargeIds[i]!,
      outcome: "SETTLED",
      customer_atoms: customerAtomsText,
      funded_atoms: customerAtomsText,
      debt_atoms: "0",
      supplier_cost_atoms: payload.pSupplierAtoms[i]!,
    };
    const wlExpMs = Number(wlExp[meta.walletLeaseId] ?? 0);
    const slExpMs = Number(slExp[meta.supplierLeaseId] ?? 0);
    leases.settleHold(meta, customerAtoms, supplierAtoms, wlExpMs, slExpMs, postNow);
  }
}

export async function publishLeasedOutbox(
  tx: SQL,
  entries: {
    eventId: string;
    requestId: string;
    billingAccountId: string;
    payloadJson: string;
  }[],
  coalesceOutbox: boolean,
): Promise<void> {
  if (entries.length === 0) return;
  if (!coalesceOutbox) {
    await tx`
      SELECT public.publish_outbox_batch(
        ${entries.map((p) => p.eventId)}::uuid[],
        ${entries.map(() => "billing.settled")}::text[],
        ${entries.map((p) => p.requestId)}::uuid[],
        ${entries.map((p) => p.billingAccountId)}::uuid[],
        ARRAY(
          SELECT x::jsonb
          FROM unnest(${entries.map((p) => p.payloadJson)}::text[]) WITH ORDINALITY AS t(x, o)
          ORDER BY o
        )
      )
    `;
    return;
  }
  await tx`
    WITH items AS MATERIALIZED (
      SELECT
        u.ord,
        u.event_id,
        u.request_id,
        u.billing_account_id,
        u.payload::jsonb AS payload
      FROM unnest(
        ${entries.map((p) => p.eventId)}::uuid[],
        ${entries.map((p) => p.requestId)}::uuid[],
        ${entries.map((p) => p.billingAccountId)}::uuid[],
        ${entries.map((p) => p.payloadJson)}::text[]
      ) WITH ORDINALITY AS u(event_id, request_id, billing_account_id, payload, ord)
    ), grouped AS (
      SELECT
        public.outbox_shard(o.billing_account_id)::bigint AS ord_key,
        (array_agg(o.event_id ORDER BY o.ord))[1] AS event_id,
        'billing.settled_batch'::text AS kind,
        NULL::uuid AS request_id,
        (array_agg(o.billing_account_id ORDER BY o.ord))[1] AS billing_account_id,
        jsonb_build_object(
          'version', 1,
          'count', count(*),
          'items', jsonb_agg(
            jsonb_build_object('event_id', o.event_id, 'billing_account_id', o.billing_account_id) || o.payload
            ORDER BY o.ord
          )
        ) AS payload
      FROM items o
      GROUP BY public.outbox_shard(o.billing_account_id)
    ), ob AS (
      SELECT
        array_agg(event_id ORDER BY ord_key) AS event_ids,
        array_agg(kind ORDER BY ord_key) AS kinds,
        array_agg(request_id ORDER BY ord_key) AS request_ids,
        array_agg(billing_account_id ORDER BY ord_key) AS account_ids,
        array_agg(payload ORDER BY ord_key) AS payloads
      FROM grouped
    )
    SELECT public.publish_outbox_batch(event_ids, kinds, request_ids, account_ids, payloads)
    FROM ob
  `;
}

export async function commitLeasedFastBatch(
  db: SQL,
  leases: LeaseManager,
  fast: LeasedFastController,
  candidates: FastCommitCandidate[],
  results: CommitTerminalResult[],
  options: LeasedSettlementOptions,
): Promise<boolean> {
  if (candidates.length === 0) return true;

  const nowMs = Date.now();
  const leaseTtlMs = leases.ttlMs;
  const renewalWindowMs = Math.floor(leaseTtlMs / 2);
  const timing = {
    nowIso: new Date(nowMs).toISOString(),
    nextExpIso: new Date(nowMs + leaseTtlMs).toISOString(),
    renewThresholdIso: new Date(nowMs + renewalWindowMs).toISOString(),
  };

  const payload = prepareLeasedBatchPayload(candidates, options.compactSettlementEvidence);
  const res = await executeLeasedBatchRpc(
    db,
    "commit_leased_fast_batch",
    payload,
    timing,
    options.coalesceOutbox,
  );
  if (res?.fast) {
    applyLeasedFastSuccess(leases, candidates, payload, results, res);
    return true;
  }

  fast.invalidateRiskLimits();
  const affectedAccounts = new Set<string>();
  for (const cand of candidates) affectedAccounts.add(cand.meta.billingAccountId);
  for (const acct of affectedAccounts) fast.invalidateAccount(acct);
  return false;
}
