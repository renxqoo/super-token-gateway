import { describe, expect, test } from "bun:test";
import { createConsoleRuntime, loadConsoleConfigFromEnv } from "../index.ts";
import { GatewayClient } from "../gateway-client.ts";
import { resolvePlaygroundTarget } from "../playground-proxy.ts";
import { sanitizeApiKeyForClient, sanitizeBillingAccountForClient } from "../routes/shared.ts";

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

describe("Console API regressions and parity", () => {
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
      customerGroupId: "vip",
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
    expect("customerGroupId" in sanitized).toBe(false);
  });

  test("sanitizeApiKeyForClient exposes per-key rpm, tpm, and tags", () => {
    const now = new Date("2026-12-03T00:00:00.000Z");
    const sanitized = sanitizeApiKeyForClient({
      id: "00000000-0000-4000-8000-000000000010",
      billingAccountId: "00000000-0000-4000-8000-000000000001",
      createdBy: "00000000-0000-4000-8000-000000000009",
      rotatedFromKeyId: null,
      enterpriseMemberId: null,
      name: "prod-key",
      keyPrefix: "sk-stg-abc",
      playgroundKeyDigest: null,
      role: "INVOKER",
      allowedCidrs: [],
      models: [],
      operations: [],
      rpm: 120,
      tpm: 250_000,
      tags: ["prod", "agent"],
      spendLimitAtoms: null,
      spendLimitWindow: "LIFETIME",
      enabled: true,
      expiresAt: null,
      revokedAt: null,
      desiredRevision: 1,
      syncedRevision: 1,
      syncStatus: "SYNCED",
      lastSyncError: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(sanitized.rpm).toBe(120);
    expect(sanitized.tpm).toBe(250_000);
    expect(sanitized.tags).toEqual(["prod", "agent"]);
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
      self_service_billing_unit: "USD",
      auth: {
        password_login_enabled: true,
        public_registration_mode: "invite_only",
        email_verification_required: false,
        password_reset_enabled: false,
        turnstile: {
          enabled: false,
          site_key: "",
          protect_login: true,
          protect_register: true,
          protect_password_reset: true,
        },
        oauth_providers: [],
      },
      billing: {
        self_service_billing_unit: "USD",
        recharge_enabled: false,
        active_point_anchors: {},
      },
      support: {
        enabled: true,
      },
    });
  });

  test("all admin parity endpoints reject unauthenticated callers with 401", async () => {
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
      ["POST", `/admin/v1/channels/${id}/circuit/reset`],
      ["POST", "/admin/v1/playground/completions"],
      ["POST", `/admin/v1/users/${id}/reset-password`],
    ];
    for (const [method, path] of endpoints) {
      const resp = await adminApp.fetch(new Request(`http://admin.local${path}`, { method }));
      expect(resp.status, `${method} ${path}`).toBe(401);
    }
  });

  test("symptom: getPluginRelease sent catalog token instead of security token; ext routes use least-privilege tokens and forward filters", async () => {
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
        seen.set(`${init?.method ?? "GET"} ${url.pathname}${url.search}`, auth);
        return Response.json({ items: [], ok: true });
      },
    });
    const id = "00000000-0000-4000-8000-000000000001";
    await client.ext.listPricingModifiers({ layer: "PRODUCT", enabled: "true" });
    await client.ext.upsertPricingModifier({});
    await client.ext.listFxRates({ base_currency: "USD", quote_currency: "CNY" });
    await client.ext.upsertFxRate({});
    await client.ext.simulatePricing({});
    await client.ext.submitReconciliationReceipt({});
    await client.ext.reviewReconciliationReceipt(id, {});
    await client.ext.getPluginRelease(id);
    await client.ext.testPlugin(id, {});
    await client.ext.probeChannel(id, { upstream_model: "deepseek-flash" });
    await client.ext.resetChannelCircuit(id, { reason: "recovered" });
    await client.ext.setBillingAccountCustomerGroup(id, "vip", 2);

    expect(seen.get("GET /internal/v1/pricing-modifiers?layer=PRODUCT&enabled=true")).toBe(
      "Bearer tok-auditor",
    );
    expect(seen.get("PUT /internal/v1/pricing-modifiers")).toBe("Bearer tok-finance");
    expect(seen.get("GET /internal/v1/fx-rates?base_currency=USD&quote_currency=CNY")).toBe(
      "Bearer tok-auditor",
    );
    expect(seen.get("POST /internal/v1/fx-rates")).toBe("Bearer tok-finance");
    expect(seen.get("POST /internal/v1/pricing/simulate")).toBe("Bearer tok-auditor");
    expect(seen.get("POST /internal/v1/reconciliation/receipts")).toBe("Bearer tok-finance");
    expect(seen.get(`POST /internal/v1/reconciliation/receipts/${id}/review`)).toBe(
      "Bearer tok-finance",
    );
    expect(seen.get(`GET /internal/v1/plugin-releases/${id}`)).toBe("Bearer tok-security");
    expect(seen.get(`POST /internal/v1/plugins/${id}/test`)).toBe("Bearer tok-security");
    expect(seen.get(`POST /internal/v1/channels/${id}/probe`)).toBe("Bearer tok-ops");
    expect(seen.get(`POST /internal/v1/channels/${id}/circuit/reset`)).toBe("Bearer tok-ops");
    expect(seen.get(`PUT /internal/v1/billing-accounts/${id}/customer-group`)).toBe(
      "Bearer tok-finance",
    );
  });

  test("symptom: Gemini streaming and multimodal endpoints resolve cleanly in playground proxy", () => {
    const geminiStream = resolvePlaygroundTarget(
      "https://gw.example",
      "gemini",
      "google/gemini-2.5-flash",
      true,
    );
    expect(geminiStream.url).toBe(
      "https://gw.example/v1beta/models/google%2Fgemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(geminiStream.headers("sk-test")).toEqual({
      "content-type": "application/json",
      "x-goog-api-key": "sk-test",
    });

    const images = resolvePlaygroundTarget(
      "https://gw.example",
      "images",
      "MiniMax-H3-Image",
      false,
    );
    expect(images.url).toBe("https://gw.example/v1/images/generations");

    const videos = resolvePlaygroundTarget("https://gw.example", "videos", "MiniMax-H3", false);
    expect(videos.url).toBe("https://gw.example/v1/videos");

    const speech = resolvePlaygroundTarget("https://gw.example", "speech", "Speech-2.8-HD", false);
    expect(speech.url).toBe("https://gw.example/v1/audio/speech");

    const music = resolvePlaygroundTarget("https://gw.example", "music", "music-3.0", false);
    expect(music.url).toBe("https://gw.example/v1/music/generations");

    const rerank = resolvePlaygroundTarget("https://gw.example", "rerank", "rerank-1", false);
    expect(rerank.url).toBe("https://gw.example/v1/rerank");
  });

  test.each([undefined, 500, 7_999, 8_000, 8_001, 19_999, 20_000])(
    "property: a probe with timeout %s retains its own deadline and forwards the caller's budget",
    async (probeTimeout) => {
      const forwarded: unknown[] = [];
      const client = new GatewayClient({
        baseUrl: "http://gw.internal",
        tokens: { ops: "ops-token-1234567890" },
        timeoutMs: 25,
        fetchImpl: async (_input, init) => {
          if (typeof init?.body === "string") forwarded.push(JSON.parse(init.body));
          await new Promise((r) => setTimeout(r, 60));
          if (init?.signal?.aborted) {
            throw new DOMException("Timed out", "TimeoutError");
          }
          return Response.json({ ok: true, http_status: 200 });
        },
      });
      const body = {
        upstream_model: "MiniMax-M3.1-Flash",
        operation: "chat",
        ...(probeTimeout === undefined ? {} : { timeout_ms: probeTimeout }),
      };
      const [normal, probe] = await Promise.allSettled([
        client.request("ops", "GET", "/internal/v1/channels/health"),
        client.ext.probeChannel("ch-1", body),
      ]);
      expect(normal).toMatchObject({ status: "rejected", reason: { code: "gateway_timeout" } });
      expect(probe).toEqual({ status: "fulfilled", value: { ok: true, http_status: 200 } });
      expect(forwarded).toEqual([body]);
    },
  );
});
