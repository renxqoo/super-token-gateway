import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { DEFAULT_CURRENCY_DECIMALS, perMillionRateToAtomRational } from "@gateway/kernel";
import { createConsoleApps } from "../app.ts";
import { loadConsoleConfig } from "../config.ts";
import { buildAuditChanges } from "../http.ts";
import { loadCompiledConsolePricing } from "../pricing-compiler.ts";
import { simulatePricing } from "../pricing-simulator.ts";
import { queryChannelHealthTimeseries } from "../routes/admin-channel-health-metrics.ts";
import { queryChannelHealthSummary } from "../routes/admin-channel-health-sla.ts";
import { buildMarketplaceDisplayRates } from "../routes/client-marketplace.ts";
import { queryOrgMemberUsage } from "../routes/org-member-usage.ts";
import { hashApiKey, isPublicClientRoute, PUBLIC_CLIENT_ROUTES } from "../security.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
  TEST_ENCRYPTION_KEYS,
  TEST_KEY_PEPPER,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000008101";
const USER_OWNER = "01960000-0000-7000-8000-000000008201";
const USER_ADMIN = "01960000-0000-7000-8000-000000008202";
const APP_ID = "01960000-0000-7000-8000-000000008301";
const MODEL_ID = "01960000-0000-7000-8000-000000008401";
const CHANNEL_ID = "01960000-0000-7000-8000-000000008501";
const KEY_ID = "01960000-0000-7000-8000-000000008601";
const FX_ID = "01960000-0000-7000-8000-000000008701";
const ITEM_1 = "01960000-0000-7000-8000-000000008801";
const ITEM_2 = "01960000-0000-7000-8000-000000008802";
const TS_MS = "2026-12-24T12:00:00.123Z";
const TS_US = "2026-12-24T12:00:00.123456Z";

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

const jsonHeaders = (audience: "client" | "admin", withBody = true): Record<string, string> => ({
  cookie: audience === "admin" ? "stg_admin_session=tok" : "stg_client_session=tok",
  origin: audience === "admin" ? TEST_ADMIN_ORIGIN : TEST_CLIENT_ORIGIN,
  ...(withBody ? { "content-type": "application/json" } : {}),
});

