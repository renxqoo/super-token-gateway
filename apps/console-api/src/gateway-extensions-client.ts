import type {
  SupplierAccountingConnection,
  SupplierAccountingWrite,
  SupplierReceiptReview,
  SupplierReceiptDecision,
} from "@gateway/contracts";
import type { GatewayClient } from "./gateway-client.ts";
import type { RequestLogUserScope } from "./request-log-users.ts";
import { z } from "zod";
import {
  GATEWAY_CONSOLE_CONTRACT_PATH,
  GATEWAY_CONSOLE_CONTRACT_REVISION,
  type GatewayTransfer,
  type TransferReceipt,
  type TransferBalance,
  GatewayError,
  incompatibleGatewayConsoleApi,
  providerBalanceResponseSchema,
} from "@gateway/contracts";
import type { Pricing } from "@gateway/kernel";

type WalletLotBalance = {
  id: string;
  billing_account_id: string;
  currency: string;
  kind: "CASH" | "GRANT";
  issued_atoms: string;
  available_atoms: string;
  reserved_atoms: string;
  allocated_available_atoms?: string;
  allocated_reserved_atoms?: string;
  spent_atoms: string;
  expired_atoms: string;
  adjusted_atoms: string;
  transferred_spent_atoms: string;
  refund_adjusted_atoms: string;
  expires_at: string | null;
  expired: boolean;
};

const walletAtoms = z.string().regex(/^-?[0-9]+$/);
const walletSummarySchema = z.object({
  billing_account_id: z.uuid(),
  currency: z.string().min(1),
  available_atoms: walletAtoms,
  reserved_atoms: walletAtoms,
  spent_atoms: walletAtoms,
  debt_atoms: walletAtoms,
  credit_limit_atoms: walletAtoms,
  manual_frozen: z.boolean(),
  evidence_disputed: z.boolean(),
  freeze_reason: z.string().nullable(),
});
const walletSummaryPageSchema = z.object({ items: z.array(walletSummarySchema) });

function buildQuery(query?: Record<string, string | undefined>): string {
  if (!query) return "";
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== "") sp.set(k, v);
  }
  return sp.toString() ? `?${sp.toString()}` : "";
}

