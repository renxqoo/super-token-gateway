import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { publicInferencePath } from "@gateway/contracts";
import type { PaymentAdapter } from "@gateway/payments";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import { createConsoleApps } from "../app.ts";
import { loadConsoleConfig } from "../config.ts";
import {
  isAllowedPlaygroundPath,
  normalizeAllowedPlaygroundPath,
} from "../routes/client-playground.ts";
import { createAuthRateLimiter } from "../security.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
  TEST_ENCRYPTION_KEYS,
  TEST_KEY_PEPPER,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-00000000b101";
const USER_OWNER = "01960000-0000-7000-8000-00000000b201";
const USER_MEMBER = "01960000-0000-7000-8000-00000000b202";
const USER_ADMIN = "01960000-0000-7000-8000-00000000b203";
const KEY_ID = "01960000-0000-7000-8000-00000000b301";
const MODEL_ID = "01960000-0000-7000-8000-00000000b401";
const CHANNEL_ID = "01960000-0000-7000-8000-00000000b501";
const CHANNEL_KEY_ID = "01960000-0000-7000-8000-00000000b502";
const TASK_ID = "01960000-0000-7000-8000-00000000b601";
const ORDER_ID = "01960000-0000-7000-8000-00000000b701";
const SUB_ID = "01960000-0000-7000-8000-00000000b801";
const RULE_ID = "01960000-0000-7000-8000-00000000b901";
const FINDING_ID = "01960000-0000-7000-8000-00000000ba01";
const CODE_ID = "01960000-0000-7000-8000-00000000bb01";
const GRANT_ID = "01960000-0000-7000-8000-00000000bc01";
const TS_ISO = "2026-12-24T12:00:00.000Z";
const row = (json: string) => [JSON.parse(json) as Record<string, unknown>];

type ReqApp = { request(path: string, init?: RequestInit): Response | Promise<Response> };

const makeConfig = (extraEnv?: Record<string, string>) =>
  loadConsoleConfig({
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    KEY_PEPPER: TEST_KEY_PEPPER,
    ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
    CLIENT_ORIGIN: TEST_CLIENT_ORIGIN,
    ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
    INSECURE_LOCAL_DEV: "true",
    GATEWAY_BASE_URL: "http://127.0.0.1:8080",
    ALLOW_PRIVATE_UPSTREAM: "true",
    ALLOW_PRIVATE_ALERT_WEBHOOKS: "true",
    ...extraEnv,
  });

const authRows = (q: string, vals: unknown[], role: "OWNER" | "MEMBER" = "OWNER") => {
  if (q.includes("FROM public.sessions s")) {
    const audience = vals.includes("admin") ? "admin" : "client";
    const userId = audience === "admin" ? USER_ADMIN : role === "MEMBER" ? USER_MEMBER : USER_OWNER;
    return [makeSessionRow({ userId, email: `${audience}@example.com`, audience })];
  }
  if (q.includes("enforce_ip_allowlist_on_console")) {
    return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
  }
  if (q.includes("SELECT role, suspended FROM public.org_members")) {
    return [{ role, suspended: false }];
  }
  return null;
};

const reqHeaders = (audience: "client" | "admin", withBody = true): Record<string, string> => ({
  cookie: audience === "admin" ? "stg_admin_session=tok" : "stg_client_session=tok",
  origin: audience === "admin" ? TEST_ADMIN_ORIGIN : TEST_CLIENT_ORIGIN,
  ...(withBody ? { "content-type": "application/json" } : {}),
});