const jsonReq = (
  app: { request(path: string, init?: RequestInit): Response | Promise<Response> },
  audience: "client" | "admin",
  method: string,
  path: string,
  body?: unknown,
) =>
  app.request(path, {
    method,
    headers: jsonHeaders(audience, body !== undefined),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const sessionFor = (vals: unknown[]) => {
  const audience = vals.includes("admin") ? "admin" : "client";
  return [
    makeSessionRow({
      userId: audience === "admin" ? USER_ADMIN : USER_OWNER,
      email: audience === "admin" ? "admin@example.com" : "owner@example.com",
      audience,
    }),
  ];
};

const baseOrgRow = (currency = "USD") => ({
  id: ORG_ID,
  name: "Acme",
  slug: "acme",
  kind: "TEAM" as const,
  settlement_currency: currency,
  customer_group_id: null,
  referral_code: "REF1",
  referred_by_org_id: null,
  min_balance_atoms: "0",
  max_concurrency: 50,
  allowed_ip_cidrs: [] as string[],
  enforce_ip_allowlist_on_console: false,
  allow_member_key_creation: true,
  rpm_limit: null,
  tpm_limit: null,
  disabled: false,
  created_at: TS_MS,
});

const commonAuthRows = (q: string, vals: unknown[], cidrs: string[] = []): unknown[] | null => {
  if (q.includes("FROM public.sessions s")) return sessionFor(vals);
  if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console"))
    return [{ allowed_ip_cidrs: cidrs, enforce_ip_allowlist_on_console: false }];
  if (q.includes("SELECT role, suspended FROM public.org_members"))
    return [{ role: "OWNER", suspended: false }];
  return null;
};

const fxRow = (id: string, base: string, quote: string, num: string, den: string) => ({
  id,
  base_currency: base,
  quote_currency: quote,
  rate_numerator: num,
  rate_denominator: den,
  effective_from: "2026-01-01T00:00:00.000000Z",
  effective_to: null,
});

const walletRow = (organization_id: string, currency: string, balance_version: string) => ({
  organization_id,
  currency,
  cash_atoms: "0",
  balance_version,
  frozen_debt: false,
});

const hydratedRow = (currency: string) => ({
  ...walletRow(ORG_ID, currency, "2"),
  hydrated_as_of_ms: String(Date.now()),
  grant_atoms: "0",
  sub_atoms: "0",
  next_expiry_ms: "0",
});

describe("v6 deep-review consistency, pricing, security, and pagination regressions", () => {
  test("symptom: client PATCH /orgs/:orgId commits currency switch before IP self-lockout check and admin/approval mutations run outside transaction", async () => {
    let currencyUpdateCount = 0;
    let adminOrgLockSeen = false;
    let adminCurrencyUpdatedInTx = false;
    let grantCreditInsertedInTx = false;

    const db = createMockSql((q, vals, meta) => {
      const auth = commonAuthRows(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.organizations WHERE id =") && q.includes("FOR UPDATE")) {
        if (q.includes("settlement_currency")) adminOrgLockSeen = meta.inTx;
        return [baseOrgRow("USD")];
      }
      if (q.includes("FROM public.wallets WHERE organization_id = ANY"))
        return [walletRow(Array.isArray(vals[0]) ? String(vals[0][0]) : ORG_ID, "USD", "1")];
      if (q.includes("SELECT code, settlement_enabled FROM public.currencies"))
        return [{ code: String(vals[0] ?? "CNY"), settlement_enabled: true }];
      if (q.startsWith("UPDATE public.organizations SET settlement_currency =")) {
        currencyUpdateCount += 1;
        adminCurrencyUpdatedInTx = meta.inTx;
        return [];
      }
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) return [hydratedRow("CNY")];
      if (q.includes("FROM public.organizations WHERE id = $1::uuid")) return [baseOrgRow("CNY")];
      if (q.includes("FROM public.enterprise_applications WHERE id =") && q.includes("FOR UPDATE"))
        return [
          {
            id: APP_ID,
            applicant_user_id: USER_OWNER,
            company_name: "Beta Corp",
            slug: "beta-corp",
            settlement_currency: "USD",
            legal_name: "Beta LLC",
            tax_id: null,
            billing_email: "billing@beta.com",
            status: "PENDING",
          },
        ];
      if (q.includes("INSERT INTO public.wallet_grants")) {
        grantCreditInsertedInTx = meta.inTx;
        throw new Error("transient_grant_failure");
      }
      return [];
    });

    const quotaGuard = createMemoryQuotaGuard();
    const syncedBalances: string[] = [];
    const origSync = quotaGuard.syncBalance.bind(quotaGuard);
    quotaGuard.syncBalance = async (snap) => {
      syncedBalances.push(`${snap.organizationId}:${snap.currency}`);
      return origSync(snap);
    };
    const apps = createConsoleApps({ config: makeTestConfig(), db, quotaGuard });

    const lockoutRes = await apps.clientApp.fetch(
      new Request(`http://localhost/api/v1/orgs/${ORG_ID}`, {
        method: "PATCH",
        headers: jsonHeaders("client"),
        body: JSON.stringify({
          settlement_currency: "CNY",
          allowed_ip_cidrs: ["10.0.0.0/8"],
          enforce_ip_allowlist_on_console: true,
        }),
      }),
      { peerIp: "203.0.113.50" },
    );
    expect(lockoutRes.status).toBe(400);
    expect(((await lockoutRes.json()) as { error: { code: string } }).error.code).toBe(
      "ip_allowlist_self_lockout",
    );
    expect(currencyUpdateCount).toBe(0);
    expect(syncedBalances).toEqual([]);

    const adminSwitchRes = await jsonReq(
      apps.adminApp,
      "admin",
      "PATCH",
      `/admin/v1/orgs/${ORG_ID}`,
      { settlement_currency: "CNY" },
    );
    expect(adminSwitchRes.status).toBe(200);
    expect(adminOrgLockSeen).toBe(true);
    expect(adminCurrencyUpdatedInTx).toBe(true);
    expect(syncedBalances).toEqual([`${ORG_ID}:CNY`]);

    const failedApprove = await jsonReq(
      apps.adminApp,
      "admin",
      "POST",
      `/admin/v1/enterprise-applications/${APP_ID}/approve`,
      { initial_grant_atoms: "1000000" },
    );
    expect(failedApprove.status).toBe(500);
    expect(grantCreditInsertedInTx).toBe(true);
    expect(syncedBalances).toHaveLength(1);
    await apps.close();
  });

  test("symptom: /api/v1/* lacks fail-closed auth middleware, /metrics allows missing peerIp, and buildAuditChanges treats equal objects as unequal", async () => {
    expect(PUBLIC_CLIENT_ROUTES.has("GET /api/v1/models/:publicId{.+}/endpoints")).toBe(true);
    expect(isPublicClientRoute("GET", "/api/v1/models/openai/gpt-4o/endpoints")).toBe(true);
    expect(isPublicClientRoute("POST", "/api/v1/models/openai/gpt-4o/endpoints")).toBe(false);
    expect(isPublicClientRoute("GET", "/api/v1/auth/oauth/google/start")).toBe(true);
    expect(isPublicClientRoute("GET", "/api/v1/auth/oauth/github/callback")).toBe(true);
    expect(isPublicClientRoute("POST", "/api/v1/webhooks/payments/stripe")).toBe(true);
    expect(isPublicClientRoute("GET", "/api/v1/nonexistent")).toBe(false);

    expect(
      buildAuditChanges([
        ["same", { b: 2, a: [1, { y: true, x: "ok" }] }, { a: [1, { x: "ok", y: true }], b: 2 }],
        ["diff", { a: 1 }, { a: 2 }],
      ]),
    ).toEqual({ diff: { before: { a: 1 }, after: { a: 2 } } });

    const apps = createTestConsoleApps(
      createMockSql((q, vals) => (q.includes("FROM public.sessions s") ? sessionFor(vals) : [])),
    );
    expect((await apps.clientApp.request("/api/v1/unknown-private")).status).toBe(401);
    expect(
      (
        await apps.clientApp.request("/api/v1/unknown-private", {
          headers: { cookie: "stg_client_session=tok" },
        })
      ).status,
    ).toBe(404);
    expect((await apps.clientApp.request("/api/v1/models/openai/gpt-4o/endpoints")).status).toBe(
      404,
    );
    expect((await apps.adminApp.fetch(new Request("http://localhost/metrics"))).status).toBe(401);
    expect(
      (await apps.adminApp.fetch(new Request("http://localhost/metrics"), { peerIp: "127.0.0.1" }))
        .status,
    ).toBe(200);
    await apps.close();
  });

  test("symptom: GET /api/v1/orgs ignores frozen_debt & expired subscriptions, member usage joins expired allocations, and playground bypasses allowed_ip_cidrs", async () => {
    let orgListSql = "";
    let memberUsageSql = "";
    let playgroundForwardCount = 0;
    const secretKey = "sk_live_playground_ip_guard_test_key";
    const expectedHash = hashApiKey(secretKey, TEST_KEY_PEPPER);
    let orgAllowedCidrs: string[] = ["10.20.0.0/16"];
    let keyAllowedCidrs: string[] = [];

    const db = createMockSql((q, vals) => {
      const auth = commonAuthRows(q, vals, orgAllowedCidrs);
      if (auth) return auth;
      if (q.includes("AS wallet_available_atoms")) {
        orgListSql = q;
        return [];
      }
      if (q.includes("FROM public.org_members m JOIN public.users u")) {
        memberUsageSql = q;
        return [];
      }
      if (q.includes("SELECT settlement_currency FROM public.organizations"))
        return [{ settlement_currency: "USD" }];
      if (q.includes("FROM public.api_keys k JOIN public.organizations o")) {
        expect(vals[1]).toBe(expectedHash);
        return [
          {
            id: KEY_ID,
            enabled: true,
            allowed_ip_cidrs: keyAllowedCidrs,
            org_allowed_ip_cidrs: orgAllowedCidrs,
          },
        ];
      }
      return [];
    });

    const apps = createConsoleApps({
      config: makeTestConfig(),
      db,
      quotaGuard: createMemoryQuotaGuard(),
      playgroundFetch: Object.assign(
        async () => {
          playgroundForwardCount += 1;
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
        { preconnect: fetch.preconnect },
      ),
    });

    const orgsRes = await apps.clientApp.request("/api/v1/orgs", {
      headers: { cookie: "stg_client_session=tok" },
    });
    expect(orgsRes.status).toBe(200);
    expect(orgListSql).toContain("coalesce(w.frozen_debt, false) OR coalesce(w.cash_atoms, 0) < 0");
    expect(orgListSql).toContain("AND s.period_end > now()");

    await queryOrgMemberUsage(db, {
      organizationId: ORG_ID,
      fromIso: "2026-12-01T00:00:00.000Z",
      toIso: "2026-12-24T00:00:00.000Z",
      includeBudgetSummary: false,
    });
    expect(memberUsageSql).toContain(
      "AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())",
    );

    const proxyCall = (peerIp: string) =>
      apps.clientApp.fetch(
        new Request(`http://localhost/api/v1/orgs/${ORG_ID}/playground/proxy`, {
          method: "POST",
          headers: jsonHeaders("client"),
          body: JSON.stringify({
            protocol: "chat",
            model: "gpt-4o",
            api_key: secretKey,
            body: { messages: [{ role: "user", content: "hi" }] },
          }),
        }),
        { peerIp },
      );

    const blockedByOrg = await proxyCall("198.51.100.9");
    expect(blockedByOrg.status).toBe(403);
    expect(((await blockedByOrg.json()) as { error: { code: string } }).error.code).toBe(
      "ip_not_allowed",
    );
    expect(playgroundForwardCount).toBe(0);

    orgAllowedCidrs = [];
    keyAllowedCidrs = ["10.30.0.0/24"];
    expect((await proxyCall("10.30.1.5")).status).toBe(403);
    expect(playgroundForwardCount).toBe(0);
    expect((await proxyCall("10.30.0.42")).status).toBe(200);
    expect(playgroundForwardCount).toBe(1);
    await apps.close();
  });

  test("symptom: pricing simulator omits customer channel_id and supplier attrs/request_metrics, referencedPriceRows ignores effective_from, marketplace lacks inverse/USD-pivot FX, sync/apply allows empty rates, and FX cancel leaves points_per_usd stale", async () => {
    let referencedPriceSql = "";
    const cardBase = {
      model_id: MODEL_ID,
      operation: "*",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      ceilings: {},
      version: 1,
      source_digest: "d",
    };
    const db = createMockSql((q) => {
      if (q.includes("FROM public.models"))
        return [
          {
            id: MODEL_ID,
            public_id: "sim-model",
            context_window: 128_000,
            max_output_tokens: 16_384,
          },
        ];
      if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.channels WHERE id ="))
        return [{ channel_id: CHANNEL_ID, cost_multiplier_bps: 10_000 }];
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        return [
          {
            ...cardBase,
            id: "pv-cust",
            side: "CUSTOMER",
            rates: { input_tokens: perMillionRateToAtomRational("1.00", "USD") },
            pricing_spec: {},
          },
          {
            ...cardBase,
            id: "pv-sup",
            side: "SUPPLIER",
            rates: {},
            pricing_spec: {
              matrix: [
                {
                  match: { quality: "hd" },
                  rates: { input_tokens: perMillionRateToAtomRational("0.40", "USD") },
                },
                {
                  match: { quality: "sd" },
                  rates: { input_tokens: perMillionRateToAtomRational("0.10", "USD") },
                },
              ],
            },
          },
        ];
      }
      if (q.includes("FROM public.price_versions") && q.includes("AND id IN")) {
        referencedPriceSql = q;
        return [];
      }
      if (q.includes("FROM public.pricing_modifiers")) {
        return [
          {
            id: "mod-chan-cust",
            name: "Channel Promo",
            layer: "COMMERCIAL",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            effective_from: null,
            effective_to: null,
            time_windows: [],
            match: { side: "CUSTOMER", channel_id: CHANNEL_ID },
            multiplier_numerator: "5",
            multiplier_denominator: "10",
            rate_card_price_version_id: null,
          },
        ];
      }
      return [];
    });

    await loadCompiledConsolePricing(db, "2026-06-15T12:00:00.000Z");
    expect(referencedPriceSql).toContain("AND effective_from <= ?::timestamptz");

    const sim = await simulatePricing(db, {
      model: "sim-model",
      operation: "chat",
      currency: "USD",
      channel_id: CHANNEL_ID,
      rated_at: "2026-06-15T12:00:00.000Z",
      execution_mode: "SYNC",
      attrs: { quality: "hd" },
      request_metrics: { search_calls: "2" },
      usage: { input_tokens: "1000000" },
    });
    expect(sim.customer.applied_modifiers.map((m) => m.id)).toEqual(["mod-chan-cust"]);
    expect(sim.customer.total_atoms).toBe("500000000");
    expect(sim.supplier?.matched_matrix_index).toBe(0);
    expect(sim.supplier?.total_atoms).toBe("400000000");

    const pivotDisplay = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: { input_tokens: perMillionRateToAtomRational("7.25", "CNY") },
          pricing_spec: {},
        },
      ],
      "POINTS",
      [
        fxRow("fx-usd-cny", "USD", "CNY", "725", "100"),
        fxRow("fx-usd-pts", "USD", "POINTS", "1000", "1"),
      ],
      { ...DEFAULT_CURRENCY_DECIMALS, CNY: 9, POINTS: 0 },
    );
    expect(pivotDisplay?.currency).toBe("POINTS");
    expect(pivotDisplay?.fx_applied).toBe(true);
    expect(pivotDisplay?.input).toBe("1000");

    let advisoryLockTaken = false;
    let resyncedPointsPerUsd: unknown = null;
    const adminDb = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return sessionFor(vals);
      if (q.includes("SELECT code, decimals FROM public.currencies"))
        return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.models WHERE id = ANY"))
        return [
          { id: MODEL_ID, public_id: "sync-m", context_window: 128000, max_output_tokens: 8192 },
        ];
      if (q.includes("pg_advisory_xact_lock")) {
        advisoryLockTaken = true;
        return [];
      }
      if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 1 }];
      if (q.startsWith("INSERT INTO public.price_versions"))
        return [
          {
            ...cardBase,
            id: ITEM_1,
            model_id: null,
            side: "CUSTOMER",
            rates: { input_tokens: { numerator: "1000", denominator: "1" } },
            pricing_spec: {},
            effective_from: TS_MS,
            effective_to: null,
            cancelled_at: null,
            source: "MANUAL",
            source_digest: "a".repeat(64),
            created_at: TS_MS,
          },
        ];
      if (q.includes("FROM public.fx_rate_versions WHERE id =") && q.includes("FOR UPDATE"))
        return [{ id: FX_ID, base_currency: "USD", quote_currency: "POINTS", cancelled_at: null }];
      if (q.startsWith("UPDATE public.fx_rate_versions SET cancelled_at = now()"))
        return [
          {
            ...fxRow(FX_ID, "USD", "POINTS", "2000", "1"),
            cancelled_at: TS_MS,
            source_digest: "b".repeat(64),
            created_at: TS_MS,
          },
        ];
      if (
        q.includes("base_currency = 'USD' AND quote_currency = 'POINTS' AND cancelled_at IS NULL")
      )
        return [{ rate_numerator: "1000", rate_denominator: "1" }];
      if (q.startsWith("INSERT INTO public.platform_settings")) {
        resyncedPointsPerUsd = vals[0];
        return [];
      }
      return [];
    });
    const adminApps = createTestConsoleApps(adminDb);

    expect(
      (
        await jsonReq(adminApps.adminApp, "admin", "POST", "/admin/v1/pricing/sync/apply", {
          source: "openrouter",
          entries: [{ model_id: MODEL_ID, supplier_rates_usd: {}, customer_rates_usd: {} }],
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await jsonReq(adminApps.adminApp, "admin", "POST", "/admin/v1/pricing/versions", {
          model_id: null,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: { input_tokens: { numerator: "1000", denominator: "1" } },
        })
      ).status,
    ).toBe(201);
    expect(advisoryLockTaken).toBe(true);

    expect(
      (await jsonReq(adminApps.adminApp, "admin", "POST", `/admin/v1/fx-rates/${FX_ID}/cancel`))
        .status,
    ).toBe(200);
    expect(resyncedPointsPerUsd).toBe(1000);
    await adminApps.close();
  });

  test("symptom: paginated routes truncate next_cursor timestamps to milliseconds and leak cursor_ts or scan usage_charges for API key spend", async () => {
    const seenApiKeyQueries: string[] = [];
    const pair = [ITEM_1, ITEM_2];

    const tsPair = (idKey: "id" | "request_id", tsKey: "created_at" | "started_at") =>
      pair.map((v) => ({ [idKey]: v, [tsKey]: TS_MS, cursor_ts: TS_US }));

    const db = createMockSql((q, vals) => {
      const auth = commonAuthRows(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.inference_request_logs"))
        return tsPair("request_id", "started_at");
      if (
        q.includes("FROM public.payment_orders") ||
        q.includes("FROM public.channel_health_events") ||
        q.includes("FROM public.admin_audit_logs l")
      )
        return tsPair("id", "created_at");
      if (q.includes("total_spend_atoms")) {
        seenApiKeyQueries.push(q);
        return [];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const checkCursor = async (
      surface: "client" | "admin",
      path: string,
      cursorKey: "before_started_at" | "before_created_at",
    ) => {
      const app = surface === "admin" ? apps.adminApp : apps.clientApp;
      const cookie = surface === "admin" ? "stg_admin_session=tok" : "stg_client_session=tok";
      const body = (await (await app.request(path, { headers: { cookie } })).json()) as {
        items: Record<string, unknown>[];
        next_cursor: Record<string, string> | null;
      };
      expect(body.next_cursor?.[cursorKey], path).toBe(TS_US);
      expect(body.items[0]?.cursor_ts, path).toBeUndefined();
    };

    await checkCursor("admin", "/admin/v1/request-logs?limit=1", "before_started_at");
    await checkCursor("client", `/api/v1/orgs/${ORG_ID}/request-logs?limit=1`, "before_started_at");
    await checkCursor("admin", "/admin/v1/orders?limit=1", "before_created_at");
    await checkCursor("client", `/api/v1/orgs/${ORG_ID}/orders?limit=1`, "before_created_at");
    await checkCursor("admin", "/admin/v1/channels/health/events?limit=1", "before_created_at");
    await checkCursor("client", `/api/v1/orgs/${ORG_ID}/audit-logs?limit=1`, "before_created_at");

    await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/api-keys`, {
      headers: { cookie: "stg_client_session=tok" },
    });
    await apps.adminApp.request("/admin/v1/api-keys", {
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(seenApiKeyQueries).toHaveLength(2);
    for (const sqlText of seenApiKeyQueries) {
      expect(sqlText).toContain("FROM public.usage_daily_rollups");
      expect(sqlText).toContain("window_key = 'LIFETIME'");
      expect(sqlText).not.toContain("FROM public.usage_charges");
    }
    await apps.close();
  });

  test("symptom: channel-health double-counts errors present in both usage_charges and inference_request_logs, and test mode chat_minimal ignores chat probe", async () => {
    const dedupSqls: string[] = [];
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return sessionFor(vals);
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
      if (q.includes("FROM public.usage_charges uc") && q.includes("NOT EXISTS")) {
        dedupSqls.push(q);
        if (q.includes("GROUP BY uc.channel_id, uc.model_id, slot_idx"))
          return [
            {
              channel_id: CHANNEL_ID,
              model_id: MODEL_ID,
              slot_idx: 29,
              settled_count: "8",
              error_count: "0",
              error_code: null,
            },
          ];
        return [
          {
            bucket: TS_MS,
            channel_id: CHANNEL_ID,
            model_id: MODEL_ID,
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
        ];
      }
      if (q.includes("FROM public.inference_request_logs l") && q.includes("GROUP BY 1"))
        return [{ bucket: TS_MS, channel_failures: "2", rate_limited_429: "1" }];
      if (q.includes("FROM public.inference_request_logs l")) {
        const base = {
          channel_id: CHANNEL_ID,
          model_public_id: "gpt-4o",
          slot_idx: 29,
          is_failover: false,
        };
        return [
          { ...base, http_status: 502, retry_kind: "upstream_5xx", error_code: "upstream_502" },
          { ...base, http_status: 429, retry_kind: "rate_limit", error_code: "rate_limit" },
        ];
      }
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
    expect(dedupSqls.length).toBeGreaterThanOrEqual(4);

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
    const chatProbeRes = await jsonReq(
      apps.adminApp,
      "admin",
      "POST",
      `/admin/v1/channels/${CHANNEL_ID}/test`,
      { mode: "chat_minimal", secret: "sk-test-probe" },
    );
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
