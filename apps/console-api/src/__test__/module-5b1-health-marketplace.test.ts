import { describe, expect, test } from "bun:test";
import { perMillionRateToAtomRational } from "@gateway/kernel";
import { VertexTokens } from "@gateway/runtime";
import { runMinimalChatProbe } from "../lib/channel-probe.ts";
import { queryChannelHealthTimeseries } from "../routes/admin-channel-health-metrics.ts";
import { queryChannelHealthSummary } from "../routes/admin-channel-health-sla.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
} from "./mock-sql.ts";

const USER_ADMIN = "01960000-0000-7000-8000-00000000c101";
const MODEL_ID = "01960000-0000-7000-8000-00000000c301";
const MODEL_2_ID = "01960000-0000-7000-8000-00000000c302";
const CHANNEL_ID = "01960000-0000-7000-8000-00000000c401";
const ROUTE_ID = "01960000-0000-7000-8000-00000000c402";
const PV_1_ID = "01960000-0000-7000-8000-00000000c501";
const PV_2_ID = "01960000-0000-7000-8000-00000000c502";
const FX_ID = "01960000-0000-7000-8000-00000000c701";
const TS_ISO = "2026-12-24T12:00:00.000Z";

function adminReq(
  app: { request(path: string, init?: RequestInit): Response | Promise<Response> },
  method: string,
  path: string,
  body?: unknown,
) {
  return app.request(path, {
    method,
    headers: {
      cookie: "stg_admin_session=tok",
      origin: TEST_ADMIN_ORIGIN,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const makeCurrencyRow = (code: string, name: string, symbol: string) => ({
  code,
  name,
  symbol,
  decimals: 9,
  minor_digits: 2,
  kind: "FIAT",
  settlement_enabled: true,
  fiat_payment_enabled: true,
  created_at: TS_ISO,
});

const makeModRow = (
  id: string,
  name: string,
  priority: number,
  match: Record<string, unknown>,
) => ({
  id,
  name,
  layer: "PRODUCT",
  kind: "MULTIPLIER",
  stacking: "MULTIPLY",
  priority,
  time_windows: [{ timezone: "UTC", start_minute: 0, end_minute: 1440 }],
  match,
  multiplier_numerator: "1",
  multiplier_denominator: "2",
});

describe("Module 5B-1: channel probe auth/redaction, unified SLA CTE, timeseries, and marketplace", () => {
  test("runMinimalChatProbe signs AWS SigV4 / GCP Vertex and redacts query secrets from error messages", async () => {
    const vertexTokens = new VertexTokens();
    let awsAuthHeader = "";
    const awsRes = await runMinimalChatProbe({
      providerPreset: "bedrock",
      baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
      routingPolicy: {},
      secret: JSON.stringify({
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region: "us-east-1",
      }),
      upstreamModel: "anthropic.claude-3-5-sonnet",
      vertexTokens,
      allowPrivateUpstream: true,
      privateUpstreamCidrs: [],
      fetchImpl: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          awsAuthHeader = new Headers(init?.headers).get("authorization") ?? "";
          return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
        },
        { preconnect: fetch.preconnect },
      ),
    });
    expect(awsRes.ok).toBe(true);
    expect(awsAuthHeader).toContain("AWS4-HMAC-SHA256");

    let vertexAuthHeader = "";
    const vertexRes = await runMinimalChatProbe({
      providerPreset: "vertex",
      baseUrl:
        "https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google",
      routingPolicy: {},
      secret: JSON.stringify({
        access_token: "ya29.test-vertex-token",
        expires_at: "2099-01-01T00:00:00.000Z",
      }),
      upstreamModel: "gemini-2.5-flash",
      vertexTokens,
      allowPrivateUpstream: true,
      privateUpstreamCidrs: [],
      fetchImpl: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          vertexAuthHeader = new Headers(init?.headers).get("authorization") ?? "";
          return new Response(JSON.stringify({ candidates: [] }), { status: 200 });
        },
        { preconnect: fetch.preconnect },
      ),
    });
    expect(vertexRes.ok).toBe(true);
    expect(vertexAuthHeader).toBe("Bearer ya29.test-vertex-token");

    const secretKey = "AIzaSySuperSecretGeminiKey999";
    const geminiFail = await runMinimalChatProbe({
      providerPreset: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      routingPolicy: {},
      secret: secretKey,
      upstreamModel: "gemini-2.5-flash",
      vertexTokens,
      allowPrivateUpstream: true,
      privateUpstreamCidrs: [],
      fetchImpl: Object.assign(
        async (url: string | URL | Request) =>
          new Response(
            JSON.stringify({
              error: {
                message: `Request to ${String(url)}?key=${secretKey} failed for ${secretKey}`,
              },
            }),
            { status: 403, headers: { "content-type": "application/json" } },
          ),
        { preconnect: fetch.preconnect },
      ),
    });
    expect(geminiFail.ok).toBe(false);
    expect(geminiFail.error_message).not.toContain(secretKey);
    expect(geminiFail.error_message).toContain("key=[REDACTED]");
  });

  test("queryChannelHealthSummary uses single unified materialized CTE and includes unlogged chargeSlots 429s in routes[].rate_limited_429", async () => {
    let unifiedSlaSql = "";
    let usageChargesQueryCount = 0;

    const db = createMockSql((q) => {
      if (q.includes("FROM public.channels") && q.includes("auto_disabled_reason")) {
        return [
          {
            id: CHANNEL_ID,
            name: "Primary",
            provider_preset: "openai",
            enabled: true,
            auto_disabled_reason: null,
            soft_budget_usd_atoms: null,
            soft_budget_currency: "USD",
            soft_budget_window: null,
            upstream_balance_snapshot: null,
            priority: 100,
            weight: 100,
          },
        ];
      }
      if (q.includes("FROM public.model_routes r")) {
        return [
          {
            route_id: ROUTE_ID,
            model_id: MODEL_ID,
            model_public_id: "gpt-4o",
            upstream_model_id: "gpt-4o",
            channel_id: CHANNEL_ID,
            channel_name: "Primary",
            provider_preset: "openai",
            priority: 100,
            weight: 100,
            route_enabled: true,
            channel_enabled: true,
            model_enabled: true,
          },
        ];
      }
      if (q.includes("WITH window_log_fails AS MATERIALIZED")) {
        unifiedSlaSql = q;
        usageChargesQueryCount += 1;
        return [
          {
            channel_aggs: [
              {
                channel_id: CHANNEL_ID,
                request_count: "12",
                settled_count: "8",
                error_count: "4",
                unlogged_error_count: "3",
                avg_latency_ms: "100",
                p50_latency_ms: "90",
                p95_latency_ms: "150",
                p99_latency_ms: "180",
                avg_ttft_ms: "20",
                p50_ttft_ms: "18",
                p95_ttft_ms: "30",
                input_tokens: "1000",
                cache_read_tokens: "250",
                supplier_cost_usd_atoms: "5000",
              },
            ],
            route_aggs: [
              {
                channel_id: CHANNEL_ID,
                model_id: MODEL_ID,
                request_count: "12",
                settled_count: "8",
                error_count: "4",
                unlogged_error_count: "3",
                p50_ttft_ms: "18",
                p95_ttft_ms: "30",
                p99_latency_ms: "180",
                input_tokens: "1000",
                cache_read_tokens: "250",
              },
            ],
            charge_slots: [
              {
                channel_id: CHANNEL_ID,
                model_id: MODEL_ID,
                slot_idx: 29,
                settled_count: "8",
                error_count: "3",
                error_code: "upstream_429_rate_limit",
              },
            ],
            subsidy_aggs: [],
            log_fails: [
              {
                channel_id: CHANNEL_ID,
                model_public_id: "gpt-4o",
                slot_idx: 29,
                http_status: 429,
                retry_kind: "rate_limit",
                error_code: "rate_limit",
                is_failover: true,
                attempt_count: 1,
              },
            ],
          },
        ];
      }
      return [];
    });

    const summary = await queryChannelHealthSummary(db, { window: "1h" });
    expect(usageChargesQueryCount).toBe(1);
    expect(unifiedSlaSql).toContain("window_charges AS MATERIALIZED");
    expect(unifiedSlaSql).not.toContain("NOT EXISTS");
    expect(summary.items[0]?.rate_limited_429).toBe(4);
    expect(summary.routes[0]?.rate_limited_429).toBe(4);
    expect(summary.items[0]?.metrics).toEqual(summary.items[0]?.metrics_24h);
    expect(summary.items[0]?.metrics.request_count).toBe(12);
  });

  test("queryChannelHealthTimeseries aligns channel_failures SQL filter with classifyFailureKind", async () => {
    let failSql = "";
    const db = createMockSql((q) => {
      if (q.includes("FROM public.usage_charges uc")) {
        return [
          {
            bucket: TS_ISO,
            request_count: "10",
            settled_count: "6",
            error_count: "4",
            unlogged_error_count: "1",
            unlogged_429_count: "1",
            avg_latency_ms: "100",
            p50_latency_ms: "90",
            p95_latency_ms: "150",
            avg_ttft_ms: "20",
            p50_ttft_ms: "18",
            p95_ttft_ms: "30",
            input_tokens: "1000",
            cache_read_tokens: "0",
          },
        ];
      }
      if (q.includes("FROM public.inference_request_logs l") && q.includes("GROUP BY 1")) {
        failSql = q;
        return [{ bucket: TS_ISO, channel_failures: "3", rate_limited_429: "1" }];
      }
      return [];
    });

    const series = await queryChannelHealthTimeseries(db, { window: "1h", bucket: "minute" });
    expect(failSql).toContain("'network'");
    expect(failSql).toContain("timeout");
    expect(failSql).toContain("stream|truncat|abort");
    expect(failSql).toContain("< 400");
    expect(series.items[0]?.channel_failures_total).toBe(4);
    expect(series.items[0]?.rate_limited_429).toBe(2);
  });

  test("GET /api/v1/models uses is_dedicated=false, wildcard fallback card, default_settlement_currency, 400 currency_not_found, and model+currency+operation modifier filtering", async () => {
    let priceSql = "";
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.models m")) {
        return [
          {
            id: MODEL_ID,
            public_id: "chat-only",
            display_name: "Chat Only",
            provider_family: "openai",
            capabilities: ["chat"],
            allowed_operations: ["chat"],
            context_window: 128000,
            max_output_tokens: 8192,
            enabled: true,
            created_at: TS_ISO,
            route_count: "1",
          },
          {
            id: MODEL_2_ID,
            public_id: "wildcard-fallback-model",
            display_name: "Wildcard Model",
            provider_family: "openai",
            capabilities: ["chat"],
            allowed_operations: [],
            context_window: 128000,
            max_output_tokens: 8192,
            enabled: true,
            created_at: TS_ISO,
            route_count: "1",
          },
        ];
      }
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        priceSql = q;
        return [
          {
            id: PV_1_ID,
            model_id: MODEL_ID,
            operation: "chat",
            currency: "CNY",
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: perMillionRateToAtomRational("5.0", "CNY") },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: TS_ISO,
          },
          {
            id: PV_2_ID,
            model_id: null,
            operation: "*",
            currency: "CNY",
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: perMillionRateToAtomRational("2.0", "CNY") },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            effective_from: TS_ISO,
          },
        ];
      }
      if (q.includes("FROM public.pricing_modifiers")) {
        return [
          makeModRow("mod-match", "CNY Chat Promo", 1, {
            side: "CUSTOMER",
            currency: "CNY",
            operation: "chat",
          }),
          makeModRow("mod-wrong-currency", "USD Only Promo", 2, {
            side: "CUSTOMER",
            currency: "USD",
            operation: "chat",
          }),
          makeModRow("mod-wrong-op", "Images Only Promo", 3, {
            side: "CUSTOMER",
            currency: "CNY",
            operation: "images",
          }),
        ];
      }
      if (q.includes("WHERE settlement_enabled = true OR fiat_payment_enabled = true")) {
        return [makeCurrencyRow("CNY", "Yuan", "¥"), makeCurrencyRow("USD", "Dollar", "$")];
      }
      if (q.includes("SELECT code, decimals FROM public.currencies")) {
        return [
          { code: "CNY", decimals: 9 },
          { code: "USD", decimals: 9 },
        ];
      }
      if (q.includes("key = 'default_settlement_currency'")) return [{ value: "CNY" }];
      if (q.includes("WHERE code = ? AND settlement_enabled = true")) {
        return vals[0] === "CNY" ? [{ code: "CNY" }] : [];
      }
      if (q.includes("SELECT code FROM public.currencies WHERE code =")) {
        return vals[0] === "CNY" || vals[0] === "USD" ? [{ code: vals[0] }] : [];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const invalidCurRes = await apps.clientApp.request("/api/v1/models?currency=ZZZ");
    expect(invalidCurRes.status).toBe(400);
    expect(((await invalidCurRes.json()) as { error: { code: string } }).error.code).toBe(
      "currency_not_found",
    );

    const defaultRes = await apps.clientApp.request("/api/v1/models");
    expect(defaultRes.status).toBe(200);
    const body = (await defaultRes.json()) as {
      display_currency: string;
      items: {
        public_id: string;
        pricing: {
          customer_rates: { input?: string } | null;
          time_window_modifiers: { id: string }[];
        } | null;
      }[];
    };
    expect(priceSql).toContain("AND is_dedicated = false");
    expect(priceSql).not.toContain("NOT IN");
    expect(body.display_currency).toBe("CNY");

    const chatOnly = body.items.find((i) => i.public_id === "chat-only")!;
    expect(chatOnly.pricing?.customer_rates?.input).toBe("5");
    expect(chatOnly.pricing?.time_window_modifiers.map((m) => m.id)).toEqual(["mod-match"]);

    const wildcardModel = body.items.find((i) => i.public_id === "wildcard-fallback-model")!;
    expect(wildcardModel.pricing?.customer_rates?.input).toBe("2");
    expect(wildcardModel.pricing?.time_window_modifiers.map((m) => m.id)).toEqual(["mod-match"]);
    await apps.close();
  });

  test("currencies PATCH blocks disabling default_settlement_currency, FX cancel clears stale points_per_usd, channel keys 404s missing channel, and onboarding returns default limits", async () => {
    let deletedPointsPerUsd = false;
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_ADMIN, email: "admin@example.com", audience: "admin" }),
        ];
      }
      if (q.includes("SELECT code, kind, decimals, minor_digits FROM public.currencies")) {
        return [{ code: "USD", kind: "FIAT", decimals: 9, minor_digits: 2 }];
      }
      if (q.includes("FROM public.platform_settings WHERE key IN")) {
        return [{ key: "default_settlement_currency", value: "USD" }];
      }
      if (q.includes("FROM public.fx_rate_versions WHERE id =") && q.includes("FOR UPDATE")) {
        return [{ id: FX_ID, base_currency: "USD", quote_currency: "POINTS", cancelled_at: null }];
      }
      if (q.startsWith("UPDATE public.fx_rate_versions SET cancelled_at = now()")) {
        return [
          {
            id: FX_ID,
            base_currency: "USD",
            quote_currency: "POINTS",
            rate_numerator: "2000",
            rate_denominator: "1",
            effective_from: TS_ISO,
            effective_to: null,
            cancelled_at: TS_ISO,
            source_digest: "c".repeat(64),
            created_at: TS_ISO,
          },
        ];
      }
      if (q.includes("DELETE FROM public.platform_settings WHERE key = 'points_per_usd'")) {
        deletedPointsPerUsd = true;
        return [];
      }
      if (q.includes("SELECT id FROM public.channels WHERE id =")) return [];
      if (q.includes("SELECT id, name, provider_preset FROM public.channels WHERE id =")) {
        return [{ id: CHANNEL_ID, name: "Ch", provider_preset: "openai" }];
      }
      if (q.startsWith("INSERT INTO public.models")) {
        expect(q).toContain("default_rpm_limit");
        expect(vals[4]).toEqual(["chat"]);
        return [
          {
            id: MODEL_ID,
            public_id: vals[1],
            display_name: vals[2],
            provider_family: vals[3],
            capabilities: vals[4],
            allowed_operations: [],
            context_window: 128000,
            max_output_tokens: 8192,
            default_rpm_limit: 60,
            default_tpm_limit: "100000",
            default_max_concurrency: 10,
            enabled: true,
            created_at: TS_ISO,
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.model_routes")) {
        return [
          {
            id: ROUTE_ID,
            model_id: MODEL_ID,
            channel_id: CHANNEL_ID,
            upstream_model_id: vals[3],
            operations: [],
            request_policy: {},
            retry_policy: {},
            fallback_subsidy_policy: {},
            priority: 100,
            weight: 100,
            enabled: true,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const disableDefault = await adminReq(apps.adminApp, "PATCH", "/admin/v1/currencies/USD", {
      settlement_enabled: false,
    });
    expect(disableDefault.status).toBe(409);
    expect(((await disableDefault.json()) as { error: { code: string } }).error.code).toBe(
      "currency_in_use",
    );

    expect(
      (await adminReq(apps.adminApp, "POST", `/admin/v1/fx-rates/${FX_ID}/cancel`)).status,
    ).toBe(200);
    expect(deletedPointsPerUsd).toBe(true);

    const missingKeys = await adminReq(
      apps.adminApp,
      "GET",
      `/admin/v1/channels/${CHANNEL_ID}/keys`,
    );
    expect(missingKeys.status).toBe(404);
    expect(((await missingKeys.json()) as { error: { code: string } }).error.code).toBe(
      "channel_not_found",
    );

    const onboardRes = await adminReq(apps.adminApp, "POST", "/admin/v1/models/onboarding/apply", {
      channel_id: CHANNEL_ID,
      items: [{ upstream_model_id: "gpt-4o-mini" }],
    });
    expect(onboardRes.status).toBe(200);
    const onboardBody = (await onboardRes.json()) as {
      models: {
        capabilities: string[];
        default_rpm_limit: number | null;
        default_tpm_limit: number | null;
        default_max_concurrency: number | null;
      }[];
    };
    expect(onboardBody.models[0]?.capabilities).toEqual(["chat"]);
    expect(onboardBody.models[0]?.default_rpm_limit).toBe(60);
    expect(onboardBody.models[0]?.default_tpm_limit).toBe(100000);
    expect(onboardBody.models[0]?.default_max_concurrency).toBe(10);
    await apps.close();
  });
});