const sendReq = (
  app: ReqApp,
  audience: "client" | "admin",
  method: string,
  path: string,
  body?: unknown,
) =>
  app.request(path, {
    method,
    headers: reqHeaders(audience, body !== undefined),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const mockFetch = (
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch =>
  Object.assign(
    async (input: string | URL | Request, init?: RequestInit) =>
      handler(input instanceof Request ? input.url : String(input), init),
    { preconnect: fetch.preconnect },
  );

const rollup = (
  day: string,
  orgId: string,
  modelId: string,
  model: string,
  currency: string,
  requests: string,
  cost: string,
  supplierUsd: string,
) => ({
  day,
  organization_id: orgId,
  organization_name: currency,
  organization_slug: currency.toLowerCase(),
  model_id: modelId,
  model_public_id: model,
  model_display_name: model,
  channel_id: CHANNEL_ID,
  channel_name: "Primary",
  customer_currency: currency,
  request_count: requests,
  error_count: "0",
  input_tokens: "100",
  output_tokens: "50",
  cache_read_tokens: "0",
  reasoning_tokens: "0",
  customer_cost_atoms: cost,
  refunded_atoms: "0",
  supplier_cost_usd_atoms: supplierUsd,
  subsidy_atoms: "0",
});

const findingRow = (status: "OPEN" | "ACKNOWLEDGED", extra: Record<string, unknown> = {}) => ({
  id: FINDING_ID,
  organization_id: ORG_ID,
  organization_name: "Mixed Org",
  api_key_id: KEY_ID,
  rule_code: "ERROR_BURST",
  severity: "WARN",
  status,
  window_start: TS_ISO,
  window_end: TS_ISO,
  metrics: { errors: 12 },
  resolved_by_user_id: null,
  resolved_at: null,
  created_at: TS_ISO,
  ...extra,
});

describe("Module 5B-3: async-tasks, playground, commerce, billing, observability, analytics, ops, settings, monitor", () => {
  test("symptom 1: client async-task cancel ignores batches operation and drops cloud auth schemes (AWS SigV4, Vertex, Azure JSON)", async () => {
    const keyring = parseEncryptionKeyring(TEST_ENCRYPTION_KEYS);
    const cases = [
      {
        name: "aws_sigv4_batches",
        preset: "bedrock",
        policy: { custom_provider: { auth: { scheme: "aws_sigv4", service: "bedrock" } } },
        secret:
          '{"accessKeyId":"AKIAIOSFODNN7EXAMPLE","secretAccessKey":"wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY","region":"us-east-1"}',
        taskId: "batch_aws_1",
        check: (h: Headers) => {
          expect(h.get("authorization")).toContain("AWS4-HMAC-SHA256");
          expect(h.get("x-amz-date")).toMatch(/^\d{8}T\d{6}Z$/);
        },
      },
      {
        name: "gcp_vertex_batches",
        preset: "vertex",
        policy: {},
        secret:
          '{"access_token":"ya29.console-cancel-vertex-token","expires_at":"2099-01-01T00:00:00.000Z"}',
        taskId: "batch_gcp_2",
        check: (h: Headers) =>
          expect(h.get("authorization")).toBe("Bearer ya29.console-cancel-vertex-token"),
      },
      {
        name: "azure_json_batches",
        preset: "azure",
        policy: {},
        secret: '{"apiKey":"azure-secret-json-key","apiVersion":"2025-03-01-preview"}',
        taskId: "batch_az_3",
        check: (h: Headers, url: URL) => {
          expect(h.get("api-key")).toBe("azure-secret-json-key");
          expect(url.searchParams.get("api-version")).toBe("2025-03-01-preview");
        },
      },
    ];

    for (const tc of cases) {
      const encrypted = encryptWithKeyring(
        tc.secret,
        keyring,
        `channel_key:${CHANNEL_ID}:${CHANNEL_KEY_ID}`,
      );
      let capturedUrl = "";
      let capturedHeaders = new Headers();
      const db = createMockSql((q, vals) => {
        const auth = authRows(q, vals);
        if (auth) return auth;
        if (q.includes("FROM public.async_tasks WHERE id =") && q.includes("FOR UPDATE")) {
          return [
            {
              id: TASK_ID,
              status: "PROCESSING",
              api_key_id: KEY_ID,
              channel_id: CHANNEL_ID,
              channel_key_id: CHANNEL_KEY_ID,
              upstream_task_id: tc.taskId,
            },
          ];
        }
        if (q.startsWith("UPDATE public.async_tasks SET user_cancelled = true")) {
          return row(
            `{"id":"${TASK_ID}","request_id":"01960000-0000-7000-8000-00000000b699","charge_id":null,"organization_id":"${ORG_ID}","api_key_id":"${KEY_ID}","model_public_id":"batch-model","operation":"batches","status":"CANCELLED","user_cancelled":true,"failure_category":"USER_CANCELLED","refund_eligibility":"DENIED_USER_CANCELLED","refund_tx_id":null,"result_json":{},"created_at":"${TS_ISO}","updated_at":"${TS_ISO}","completed_at":"${TS_ISO}"}`,
          );
        }
        if (q.includes("FROM public.channels c JOIN public.channel_keys k")) {
          return [
            {
              provider_preset: tc.preset,
              base_url: "http://127.0.0.1:19999",
              routing_policy: tc.policy,
              encrypted_secret: encrypted,
            },
          ];
        }
        return [];
      });
      const apps = createConsoleApps({
        config: makeConfig(),
        db,
        quotaGuard: createMemoryQuotaGuard(),
        upstreamFetch: mockFetch((url, init) => {
          capturedUrl = url;
          capturedHeaders = new Headers(init?.headers);
          return new Response('{"status":"cancelled"}', { status: 200 });
        }),
      });
      const res = await sendReq(
        apps.clientApp,
        "client",
        "POST",
        `/api/v1/orgs/${ORG_ID}/async-tasks/task_${TASK_ID}/cancel`,
      );
      expect(res.status, tc.name).toBe(200);
      expect(capturedUrl, tc.name).toContain(`/batches/${tc.taskId}/cancel`);
      tc.check(capturedHeaders, new URL(capturedUrl));
      await apps.close();
    }
  });

  test("symptom 2: playground rejects vendor-prefixed Gemini model IDs (google/gemini-2.5-pro) and omits X-Forwarded-For", async () => {
    expect(
      normalizeAllowedPlaygroundPath(publicInferencePath("gemini", "google/gemini-2.5-pro", true)),
    ).toBe("/v1beta/models/google%2Fgemini-2.5-pro:streamGenerateContent?alt=sse");
    expect(
      normalizeAllowedPlaygroundPath("/v1beta/models/google%2fgemini-2.5-pro:generateContent"),
    ).toBe("/v1beta/models/google%2fgemini-2.5-pro:generateContent");
    expect(
      normalizeAllowedPlaygroundPath(
        publicInferencePath("gemini", "google/gemini-2.5-pro:thinking", false),
      ),
    ).toBe("/v1beta/models/google%2Fgemini-2.5-pro%3Athinking:generateContent");

    for (const badPath of [
      "/v1beta/models/%2Fgemini-2.5-pro:generateContent",
      "/v1beta/models/google%2F:generateContent",
      "/v1beta/models/google%2F%2Fgemini-2.5-pro:generateContent",
      "/v1beta/models/google%2F..%2Fmetrics:generateContent",
      "/v1beta/models/google%2F.%2Fgemini-2.5-pro:generateContent",
      "/v1beta/models/google%2f%2e%2e%2fmetrics:generateContent",
      "/v1beta/models/google%5cgemini:generateContent",
    ]) {
      expect(isAllowedPlaygroundPath(badPath), badPath).toBe(false);
    }

    let forwardedUrl = "";
    let forwardedHeaders: Record<string, string> = {};
    const db = createMockSql((q, vals) => {
      const auth = authRows(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.api_keys k JOIN public.organizations o")) {
        return [
          {
            id: KEY_ID,
            enabled: true,
            allowed_ip_cidrs: ["203.0.113.0/24"],
            org_allowed_ip_cidrs: [],
          },
        ];
      }
      return [];
    });
    const apps = createConsoleApps({
      config: makeConfig(),
      db,
      quotaGuard: createMemoryQuotaGuard(),
      playgroundFetch: mockFetch((url, init) => {
        forwardedUrl = url;
        forwardedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
        return new Response('{"candidates":[]}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    });
    const res = await apps.clientApp.fetch(
      new Request(`http://localhost/api/v1/orgs/${ORG_ID}/playground/proxy`, {
        method: "POST",
        headers: reqHeaders("client"),
        body: JSON.stringify({
          protocol: "gemini",
          model: "google/gemini-2.5-pro",
          stream: true,
          api_key: "sk_live_vendor_gemini_test",
          body: { contents: [{ role: "user", parts: [{ text: "hello" }] }] },
        }),
      }),
      { peerIp: "203.0.113.42" },
    );
    expect(res.status).toBe(200);
    expect(forwardedUrl).toBe(
      "http://127.0.0.1:8080/v1beta/models/google%2Fgemini-2.5-pro:streamGenerateContent?alt=sse",
    );
    expect(forwardedHeaders["x-forwarded-for"]).toBe("203.0.113.42");
    expect(forwardedHeaders["x-goog-api-key"]).toBe("sk_live_vendor_gemini_test");
    await apps.close();
  });

  test("symptom 3: payment webhook allows unbounded body, /plans skips currency normalization, redeem/refund/grant omit org audit logs, and cancel skips Stripe delete", async () => {
    const auditLogs: { action: string; orgId: unknown }[] = [];
    const stripeDeletes: { url: string; auth: string | null }[] = [];
    let observedPlanCurrency: unknown = null;

    const fakeStripe: PaymentAdapter = {
      provider: "stripe",
      ackResponse: { status: 200, contentType: "application/json", body: '{"received":true}' },
      createCheckout: async () => ({ externalId: "cs_1", checkoutUrl: "https://x", raw: {} }),
      verifyWebhook: async () => null,
      refund: async () => ({ externalRefundId: "re_1", status: "SUCCEEDED" }),
      getInvoiceUrl: async () => null,
    };

    const rowsByFragment: [string, unknown[]][] = [
      [
        "SELECT id, external_subscription_id FROM public.subscriptions",
        row(`{"id":"${SUB_ID}","external_subscription_id":"sub_stripe_client_1"}`),
      ],
      [
        "SELECT id, organization_id, status, external_subscription_id",
        row(
          `{"id":"${SUB_ID}","organization_id":"${ORG_ID}","status":"ACTIVE","external_subscription_id":"sub_stripe_admin_2"}`,
        ),
      ],
      [
        "FROM public.subscriptions WHERE id =",
        row(
          `{"id":"${SUB_ID}","organization_id":"${ORG_ID}","currency":"USD","status":"ACTIVE","remaining_atoms":"100"}`,
        ),
      ],
      [
        "FROM public.wallets",
        row(
          `{"organization_id":"${ORG_ID}","currency":"USD","cash_atoms":"1000","balance_version":"2","frozen_debt":false,"hydrated_as_of_ms":"${Date.now()}","grant_atoms":"500","sub_atoms":"0","next_expiry_ms":"0"}`,
        ),
      ],
      [
        "FROM public.payment_orders",
        row(
          `{"id":"${ORDER_ID}","organization_id":"${ORG_ID}","kind":"TOPUP","plan_id":null,"provider":"stripe","external_id":"pi_1","fiat_currency":"USD","fiat_amount_cents":1000,"credit_currency":"USD","credit_atoms":"10000000000","bonus_atoms":"0","refunded_fiat_cents":0,"refunded_credit_atoms":"0","status":"PAID","paid_at":"${TS_ISO}","referrer_org_ids":[]}`,
        ),
      ],
      [
        "FROM public.payment_refunds WHERE",
        row(
          `{"id":"01960000-0000-7000-8000-00000000b711","payment_order_id":"${ORDER_ID}","external_refund_id":"re_existing","kind":"REFUND","status":"SUCCEEDED","fiat_cents":500,"credit_atoms":"5000000000","bonus_clawback_atoms":"0","referral_clawback_atoms":"0"}`,
        ),
      ],
      [
        "FROM public.redeem_codes WHERE code_hash =",
        row(
          `{"id":"${CODE_ID}","code_prefix":"PROMO1","currency":"USD","grant_atoms":"500000000","expired":false,"expires_at":null,"max_uses":10,"used_count":0}`,
        ),
      ],
      ["UPDATE public.redeem_codes SET used_count", [{ used_count: 1 }]],
      ["SELECT disabled FROM public.organizations", [{ disabled: false }]],
      [
        "INSERT INTO public.redeem_codes",
        row(
          `{"id":"${CODE_ID}","code_prefix":"ADMINP","currency":"USD","grant_atoms":"1000000","expires_at":null,"max_uses":5,"used_count":0,"created_at":"${TS_ISO}"}`,
        ),
      ],
      ["SELECT settlement_currency", [{ settlement_currency: "USD" }]],
      ["INSERT INTO public.wallet_grants", [{ id: GRANT_ID }]],
      [
        "INSERT INTO public.wallet_transactions",
        row(`{"id":"01960000-0000-7000-8000-00000000b722","balance_version":"2"}`),
      ],
      ["UPDATE public.wallets SET", [{ balance_version: "2" }]],
      ["INSERT INTO public.redeem_code_claims", [{ claimed_at: TS_ISO }]],
    ];
    const db = createMockSql((q, vals) => {
      const auth = authRows(q, vals);
      if (auth) return auth;
      if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
        auditLogs.push({ action: String(vals[3]), orgId: vals[2] });
        return [];
      }
      if (q.includes("FROM public.plans WHERE enabled = true")) {
        observedPlanCurrency = vals[1];
        return [];
      }
      for (const [needle, rows] of rowsByFragment) {
        if (q.includes(needle)) return rows;
      }
      return [];
    });

    const apps = createConsoleApps({
      config: makeConfig({
        STRIPE_SECRET_KEY: "sk_test_cancel_key",
        STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
        STRIPE_API_BASE_URL: "http://127.0.0.1:19999",
      }),
      db,
      quotaGuard: createMemoryQuotaGuard(),
      paymentAdapters: { stripe: fakeStripe },
      upstreamFetch: mockFetch((url, init) => {
        stripeDeletes.push({ url, auth: new Headers(init?.headers).get("authorization") });
        return new Response('{"id":"sub_deleted","status":"canceled"}', { status: 200 });
      }),
    });

    const postWh = (body: BodyInit) =>
      apps.clientApp.request("/api/v1/webhooks/payments/stripe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
    expect((await postWh(new Uint8Array(1024 * 1024 + 64))).status).toBe(413);
    expect((await postWh('{"ok":true}')).status).toBe(200);
    expect((await apps.clientApp.request("/api/v1/plans?currency=%20usd%20")).status).toBe(200);
    expect(observedPlanCurrency).toBe("USD");

    const calls: [ReqApp, "client" | "admin", string, unknown, number][] = [
      [
        apps.adminApp,
        "admin",
        "/admin/v1/redeem-codes",
        { code: "ADMINPROMO1234", currency: "USD", grant_atoms: "1000000", max_uses: 5 },
        201,
      ],
      [apps.clientApp, "client", `/api/v1/orgs/${ORG_ID}/redeem`, { code: "PROMO123456" }, 200],
      [
        apps.adminApp,
        "admin",
        `/admin/v1/orgs/${ORG_ID}/wallet/grant`,
        { amount_atoms: "500000000", reason: "promo", idempotency_key: "admin-grant-idem-1" },
        200,
      ],
      [
        apps.adminApp,
        "admin",
        `/admin/v1/orders/${ORDER_ID}/refund`,
        { fiat_cents: 500, reason: "requested", idempotency_key: "order-refund-idem-1" },
        200,
      ],
      [
        apps.clientApp,
        "client",
        `/api/v1/orgs/${ORG_ID}/subscription/cancel`,
        { reason: "done" },
        200,
      ],
      [apps.adminApp, "admin", `/admin/v1/subscriptions/${SUB_ID}/cancel`, { reason: "ops" }, 200],
    ];
    for (const [app, aud, path, body, expected] of calls) {
      expect((await sendReq(app, aud, "POST", path, body)).status, path).toBe(expected);
    }

    expect(auditLogs.find((a) => a.action === "redeem_code.create")?.orgId).toBeNull();
    for (const action of [
      "redeem_code.claim",
      "wallet.admin_grant",
      "order.refund",
      "subscription.cancel",
      "subscription.admin_cancel",
    ]) {
      expect(auditLogs.find((a) => a.action === action)?.orgId, action).toBe(ORG_ID);
    }
    expect(stripeDeletes).toEqual([
      {
        url: "http://127.0.0.1:19999/v1/subscriptions/sub_stripe_client_1",
        auth: "Bearer sk_test_cancel_key",
      },
      {
        url: "http://127.0.0.1:19999/v1/subscriptions/sub_stripe_admin_2",
        auth: "Bearer sk_test_cancel_key",
      },
    ]);
    await apps.close();
  });

  test("symptom 4: analytics zeros missing FX into negative gross margin, sums mixed currencies in breakdown, and caps action-items counts at 50", async () => {
    const db = createMockSql((q, vals) => {
      const auth = authRows(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.currencies")) {
        return [
          { code: "USD", decimals: 9 },
          { code: "POINTS", decimals: 6 },
          { code: "JPY", decimals: 6 },
        ];
      }
      if (q.includes("FROM public.platform_settings")) {
        return [
          { key: "points_per_usd", value: "1000" },
          { key: "reporting_base_currency", value: "USD" },
        ];
      }
      if (q.includes("FROM public.usage_daily_rollups r") && q.includes("ORDER BY r.day ASC")) {
        return [
          rollup("2026-12-23", ORG_ID, MODEL_ID, "gpt-4o", "USD", "5", "1000000000", "400000000"),
          rollup(
            "2026-12-23",
            "01960000-0000-7000-8000-00000000b102",
            MODEL_ID,
            "gpt-4o",
            "POINTS",
            "3",
            "1000000000",
            "200000000",
          ),
          rollup(
            "2026-12-24",
            "01960000-0000-7000-8000-00000000b103",
            "01960000-0000-7000-8000-00000000b402",
            "claude-sonnet",
            "JPY",
            "2",
            "50000000",
            "300000000",
          ),
        ];
      }
      if (q.includes("FROM public.usage_monitor_findings f")) {
        return [findingRow("OPEN", { total_count: 73 })];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const tsBody = (await (
      await sendReq(
        apps.adminApp,
        "admin",
        "GET",
        "/admin/v1/analytics/timeseries?from=2026-12-23&to=2026-12-24&group_by=model",
      )
    ).json()) as {
      unconverted_currencies: string[];
      timeseries: Record<string, unknown>[];
      breakdown: Record<string, unknown>[];
      totals: Record<string, unknown>;
    };
    expect(tsBody.unconverted_currencies).toEqual(["JPY"]);
    expect(tsBody.totals).toMatchObject({
      net_revenue_reporting_atoms: "2000000000",
      supplier_cost_reporting_atoms: "900000000",
      gross_margin_reporting_atoms: "1400000000",
      unconverted_currencies: ["JPY"],
    });
    expect(tsBody.timeseries.find((p) => p.day === "2026-12-24")).toMatchObject({
      unconverted_currencies: ["JPY"],
      gross_margin_reporting_atoms: "0",
    });
    expect(tsBody.breakdown.find((b) => b.label === "gpt-4o")).toMatchObject({
      currency: null,
      customer_cost_atoms: null,
      refunded_atoms: null,
      net_revenue_atoms: null,
      subsidy_atoms: null,
      net_revenue_reporting_atoms: "2000000000",
      gross_margin_reporting_atoms: "1400000000",
    });
    expect(tsBody.breakdown.find((b) => b.label === "claude-sonnet")).toMatchObject({
      currency: "JPY",
      customer_cost_atoms: "50000000",
      unconverted_currencies: ["JPY"],
      gross_margin_reporting_atoms: "0",
    });

    const actionBody = (await (
      await sendReq(apps.adminApp, "admin", "GET", "/admin/v1/overview/action-items")
    ).json()) as {
      total_count: number;
      counts: { open_usage_monitor_findings: number };
      open_usage_monitor_findings: Record<string, unknown>[];
    };
    expect(actionBody.counts.open_usage_monitor_findings).toBe(73);
    expect(actionBody.total_count).toBe(73);
    expect(actionBody.open_usage_monitor_findings[0]).not.toHaveProperty("total_count");
    await apps.close();
  });

  test("symptom 5: date bounds, MEMBER usage summary, dashboard raw-log cap, /endpoints 60s cache, settings points_per_usd, monitor ack, and alerts cap + rate limit", async () => {
    let memberSql = "";
    let rawLogStart: unknown = null;
    let latencyQueries = 0;
    let ackSql = "";
    let alertCount = 50;
    let role: "OWNER" | "MEMBER" = "MEMBER";

    const db = createMockSql((q, vals) => {
      const auth = authRows(q, vals, role);
      if (auth) return auth;
      if (q.includes("FROM public.usage_charges") && q.includes("AND member_user_id =")) {
        memberSql = q;
        return row(
          `{"day":"2026-12-23","organization_id":"${ORG_ID}","api_key_id":"${KEY_ID}","model_id":"${MODEL_ID}","customer_currency":"USD","request_count":"4","error_count":"1","input_tokens":"400","output_tokens":"100","cache_read_tokens":"0","reasoning_tokens":"0","customer_cost_atoms":"8000","refunded_atoms":"1000"}`,
        );
      }
      if (q.includes("AS gateway_rejected_count")) {
        rawLogStart = vals[0];
        return [{ gateway_rejected_count: "2" }];
      }
      if (q.includes("FROM public.models WHERE public_id =")) {
        return row(
          `{"id":"${MODEL_ID}","public_id":"google/gemini-2.5-pro","display_name":"Gemini 2.5 Pro","provider_family":"google","capabilities":["chat"],"allowed_operations":["chat"],"context_window":1000000,"max_output_tokens":65536}`,
        );
      }
      if (q.includes("FROM public.model_routes mr")) {
        return row(
          `{"route_id":"01960000-0000-7000-8000-00000000bd01","channel_id":"${CHANNEL_ID}","channel_name":"Vertex Primary","provider_preset":"vertex","routing_policy":{"zdr":true,"region":"us-central1"},"operations":["chat"]}`,
        );
      }
      if (q.includes("avg(uc.latency_ms)::text AS avg_latency_ms")) {
        latencyQueries += 1;
        return [{ channel_id: CHANNEL_ID, avg_latency_ms: "245.678", avg_ttft_ms: "42.345" }];
      }
      if (q.includes("SELECT code FROM public.currencies WHERE code = 'POINTS'")) return [];
      if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.fx_rate_versions WHERE base_currency =")) {
        return vals.includes("POINTS")
          ? [{ rate_numerator: "1000", rate_denominator: "3", effective_from: TS_ISO }]
          : [];
      }
      if (q.startsWith("UPDATE public.usage_monitor_findings SET status = 'ACKNOWLEDGED'")) {
        ackSql = q;
        return [findingRow("ACKNOWLEDGED")];
      }
      if (q.includes("SELECT count(*)::text AS total FROM public.alert_rules")) {
        return [{ total: String(alertCount) }];
      }
      if (q.includes("SELECT id, kind, webhook_url FROM public.alert_rules")) {
        return [
          { id: RULE_ID, kind: "LOW_BALANCE", webhook_url: "https://hooks.example.com/alerts" },
        ];
      }
      return [];
    });

    const apps = createConsoleApps({
      config: makeConfig(),
      db,
      quotaGuard: createMemoryQuotaGuard(),
      authRateLimiter: createAuthRateLimiter({ ipMaxAttempts: 100, ipWindowSec: 60 }),
      upstreamFetch: mockFetch(() => new Response("ok", { status: 200 })),
    });

    const statusChecks: [ReqApp, "client" | "admin", string, number][] = [
      [
        apps.clientApp,
        "client",
        `/api/v1/orgs/${ORG_ID}/usage/summary?from=2026-01-01&to=2026-12-31`,
        400,
      ],
      [
        apps.clientApp,
        "client",
        `/api/v1/orgs/${ORG_ID}/request-logs?from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z`,
        400,
      ],
      [apps.adminApp, "admin", "/admin/v1/dashboard/overview?from=2025-01-01&to=2026-12-31", 400],
      [apps.adminApp, "admin", "/admin/v1/dashboard/overview?from=2026-01-01&to=2026-12-31", 200],
    ];
    for (const [app, aud, path, expected] of statusChecks) {
      expect((await sendReq(app, aud, "GET", path)).status, path).toBe(expected);
    }
    expect(Date.parse("2027-01-01T00:00:00.000Z") - Date.parse(String(rawLogStart))).toBe(
      93 * 86_400_000,
    );

    const memberRes = await sendReq(
      apps.clientApp,
      "client",
      "GET",
      `/api/v1/orgs/${ORG_ID}/usage/summary?from=2026-12-20&to=2026-12-24`,
    );
    expect(memberRes.status).toBe(200);
    expect(memberSql).toContain("FROM public.usage_charges");
    expect(memberSql).toContain("AND member_user_id =");
    expect(((await memberRes.json()) as { totals: Record<string, string> }).totals).toMatchObject({
      request_count: "4",
      net_cost_atoms: "7000",
    });

    const ep1 = (await (
      await apps.clientApp.request("/api/v1/models/google/gemini-2.5-pro/endpoints")
    ).json()) as { endpoints: Record<string, unknown>[] };
    const ep2 = (await (
      await apps.clientApp.request("/api/v1/models/google/gemini-2.5-pro/endpoints")
    ).json()) as { endpoints: Record<string, unknown>[] };
    expect(ep1.endpoints[0]).toMatchObject({ latency_ms: 245.68, ttft_ms: 42.35 });
    expect(ep2.endpoints[0]).toMatchObject({ latency_ms: 245.68, ttft_ms: 42.35 });
    expect(latencyQueries).toBe(1);

    const settingsBody = (await (
      await sendReq(apps.adminApp, "admin", "GET", "/admin/v1/settings")
    ).json()) as { settings: { points_per_usd: number } };
    expect(Number.isInteger(settingsBody.settings.points_per_usd)).toBe(true);
    expect(settingsBody.settings.points_per_usd).toBe(333);

    const missingPoints = await sendReq(apps.adminApp, "admin", "PATCH", "/admin/v1/settings", {
      points_per_usd: 1500,
    });
    expect(missingPoints.status).toBe(404);
    expect(((await missingPoints.json()) as { error: { code: string } }).error.code).toBe(
      "currency_not_found",
    );

    const ackRes = await sendReq(
      apps.adminApp,
      "admin",
      "PATCH",
      `/admin/v1/usage-monitor/findings/${FINDING_ID}`,
      { status: "ACKNOWLEDGED" },
    );
    expect(ackRes.status).toBe(200);
    expect(ackSql).toContain("resolved_by_user_id = NULL, resolved_at = NULL");

    role = "OWNER";
    const capped = await sendReq(
      apps.clientApp,
      "client",
      "POST",
      `/api/v1/orgs/${ORG_ID}/alerts`,
      {
        kind: "LOW_BALANCE",
        threshold_atoms: "1000",
        notify_email: "ops@example.com",
      },
    );
    expect(capped.status).toBe(400);
    expect(((await capped.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
    alertCount = 1;

    let limitedStatus = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 12; i++) {
      const testRes = await apps.clientApp.fetch(
        new Request(`http://localhost/api/v1/orgs/${ORG_ID}/alerts/${RULE_ID}/test`, {
          method: "POST",
          headers: reqHeaders("client", false),
        }),
        { peerIp: "198.51.100.77" },
      );
      if (testRes.status === 429) {
        limitedStatus = testRes.status;
        retryAfter = testRes.headers.get("retry-after");
        break;
      }
      expect(testRes.status).toBe(200);
    }
    expect(limitedStatus).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    await apps.close();
  });
});
