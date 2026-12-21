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
  pApiKeyLeaseIds: (string | null)[];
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
  kl_expiries?: Record<string, number>;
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
  const pApiKeyLeaseIds: (string | null)[] = [];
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
    pApiKeyLeaseIds.push(meta.apiKeyLeaseId);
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
    pPluginAudits.push(
      item.plugin_audit && item.plugin_audit.length > 0 ? JSON.stringify(item.plugin_audit) : "[]",
    );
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
    pApiKeyLeaseIds,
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
  const apiKeyLeaseIds = payload.pApiKeyLeaseIds.some((id) => id !== null)
    ? pgTextArray(payload.pApiKeyLeaseIds)
    : null;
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
          ${observedBases}::boolean[],
          ${apiKeyLeaseIds}::uuid[]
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
        ${observedBases}::boolean[],
        ${apiKeyLeaseIds}::uuid[]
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
          ${observedBases}::boolean[],
          ${apiKeyLeaseIds}::uuid[]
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
        ${observedBases}::boolean[],
        ${apiKeyLeaseIds}::uuid[]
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
  const klExp = res.kl_expiries ?? {};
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
    const klExpMs = meta.apiKeyLeaseId ? Number(klExp[meta.apiKeyLeaseId] ?? 0) : 0;
    leases.settleHold(meta, customerAtoms, supplierAtoms, wlExpMs, slExpMs, postNow, klExpMs);
  }
}

export type LeasedOutboxEntry = {
  eventId: string;
  chargeId: string;
  requestId: string;
  billingAccountId: string;
  apiKeyId: string | null;
  attemptId: string;
  channelId: string;
  model: string;
  operation: string;
  currency: string;
  pricingOverrideId: string | null;
  usage: CommitTerminalInput["usage"];
  usageJson: string;
  customerAtoms: string;
  supplierCostAtoms: string;
  walletAvailableAtoms: string;
};

function uuidToBase64Url(uuid: string): string {
  return Buffer.from(uuid.replaceAll("-", ""), "hex").toString("base64url");
}

