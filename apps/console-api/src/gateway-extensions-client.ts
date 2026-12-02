import type { GatewayClient } from "./gateway-client.ts";

export function createGatewayExtensionsClient(gateway: GatewayClient) {
  return {
    listPricingModifiers() {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        "/internal/v1/pricing-modifiers",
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
    listFxRates() {
      return gateway.request<{ items: Record<string, unknown>[] }>(
        "auditor",
        "GET",
        "/internal/v1/fx-rates",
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
        "catalog",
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
  };
}
