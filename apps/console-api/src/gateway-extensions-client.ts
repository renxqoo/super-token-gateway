import type { GatewayClient } from "./gateway-client.ts";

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
      base_currency?: string | undefined;
      quote_currency?: string | undefined;
    }) {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        `/internal/v1/fx-rates${buildQuery(query)}`,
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
    reviewReconciliationReceipt(attemptId: string, body: Record<string, unknown>) {
      return gateway.request<Record<string, unknown>>(
        "finance",
        "POST",
        `/internal/v1/reconciliation/receipts/${attemptId}/review`,
        body,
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