export async function publishLeasedOutbox(
  tx: SQL,
  entries: LeasedOutboxEntry[],
  coalesceOutbox: boolean,
): Promise<void> {
  if (entries.length === 0) return;
  if (!coalesceOutbox) {
    const payloads = entries.map((p) =>
      JSON.stringify({
        charge_id: p.chargeId,
        request_id: p.requestId,
        api_key_id: p.apiKeyId,
        attempt_id: p.attemptId,
        channel_id: p.channelId,
        model: p.model,
        operation: p.operation,
        currency: p.currency,
        pricing_override_id: p.pricingOverrideId,
        usage: p.usage,
        customer_atoms: p.customerAtoms,
        funded_atoms: p.customerAtoms,
        debt_atoms: "0",
        supplier_cost_atoms: p.supplierCostAtoms,
        outcome: "SETTLED",
        wallet_available_atoms: p.walletAvailableAtoms,
      }),
    );
    await tx`
      SELECT public.publish_outbox_batch(
        ${pgTextArray(entries.map((p) => p.eventId))}::uuid[],
        ${pgTextArray(entries.map(() => "billing.settled"))}::text[],
        ${pgTextArray(entries.map((p) => p.requestId))}::uuid[],
        ${pgTextArray(entries.map((p) => p.billingAccountId))}::uuid[],
        ARRAY(
          SELECT x::jsonb
          FROM unnest(${pgTextArray(payloads)}::text[]) WITH ORDINALITY AS t(x, o)
          ORDER BY o
        )
      )
    `;
    return;
  }
  await tx`
    WITH ob_items AS MATERIALIZED (
      SELECT
        u.ord,
        u.event_id,
        u.event_id_b64,
        u.charge_id_b64,
        u.request_id_b64,
        u.billing_account_id,
        u.api_key_id,
        u.attempt_id_b64,
        u.channel_id,
        u.model,
        u.operation,
        u.currency,
        u.pricing_override_id,
        u.usage::jsonb::text AS usage_text,
        u.customer_atoms_text,
        u.supplier_atoms_text,
        u.balance_text,
        public.outbox_shard(u.billing_account_id) AS shard
      FROM unnest(
        ${pgTextArray(entries.map((p) => p.eventId))}::uuid[],
        ${pgTextArray(entries.map((p) => uuidToBase64Url(p.eventId)))}::text[],
        ${pgTextArray(entries.map((p) => uuidToBase64Url(p.chargeId)))}::text[],
        ${pgTextArray(entries.map((p) => uuidToBase64Url(p.requestId)))}::text[],
        ${pgTextArray(entries.map((p) => p.billingAccountId))}::uuid[],
        ${pgTextArray(entries.map((p) => p.apiKeyId))}::uuid[],
        ${pgTextArray(entries.map((p) => uuidToBase64Url(p.attemptId)))}::text[],
        ${pgTextArray(entries.map((p) => p.channelId))}::uuid[],
        ${pgTextArray(entries.map((p) => p.model))}::text[],
        ${pgTextArray(entries.map((p) => p.operation))}::text[],
        ${pgTextArray(entries.map((p) => p.currency))}::text[],
        ${pgTextArray(entries.map((p) => p.pricingOverrideId))}::uuid[],
        ${pgTextArray(entries.map((p) => p.usageJson))}::text[],
        ${pgTextArray(entries.map((p) => p.customerAtoms))}::text[],
        ${pgTextArray(entries.map((p) => p.supplierCostAtoms))}::text[],
        ${pgTextArray(entries.map((p) => p.walletAvailableAtoms))}::text[]
      ) WITH ORDINALITY AS u(
        event_id,
        event_id_b64,
        charge_id_b64,
        request_id_b64,
        billing_account_id,
        api_key_id,
        attempt_id_b64,
        channel_id,
        model,
        operation,
        currency,
        pricing_override_id,
        usage,
        customer_atoms_text,
        supplier_atoms_text,
        balance_text,
        ord
      )
    ), ob_dicts AS MATERIALIZED (
      SELECT
        o.shard,
        count(*) AS item_count,
        (array_agg(o.event_id ORDER BY o.ord))[1] AS first_event_id,
        (array_agg(o.billing_account_id ORDER BY o.ord))[1] AS first_account_id,
        array_agg(DISTINCT o.billing_account_id ORDER BY o.billing_account_id) AS accounts,
        array_agg(DISTINCT o.api_key_id ORDER BY o.api_key_id) AS keys,
        array_agg(DISTINCT o.channel_id ORDER BY o.channel_id) AS channels,
        array_agg(DISTINCT o.model ORDER BY o.model) AS models,
        array_agg(DISTINCT o.operation ORDER BY o.operation) AS operations,
        array_agg(DISTINCT o.currency ORDER BY o.currency) AS currencies,
        array_agg(DISTINCT o.pricing_override_id ORDER BY o.pricing_override_id) AS overrides,
        array_agg(DISTINCT o.balance_text ORDER BY o.balance_text) AS balances,
        array_agg(DISTINCT o.usage_text ORDER BY o.usage_text) AS usages_txt
      FROM ob_items o
      GROUP BY o.shard
    ), grouped AS (
      SELECT
        d.shard::bigint AS ord_key,
        d.first_event_id AS event_id,
        'billing.settled_batch'::text AS kind,
        NULL::uuid AS request_id,
        d.first_account_id AS billing_account_id,
        jsonb_build_object(
          'version', 2,
          'count', d.item_count,
          'dict', jsonb_build_object(
            'accounts', (
              SELECT jsonb_agg(
                CASE
                  WHEN u IS NULL THEN NULL
                  ELSE rtrim(translate(encode(uuid_send(u), 'base64'), '+/', '-_'), '=')
                END
                ORDER BY ord
              )
              FROM unnest(d.accounts) WITH ORDINALITY AS t(u, ord)
            ),
            'keys', (
              SELECT jsonb_agg(
                CASE
                  WHEN u IS NULL THEN NULL
                  ELSE rtrim(translate(encode(uuid_send(u), 'base64'), '+/', '-_'), '=')
                END
                ORDER BY ord
              )
              FROM unnest(d.keys) WITH ORDINALITY AS t(u, ord)
            ),
            'channels', (
              SELECT jsonb_agg(
                CASE
                  WHEN u IS NULL THEN NULL
                  ELSE rtrim(translate(encode(uuid_send(u), 'base64'), '+/', '-_'), '=')
                END
                ORDER BY ord
              )
              FROM unnest(d.channels) WITH ORDINALITY AS t(u, ord)
            ),
            'models', to_jsonb(d.models),
            'operations', to_jsonb(d.operations),
            'currencies', to_jsonb(d.currencies),
            'overrides', (
              SELECT jsonb_agg(
                CASE
                  WHEN u IS NULL THEN NULL
                  ELSE rtrim(translate(encode(uuid_send(u), 'base64'), '+/', '-_'), '=')
                END
                ORDER BY ord
              )
              FROM unnest(d.overrides) WITH ORDINALITY AS t(u, ord)
            ),
            'balances', to_jsonb(d.balances),
            'usages', (
              SELECT jsonb_agg(u::jsonb ORDER BY ord)
              FROM unnest(d.usages_txt) WITH ORDINALITY AS t(u, ord)
            )
          ),
          'rows', (
            SELECT jsonb_agg(
              jsonb_build_array(
                o.event_id_b64,
                o.charge_id_b64,
                o.request_id_b64,
                o.attempt_id_b64,
                array_position(d.accounts, o.billing_account_id) - 1,
                array_position(d.keys, o.api_key_id) - 1,
                array_position(d.channels, o.channel_id) - 1,
                array_position(d.models, o.model) - 1,
                array_position(d.operations, o.operation) - 1,
                array_position(d.currencies, o.currency) - 1,
                array_position(d.overrides, o.pricing_override_id) - 1,
                array_position(d.balances, o.balance_text) - 1,
                array_position(d.usages_txt, o.usage_text) - 1,
                o.customer_atoms_text,
                o.supplier_atoms_text
              )
              ORDER BY o.ord
            )
            FROM ob_items o
            WHERE o.shard = d.shard
          )
        ) AS payload
      FROM ob_dicts d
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
