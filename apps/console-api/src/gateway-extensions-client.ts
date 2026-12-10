import type { GatewayClient } from "./gateway-client.ts";
import {
  GATEWAY_CONSOLE_CONTRACT_PATH,
  GATEWAY_CONSOLE_CONTRACT_REVISION,
  GatewayError,
  incompatibleGatewayConsoleApi,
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
  refund_adjusted_atoms: string;
  expires_at: string | null;
  expired: boolean;
};

type WalletSummary = {
  id: string;
  billing_account_id: string;
  currency: string;
  policy: string;
  available_atoms: string;
  reserved_atoms: string;
  spent_atoms: string;
  expired_atoms: string;
  debt_atoms: string;
  credit_limit_atoms: string;
  credit_reserved_atoms: string;
  credit_policy_version: string;
  manual_frozen: boolean;
  evidence_disputed: boolean;
  freeze_reason: string | null;
};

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
      const items: WalletSummary[] = [];
      for (let offset = 0; offset < uniqueIds.length; offset += 200) {
        const page = await gateway.request<{ items: WalletSummary[] }>(
          "auditor",
          "POST",
          "/internal/v1/wallets/query",
          { billing_account_ids: uniqueIds.slice(offset, offset + 200) },
        );
        items.push(...page.items);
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
        mode?: "models" | "chat_minimal" | undefined;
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