export function createGatewayExtensionsClient(gateway: GatewayClient) {
  return {
    searchRequestLogsByUser(query: Record<string, string | undefined>, user: RequestLogUserScope) {
      const filters = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== ""));
      return gateway.request<Record<string, unknown>>(
        "auditor",
        "POST",
        "/internal/v1/request-logs/search",
        {
          query: filters,
          user,
        },
      );
    },
    listSupplierAccountingSummaries(accountIds: string[]) {
      return gateway.request<{
        items: {
          account_id: string;
          receipts_pending: number;
          receipts_review: number;
          observations: unknown[];
        }[];
      }>("catalog", "POST", "/internal/v1/supplier-accounting-summaries", {
        account_ids: accountIds,
      });
    },
    testSupplierAccounting(
      body: { configuration: SupplierAccountingWrite; test_request_id?: string | undefined },
      signal: AbortSignal,
    ) {
      return gateway.request<{ balance_check?: unknown; poll_check?: unknown }>(
        "ops",
        "POST",
        "/internal/v1/supplier-accounting-preflight",
        body,
        signal,
        35_000,
      );
    },
    importSupplierReceipts(
      accountId: string,
      source: string,
      body: {
        revision: number;
        currency: string;
        items: { evidence_ref: string; provider_request_id: string; supplier_cost_atoms: string }[];
      },
    ) {
      return gateway.request<{
        status: string;
        results: { evidence_ref: string; status: string }[];
      }>(
        "finance",
        "POST",
        `/internal/v1/upstream-accounts/${accountId}/accounting-connections/${encodeURIComponent(source)}/import`,
        body,
      );
    },
    listSupplierAccounting(accountId: string) {
      return gateway.request<{ items: SupplierAccountingConnection[] }>(
        "catalog",
        "GET",
        `/internal/v1/upstream-accounts/${accountId}/accounting-connections`,
      );
    },
    listSupplierReceiptReview(
      accountId: string,
      source: string,
      offset: number,
      status: SupplierReceiptReview["status"],
    ) {
      return gateway.request<{ items: SupplierReceiptReview[]; next_offset: number | null }>(
        "catalog",
        "GET",
        `/internal/v1/upstream-accounts/${accountId}/accounting-connections/${encodeURIComponent(source)}/review?offset=${offset}&status=${status}`,
      );
    },
    decideSupplierReceipt(
      accountId: string,
      source: string,
      decision: SupplierReceiptDecision,
      actor: string,
    ) {
      return gateway.request<{ status: "decided"; receipt_status: string }>(
        "finance",
        "POST",
        `/internal/v1/upstream-accounts/${accountId}/accounting-connections/${encodeURIComponent(source)}/review`,
        { decision, actor },
      );
    },
    publishSupplierAccounting(id: string, body: SupplierAccountingWrite) {
      return gateway.request<{ id: string; revision: number }>(
        "catalog",
        "PUT",
        `/internal/v1/supplier-accounting-connections/${encodeURIComponent(id)}`,
        body,
      );
    },
    getSupplierAccountingWebhook(id: string, signal: AbortSignal) {
      return gateway.request<SupplierAccountingConnection>(
        "finance",
        "GET",
        `/internal/v1/supplier-accounting-webhooks/${encodeURIComponent(id)}`,
        undefined,
        signal,
      );
    },

    async assertConsoleContract(): Promise<void> {
      const contract = await gateway
        .request<{ console_contract_revision: number }>(
          "ops",
          "GET",
          GATEWAY_CONSOLE_CONTRACT_PATH,
          undefined,
          undefined,
          2_000,
        )
        .catch((error: unknown) => {
          if (error instanceof GatewayError && error.status === 404) {
            throw incompatibleGatewayConsoleApi();
          }
          throw error;
        });
      if (contract?.console_contract_revision !== GATEWAY_CONSOLE_CONTRACT_REVISION) {
        throw incompatibleGatewayConsoleApi();
      }
    },
    transferWallet(input: GatewayTransfer) {
      return gateway.request<TransferReceipt & { replayed: boolean }>(
        "finance",
        "POST",
        "/internal/v1/wallet-transfers",
        input,
      );
    },

    listTransfers(query: Record<string, string | undefined>) {
      return gateway.request<{ items: TransferReceipt[] }>(
        "auditor",
        "GET",
        `/internal/v1/wallet-transfers${buildQuery(query)}`,
      );
    },

    transferBalance(accountId: string, currency: string) {
      return gateway.request<TransferBalance>(
        "auditor",
        "GET",
        `/internal/v1/wallets/${accountId}/transfer-balance${buildQuery({ currency })}`,
      );
    },

    async queryWalletLots(lotIds: readonly string[]) {
      const items: WalletLotBalance[] = [];
      for (let offset = 0; offset < lotIds.length; offset += 500) {
        const page = await gateway.request<{ items: WalletLotBalance[] }>(
          "auditor",
          "POST",
          "/internal/v1/wallet-lots/query",
          { lot_ids: lotIds.slice(offset, offset + 500) },
        );
        items.push(...page.items);
      }
      return new Map(items.map((lot) => [lot.id, lot]));
    },
    async queryWallets(billingAccountIds: readonly string[]) {
      const uniqueIds = Array.from(new Set(billingAccountIds));
      const items: z.output<typeof walletSummarySchema>[] = [];
      for (let offset = 0; offset < uniqueIds.length; offset += 200) {
        const raw = await gateway.request<unknown>(
          "auditor",
          "POST",
          "/internal/v1/wallets/query",
          { billing_account_ids: uniqueIds.slice(offset, offset + 200) },
        );
        const page = walletSummaryPageSchema.safeParse(raw);
        if (!page.success) {
          throw new GatewayError(
            502,
            "gateway_invalid_response",
            "Gateway wallet summary is invalid",
          );
        }
        items.push(...page.data.items);
      }
      return new Map(
        items.map((wallet) => [`${wallet.billing_account_id}:${wallet.currency}`, wallet]),
      );
    },
    listConfigReleases(query?: {
      kind?: string | undefined;
      model_name?: string | undefined;
      limit?: string | undefined;
      offset?: string | undefined;
    }) {
      return gateway.request<Record<string, unknown>>(
        "catalog",
        "GET",
        `/internal/v1/releases${buildQuery(query)}`,
      );
    },
    blockPointPurchaseCredit(billingAccountId: string, orderId: string) {
      return gateway.request<{ blocked: true }>(
        "finance",
        "POST",
        `/internal/v1/wallets/${billingAccountId}/point-purchases/${orderId}/credit-block`,
        {},
      );
    },
    finalizePointRefund(billingAccountId: string, refundId: string) {
      return gateway.request<{ finalized: true }>(
        "finance",
        "POST",
        `/internal/v1/wallets/${billingAccountId}/point-refunds/${refundId}/finalize`,
        {},
      );
    },
    pointQuotes(models: string[], billingAccountId?: string) {
      return gateway.request<{
        items: { model: string; operation: string; rates: Pricing["rates"] }[];
      }>("auditor", "POST", "/internal/v1/pricing/point-quotes", {
        models,
        ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
      });
    },
    listPricingModifiers(query?: { layer?: string | undefined; enabled?: string | undefined }) {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        `/internal/v1/pricing-modifiers${buildQuery(query)}`,
      );
    },
    upsertPricingModifier(body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "PUT",
        "/internal/v1/pricing-modifiers",
        body,
      );
    },
    listFxRates(query?: {
      fiat_only?: "true";
      include_cancelled?: "true";
      base_currency?: string | undefined;
      quote_currency?: string | undefined;
    }) {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        `/internal/v1/fx-rates${buildQuery(query)}`,
      );
    },
    cancelFxRate(id: string, scope: "fiat" | "points", actorId: string) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "POST",
        `/internal/v1/fx-rates/${encodeURIComponent(id)}/cancel`,
        { scope, actor_id: actorId },
      );
    },
    upsertFxRate(body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "POST",
        "/internal/v1/fx-rates",
        body,
      );
    },
    simulatePricing(body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "auditor",
        "POST",
        "/internal/v1/pricing/simulate",
        body,
      );
    },
    submitReconciliationReceipt(body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "POST",
        "/internal/v1/reconciliation/receipts",
        body,
      );
    },
    submitSupplierWebhookReceipt(body: Record<string, unknown>, signal: AbortSignal) {
      return gateway.request<{ status: string }>(
        "finance",
        "POST",
        "/internal/v1/reconciliation/supplier-webhook-receipts",
        body,
        signal,
        8_000,
      );
    },
    listReconciliationBudgets() {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        "/internal/v1/reconciliation/budgets",
      );
    },
    listReconciliationPolicies() {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        "/internal/v1/reconciliation/policies",
      );
    },
    reviewReconciliationReceipt(attemptId: string, body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "POST",
        `/internal/v1/reconciliation/receipts/${attemptId}/review`,
        body,
      );
    },
    getSupplierPeriodStatement(query: Record<string, string | undefined>) {
      return gateway.request<Record<string, unknown>>(
        "auditor",
        "GET",
        `/internal/v1/finance/statements/suppliers${buildQuery(query)}`,
      );
    },
    getCustomerPeriodStatement(query: Record<string, string | undefined>) {
      return gateway.request<Record<string, unknown>>(
        "auditor",
        "GET",
        `/internal/v1/finance/statements/customers${buildQuery(query)}`,
      );
    },
    getPluginRelease(releaseId: string) {
      return gateway.request<Record<string, unknown>>(
        "security",
        "GET",
        `/internal/v1/plugin-releases/${releaseId}`,
      );
    },
    testPlugin(pluginId: string, body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "security",
        "POST",
        `/internal/v1/plugins/${pluginId}/test`,
        body,
      );
    },
    probeChannel(
      channelId: string,
      body: {
        mode?: "models" | "chat_minimal" | "balance" | undefined;
        verify_connection?: boolean;
        route_id?: string | undefined;
        incident_id?: string | undefined;
        upstream_model?: string | undefined;
        operation?: string | undefined;
        timeout_ms?: number | undefined;
        recover_on_success?: boolean | undefined;
      },
    ) {
      return gateway.request<Record<string, unknown>>(
        "ops",
        "POST",
        `/internal/v1/channels/${channelId}/probe`,
        body,
        undefined,
        Math.max(15_000, (body.timeout_ms ?? 10_000) + 5_000),
      );
    },
    async getProviderBalance(accountId: string, channelId: string, signal: AbortSignal) {
      const query = new URLSearchParams({ channel_id: channelId });
      const raw = await gateway.request<unknown>(
        "ops",
        "GET",
        `/internal/v1/upstream-accounts/${accountId}/provider-balance?${query}`,
        undefined,
        signal,
      );
      const result = providerBalanceResponseSchema
        .extend({
          config_revision: z.number().int().positive().optional(),
          connection_revision: z.number().int().positive().optional(),
        })
        .safeParse(raw);
      if (!result.success || result.data.channel_id !== channelId) {
        throw new GatewayError(
          502,
          "gateway_invalid_response",
          "Invalid upstream balance response",
        );
      }
      return result.data;
    },
    resetChannelCircuit(channelId: string, body: { reason?: string | undefined } = {}) {
      return gateway.request<Record<string, unknown>>(
        "ops",
        "POST",
        `/internal/v1/channels/${channelId}/circuit/reset`,
        body,
      );
    },
    getChannelHealthSummary(query?: {
      window?: string | undefined;
      channel_id?: string | undefined;
      model?: string | undefined;
      node_id?: string | undefined;
    }) {
      return gateway.request<Record<string, unknown>>(
        "ops",
        "GET",
        `/internal/v1/health/channels/summary${buildQuery(query)}`,
      );
    },
    getChannelHealthTimeseries(query?: {
      from?: string | undefined;
      to?: string | undefined;
      window?: string | undefined;
      granularity?: string | undefined;
      channel_id?: string | undefined;
      model?: string | undefined;
      node_id?: string | undefined;
    }) {
      return gateway.request<Record<string, unknown>>(
        "ops",
        "GET",
        `/internal/v1/health/channels/timeseries${buildQuery(query)}`,
      );
    },
    getChannelHealthEvents(query?: {
      channel_id?: string | undefined;
      event_type?: string | undefined;
      severity?: string | undefined;
      limit?: string | undefined;
      before_occurred_at?: string | undefined;
      before_id?: string | undefined;
    }) {
      return gateway.request<Record<string, unknown>>(
        "ops",
        "GET",
        `/internal/v1/health/channels/events${buildQuery(query)}`,
      );
    },
    setChannelRuntimeOverride(channelId: string, body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "ops",
        "PUT",
        `/internal/v1/channels/${channelId}/runtime-override`,
        body,
      );
    },
    setBillingAccountCustomerGroup(
      billingAccountId: string,
      customerGroupId: string | null,
      revision: number,
    ) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "PUT",
        `/internal/v1/billing-accounts/${billingAccountId}/customer-group`,
        { customer_group_id: customerGroupId, source_revision: revision },
      );
    },
  };
}
