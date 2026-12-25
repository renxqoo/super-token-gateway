import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { createConsoleApps } from "../app.ts";
import { loadConsoleConfig } from "../config.ts";
import { queryChannelHealthTimeseries } from "../routes/admin-channel-health-metrics.ts";
import { queryChannelHealthSummary } from "../routes/admin-channel-health-sla.ts";
import {
  createMockSql,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
  TEST_ENCRYPTION_KEYS,
  TEST_KEY_PEPPER,
} from "./mock-sql.ts";

const USER_ADMIN = "01960000-0000-7000-8000-000000008202";
const MODEL_ID = "01960000-0000-7000-8000-000000008401";
const CHANNEL_ID = "01960000-0000-7000-8000-000000008501";
const TS_MS = "2026-12-24T12:00:00.123Z";

const makeTestConfig = () =>
  loadConsoleConfig({
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    KEY_PEPPER: TEST_KEY_PEPPER,
    ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
    CLIENT_ORIGIN: TEST_CLIENT_ORIGIN,
    ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
    INSECURE_LOCAL_DEV: "true",
    GATEWAY_BASE_URL: "http://127.0.0.1:8080",
    ALLOW_PRIVATE_UPSTREAM: "true",
  });

describe("v6 deep review channel health regressions", () => {
  test("symptom: channel-health double-counts errors present in both usage_charges and inference_request_logs, and test mode chat_minimal ignores chat probe", async () => {
    const dedupSqls: string[] = [];
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_ADMIN,
            email: "admin@example.com",
            audience: "admin",
          }),
        ];
      }
      if (q.includes("FROM public.channels") && q.includes("auto_disabled_reason"))
        return [
          {
            id: CHANNEL_ID,
            name: "Primary OpenAI",
            provider_preset: "openai",
            base_url: "https://api.openai.com",
            routing_policy: {},
            enabled: true,
            auto_disabled_reason: null,
            soft_budget_usd_atoms: null,
            soft_budget_currency: "USD",
            soft_budget_window: null,
            upstream_balance_snapshot: null,
            priority: 10,
            weight: 100,
          },
        ];
      if (q.includes("WITH window_log_fails AS MATERIALIZED")) {
        dedupSqls.push(q);
        return [
          {
            channel_aggs: [
              {
                channel_id: CHANNEL_ID,
                request_count: "10",
                settled_count: "8",
                error_count: "2",
                unlogged_error_count: "0",
                avg_latency_ms: "100",
                p50_latency_ms: "90",
                p95_latency_ms: "150",
                p99_latency_ms: "160",
                avg_ttft_ms: "20",
                p50_ttft_ms: "18",
                p95_ttft_ms: "30",
                input_tokens: "1000",
                cache_read_tokens: "0",
                supplier_cost_usd_atoms: "5000",
              },
            ],
            route_aggs: [
              {
                channel_id: CHANNEL_ID,
                model_id: MODEL_ID,
                request_count: "10",
                settled_count: "8",
                error_count: "2",
                unlogged_error_count: "0",
                p50_ttft_ms: "18",
                p95_ttft_ms: "30",
                p99_latency_ms: "160",
                input_tokens: "1000",
                cache_read_tokens: "0",
              },
            ],
            charge_slots: [
              {
                channel_id: CHANNEL_ID,
                model_id: MODEL_ID,
                slot_idx: 29,
                settled_count: "8",
                error_count: "0",
                error_code: null,
              },
            ],
            subsidy_aggs: [],
            log_fails: [
              {
                channel_id: CHANNEL_ID,
                model_public_id: "gpt-4o",
                slot_idx: 29,
                http_status: 502,
                retry_kind: "upstream_5xx",
                error_code: "upstream_502",
                is_failover: false,
                attempt_count: 1,
              },
              {
                channel_id: CHANNEL_ID,
                model_public_id: "gpt-4o",
                slot_idx: 29,
                http_status: 429,
                retry_kind: "rate_limit",
                error_code: "rate_limit",
                is_failover: false,
                attempt_count: 1,
              },
            ],
          },
        ];
      }
      if (q.includes("WITH logged_failures AS MATERIALIZED")) {
        dedupSqls.push(q);
        return [
          {
            bucket: TS_MS,
            request_count: "10",
            settled_count: "8",
            error_count: "2",
            unlogged_error_count: "0",
            unlogged_429_count: "0",
            avg_latency_ms: "100",
            p50_latency_ms: "90",
            p95_latency_ms: "150",
            p99_latency_ms: "160",
            avg_ttft_ms: "20",
            p50_ttft_ms: "18",
            p95_ttft_ms: "30",
            input_tokens: "1000",
            cache_read_tokens: "0",
            supplier_cost_usd_atoms: "5000",
          },
        ];
      }
      if (q.includes("FROM public.inference_request_logs l") && q.includes("GROUP BY 1"))
        return [{ bucket: TS_MS, channel_failures: "2", rate_limited_429: "1" }];
      if (q.includes("FROM public.model_routes WHERE channel_id ="))
        return [{ upstream_model_id: "gpt-4o-mini" }];
      return [];
    });

    const summary = await queryChannelHealthSummary(db, { window: "1h" });
    expect(summary.items[0]?.complete_deliveries).toBe(8);
    expect(summary.items[0]?.channel_failures_total).toBe(2);
    expect(summary.items[0]?.attempts_total).toBe(10);

    const series = await queryChannelHealthTimeseries(db, { window: "1h", bucket: "hour" });
    expect(series.items[0]?.channel_failures_total).toBe(2);
    expect(series.items[0]?.attempts_total).toBe(10);
    expect(dedupSqls.length).toBe(2);

    let probedRequest: { url: string; method: string; body: string } | null = null;
    const apps = createConsoleApps({
      config: makeTestConfig(),
      db,
      quotaGuard: createMemoryQuotaGuard(),
      upstreamFetch: Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          probedRequest = {
            url: String(input),
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? init.body : "",
          };
          return new Response(JSON.stringify({ id: "cmpl-1", object: "chat.completion" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
        { preconnect: fetch.preconnect },
      ),
    });
    const chatProbeRes = await apps.adminApp.request(`/admin/v1/channels/${CHANNEL_ID}/test`, {
      method: "POST",
      headers: {
        cookie: "stg_admin_session=tok",
        origin: TEST_ADMIN_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode: "chat_minimal", secret: "sk-test-probe" }),
    });
    expect(chatProbeRes.status).toBe(200);
    expect(((await chatProbeRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(probedRequest).not.toBeNull();
    expect(probedRequest!.method).toBe("POST");
    expect(probedRequest!.url).toContain("/chat/completions");
    expect(JSON.parse(probedRequest!.body)).toEqual({
      model: "gpt-4o-mini",
      max_tokens: 1,
      messages: [{ role: "user", content: "ping" }],
    });
    await apps.close();
  });
});
