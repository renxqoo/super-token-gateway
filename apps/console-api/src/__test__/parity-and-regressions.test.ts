import { describe, expect, test } from "bun:test";
import { createConsoleRuntime, loadConsoleConfigFromEnv } from "../index.ts";
import { GatewayClient } from "../gateway-client.ts";
import { sanitizeBillingAccountForClient } from "../routes/shared.ts";

function makeConsoleConfig() {
  return loadConsoleConfigFromEnv({
    CONSOLE_DATABASE_URL: "postgres://localhost/console_parity_test",
    OUTBOX_WEBHOOK_TOKEN: "test-webhook-token-0000000000000000",
    GATEWAY_PUBLIC_URL: "https://gateway.example.com",
    GATEWAY_CATALOG_TOKEN: "tok-catalog",
    GATEWAY_SECURITY_TOKEN: "tok-security",
    GATEWAY_FINANCE_TOKEN: "tok-finance",
    GATEWAY_AUDITOR_TOKEN: "tok-auditor",
    GATEWAY_OPS_TOKEN: "tok-ops",
    GATEWAY_EVENTS_TOKEN: "tok-events",
  });
}

describe("Console API Stage 2 regressions and parity", () => {
  test("symptom: sanitizeBillingAccountForClient omitted enterpriseManaged flag", () => {
    const now = new Date("2026-12-03T00:00:00.000Z");
    const sanitized = sanitizeBillingAccountForClient({
      id: "00000000-0000-4000-8000-000000000001",
      orgId: "00000000-0000-4000-8000-000000000002",
      gatewayBillingAccountId: "00000000-0000-4000-8000-000000000003",
      name: "Enterprise Primary",
      currency: "USD",
      rpm: 120,
      tpm: 100_000,
      concurrency: 20,
      developerKeySpendLimitAtoms: null,
      developerMaxActiveKeys: null,
      enabled: true,
      enterpriseManaged: true,
      gatewaySynced: true,
      desiredRevision: 1,
      syncedRevision: 1,
      syncStatus: "SYNCED",
      lastSyncError: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(sanitized.enterpriseManaged).toBe(true);
    expect("gatewayBillingAccountId" in sanitized).toBe(false);
  });

  test("GET /api/v1/meta exposes gateway_public_url and supported 4 protocols publicly", async () => {
    const { clientApp } = createConsoleRuntime({ config: makeConsoleConfig() });
    const resp = await clientApp.fetch(new Request("http://console.local/api/v1/meta"));
    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({
      gateway_public_url: "https://gateway.example.com",
      protocols: ["chat", "responses", "messages", "gemini"],
      registration_enabled: false,
      mail_enabled: false,
    });
  });

  test("all new admin parity endpoints reject unauthenticated callers with 401", async () => {
    const { adminApp } = createConsoleRuntime({ config: makeConsoleConfig() });
    const id = "00000000-0000-4000-8000-000000000001";
    const endpoints: Array<[string, string]> = [
      ["GET", "/admin/v1/gateway/health"],
      ["GET", "/admin/v1/pricing-modifiers"],
      ["PUT", "/admin/v1/pricing-modifiers"],
      ["GET", "/admin/v1/fx-rates"],
      ["POST", "/admin/v1/fx-rates"],
      ["POST", "/admin/v1/pricing/simulate"],
      ["POST", "/admin/v1/finance/reconciliation/receipts"],
      ["POST", `/admin/v1/finance/reconciliation/receipts/${id}/review`],
      ["GET", `/admin/v1/plugin-releases/${id}`],
      ["POST", `/admin/v1/plugins/${id}/test`],
      ["GET", "/admin/v1/orgs"],
      ["GET", `/admin/v1/orgs/${id}`],
      ["GET", "/admin/v1/enterprise-openings"],
      ["GET", "/admin/v1/api-keys"],
      ["PATCH", `/admin/v1/api-keys/${id}`],
      ["DELETE", `/admin/v1/api-keys/${id}`],
      ["GET", "/admin/v1/analytics/timeseries"],
      ["POST", `/admin/v1/channels/${id}/test`],
      ["POST", "/admin/v1/playground/completions"],
    ];
    for (const [method, path] of endpoints) {
      const resp = await adminApp.fetch(new Request(`http://admin.local${path}`, { method }));
      expect(resp.status, `${method} ${path}`).toBe(401);
    }
  });

  test("GatewayClient.ext routes each parity call with its least-privilege role token", async () => {
    const seen = new Map<string, string>();
    const client = new GatewayClient({
      baseUrl: "http://gw.internal",
      tokens: {
        catalog: "tok-catalog",
        security: "tok-security",
        finance: "tok-finance",
        auditor: "tok-auditor",
        ops: "tok-ops",
        events: "tok-events",
      },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        const auth = (init?.headers as Record<string, string>)?.authorization ?? "";
        seen.set(`${init?.method ?? "GET"} ${url.pathname}`, auth);
        return Response.json({ items: [], ok: true });
      },
    });
    const id = "00000000-0000-4000-8000-000000000001";
    await client.ext.listPricingModifiers();
    await client.ext.upsertPricingModifier({});
    await client.ext.listFxRates();
    await client.ext.upsertFxRate({});
    await client.ext.simulatePricing({});
    await client.ext.submitReconciliationReceipt({});
    await client.ext.reviewReconciliationReceipt(id, {});
    await client.ext.getPluginRelease(id);
    await client.ext.testPlugin(id, {});

    expect(seen.get("GET /internal/v1/pricing-modifiers")).toBe("Bearer tok-auditor");
    expect(seen.get("PUT /internal/v1/pricing-modifiers")).toBe("Bearer tok-finance");
    expect(seen.get("GET /internal/v1/fx-rates")).toBe("Bearer tok-auditor");
    expect(seen.get("POST /internal/v1/fx-rates")).toBe("Bearer tok-finance");
    expect(seen.get("POST /internal/v1/pricing/simulate")).toBe("Bearer tok-auditor");
    expect(seen.get("POST /internal/v1/reconciliation/receipts")).toBe("Bearer tok-finance");
    expect(seen.get(`POST /internal/v1/reconciliation/receipts/${id}/review`)).toBe(
      "Bearer tok-finance",
    );
    expect(seen.get(`GET /internal/v1/plugin-releases/${id}`)).toBe("Bearer tok-catalog");
    expect(seen.get(`POST /internal/v1/plugins/${id}/test`)).toBe("Bearer tok-security");
  });
});
