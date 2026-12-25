import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { perMillionRateToAtomRational } from "@gateway/kernel";
import { createConsoleApps } from "../app.ts";
import { loadConsoleConfig } from "../config.ts";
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

const USER_ADMIN = "01960000-0000-7000-8000-00000000b101";
const ORG_ID = "01960000-0000-7000-8000-00000000b201";
const MODEL_ID = "01960000-0000-7000-8000-00000000b301";
const CHANNEL_ID = "01960000-0000-7000-8000-00000000b401";
const ROUTE_ID = "01960000-0000-7000-8000-00000000b402";
const PV_STD_ID = "01960000-0000-7000-8000-00000000b501";
const PV_V2_ID = "01960000-0000-7000-8000-00000000b502";
const PV_DED_ID = "01960000-0000-7000-8000-00000000b503";
const MOD_ID = "01960000-0000-7000-8000-00000000b601";
const OV_ID = "01960000-0000-7000-8000-00000000b602";
const TS_ISO = "2026-12-24T12:00:00.000Z";
const FUTURE_ISO = "2099-06-01T00:00:00.000Z";

const adminSession = () => [
  makeSessionRow({ userId: USER_ADMIN, email: "admin@example.com", audience: "admin" }),
];

function adminReq(
  app: { request(path: string, init?: RequestInit): Response | Promise<Response> },
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
) {
  return app.request(path, {
    method,
    headers: {
      cookie: "stg_admin_session=tok",
      origin: TEST_ADMIN_ORIGIN,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

const makePvRow = (extra: Record<string, unknown> = {}) => ({
  id: PV_STD_ID,
  model_id: MODEL_ID,
  operation: "*",
  side: "CUSTOMER",
  currency: "USD",
  basis: "PROVIDER_USAGE",
  rates: { input_tokens: perMillionRateToAtomRational("1.00", "USD") },
  ceilings: {},
  pricing_spec: {},
  version: 1,
  effective_from: TS_ISO,
  effective_to: null,
  cancelled_at: null,
  is_dedicated: false,
  source: "MANUAL",
  source_digest: "a".repeat(64),
  created_at: TS_ISO,
  ...extra,
});

const makeModelRow = (extra: Record<string, unknown> = {}) => ({
  id: MODEL_ID,
  public_id: "gpt-4o",
  display_name: "GPT-4o",
  provider_family: "openai",
  capabilities: ["chat"],
  allowed_operations: [],
  context_window: 128000,
  max_output_tokens: 8192,
  default_rpm_limit: null,
  default_tpm_limit: null,
  default_max_concurrency: null,
  enabled: true,
  created_at: TS_ISO,
  ...extra,
});

const makeRouteRow = (extra: Record<string, unknown> = {}) => ({
  id: ROUTE_ID,
  model_id: MODEL_ID,
  channel_id: CHANNEL_ID,
  upstream_model_id: "gpt-4o",
  operations: [],
  request_policy: {},
  retry_policy: {},
  fallback_subsidy_policy: {},
  priority: 100,
  weight: 100,
  enabled: true,
  ...extra,
});

const makeChannelRow = (extra: Record<string, unknown> = {}) => ({
  id: CHANNEL_ID,
  name: "Primary",
  provider_preset: "openai",
  base_url: "https://api.openai.com/v1",
  routing_policy: {},
  cost_multiplier_bps: 10000,
  soft_budget_usd_atoms: null,
  soft_budget_currency: "USD",
  soft_budget_window: null,
  upstream_balance_snapshot: null,
  priority: 100,
  weight: 100,
  enabled: true,
  auto_disabled_reason: null,
  created_at: TS_ISO,
  ...extra,
});

describe("Module 5B-1: is_dedicated pricing lifecycle, rules, and sync", () => {
  test("POST and GET /admin/v1/pricing/versions persist, return, and filter on is_dedicated without NOT IN", async () => {
    let insertedDedicatedFlag: unknown = null;
    const seenListSqls: string[] = [];

    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return adminSession();
      if (q.includes("SELECT code, decimals FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (q.includes("FROM public.models WHERE id =")) {
        return [
          { id: MODEL_ID, public_id: "gpt-4o", context_window: 128000, max_output_tokens: 8192 },
        ];
      }
      if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 2 }];
      if (q.startsWith("INSERT INTO public.price_versions")) {
        insertedDedicatedFlag = vals[11];
        return [makePvRow({ id: PV_DED_ID, version: 2, is_dedicated: vals[11] === true })];
      }
      if (q.includes("AS lifecycle_status FROM public.price_versions pv")) {
        return [{ lifecycle_status: "ACTIVE" }];
      }
      if (q.includes("FROM annotated WHERE")) {
        seenListSqls.push(q);
        return [
          { ...makePvRow({ id: PV_STD_ID, is_dedicated: false }), lifecycle_status: "ACTIVE" },
          ...(q.includes("AND is_dedicated = false")
            ? []
            : [
                { ...makePvRow({ id: PV_DED_ID, is_dedicated: true }), lifecycle_status: "ACTIVE" },
              ]),
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const created = await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/versions", {
      model_id: MODEL_ID,
      operation: "*",
      side: "CUSTOMER",
      currency: "USD",
      rates: { input_tokens: { numerator: "1000", denominator: "1" } },
      is_dedicated: true,
      allow_negative_margin: true,
    });
    expect(created.status).toBe(201);
    expect(insertedDedicatedFlag).toBe(true);
    expect(
      ((await created.json()) as { price_version: { is_dedicated: boolean } }).price_version
        .is_dedicated,
    ).toBe(true);

    const stdRes = await adminReq(
      apps.adminApp,
      "GET",
      "/admin/v1/pricing/versions?include_override_cards=false",
    );
    expect(stdRes.status).toBe(200);
    const stdList = (await stdRes.json()) as { items: { is_dedicated: boolean }[] };
    expect(stdList.items).toHaveLength(1);
    expect(stdList.items[0]?.is_dedicated).toBe(false);
    expect(seenListSqls[0]).toContain("AND is_dedicated = false");
    expect(seenListSqls[0]).not.toContain("NOT IN");

    const allRes = await adminReq(
      apps.adminApp,
      "GET",
      "/admin/v1/pricing/versions?include_override_cards=true",
    );
    expect(allRes.status).toBe(200);
    const allList = (await allRes.json()) as { items: { is_dedicated: boolean }[] };
    expect(allList.items).toHaveLength(2);
    expect(allList.items[1]?.is_dedicated).toBe(true);
    expect(seenListSqls[1]).not.toContain("AND is_dedicated = false");
    await apps.close();
  });

  test("revise acquires wildcard advisory lock for model_id=null and preserves is_dedicated", async () => {
    let advisoryLockCalled = false;
    let insertedDedicated: unknown = null;

    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return adminSession();
      if (q.includes("FROM public.price_versions WHERE id = $1::uuid FOR UPDATE")) {
        return [
          {
            ...makePvRow({
              id: PV_DED_ID,
              model_id: null,
              effective_from: FUTURE_ISO,
              is_dedicated: true,
              version: 3,
            }),
            is_effective: false,
            is_scheduled: true,
            is_already_retired: false,
          },
        ];
      }
      if (q.includes("SELECT code, decimals FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (q.startsWith("UPDATE public.price_versions SET cancelled_at")) {
        return [
          makePvRow({ id: PV_DED_ID, model_id: null, cancelled_at: TS_ISO, is_dedicated: true }),
        ];
      }
      if (q.includes("pg_advisory_xact_lock")) {
        advisoryLockCalled = true;
        return [];
      }
      if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 4 }];
      if (q.startsWith("INSERT INTO public.price_versions")) {
        insertedDedicated = vals[11];
        return [
          makePvRow({
            id: PV_V2_ID,
            model_id: null,
            effective_from: FUTURE_ISO,
            version: 4,
            is_dedicated: vals[11] === true,
          }),
        ];
      }
      if (q.includes("AS lifecycle_status FROM public.price_versions pv")) {
        return [{ lifecycle_status: "SCHEDULED" }];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const res = await adminReq(
      apps.adminApp,
      "POST",
      `/admin/v1/pricing/versions/${PV_DED_ID}/revise`,
      {
        rates: { input_tokens: { numerator: "2000", denominator: "1" } },
      },
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      price_version: { is_dedicated: boolean; version: number };
    };
    expect(advisoryLockCalled).toBe(true);
    expect(insertedDedicated).toBe(true);
    expect(body.price_version.is_dedicated).toBe(true);
    expect(body.price_version.version).toBe(4);
    await apps.close();
  });

  test("EXACT_RATE_CARD modifier & EXACT_PRICE override protect sole standard card, permanently mark legacy v2 dedicated, and DELETE never reverts", async () => {
    let targetCard = { ...makePvRow({ id: PV_STD_ID, is_dedicated: false }), is_expired: false };
    let hasOtherActiveStandard = false;
    const markedDedicatedIds: string[] = [];
    let revertedDedicated = false;

    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return adminSession();
      if (q.includes("SELECT id FROM public.organizations WHERE id =")) return [{ id: ORG_ID }];
      if (q.includes("SELECT id FROM public.models WHERE id =")) return [{ id: MODEL_ID }];
      if (q.includes("FROM public.price_versions WHERE id =") && q.includes("FOR UPDATE")) {
        return [targetCard];
      }
      if (
        q.includes("SELECT id, public_id, context_window, max_output_tokens FROM public.models")
      ) {
        return [
          { id: MODEL_ID, public_id: "gpt-4o", context_window: 128000, max_output_tokens: 8192 },
        ];
      }
      if (q.includes("AND is_dedicated = false") && q.includes("AND id <>")) {
        return hasOtherActiveStandard ? [{ id: PV_STD_ID }] : [];
      }
      if (q.startsWith("UPDATE public.price_versions SET is_dedicated = true")) {
        markedDedicatedIds.push(String(vals[0]));
        return [];
      }
      if (q.includes("is_dedicated = false") && q.startsWith("UPDATE public.price_versions")) {
        revertedDedicated = true;
        return [];
      }
      if (q.startsWith("INSERT INTO public.pricing_modifiers")) {
        return [
          {
            id: MOD_ID,
            name: "VIP Mod",
            layer: "COMMERCIAL",
            kind: "EXACT_RATE_CARD",
            stacking: "EXCLUSIVE",
            priority: 10,
            enabled: true,
            effective_from: null,
            effective_to: null,
            time_windows: [],
            match: { side: "CUSTOMER", model: "gpt-4o" },
            multiplier_numerator: null,
            multiplier_denominator: null,
            rate_card_price_version_id: vals[13],
            created_at: TS_ISO,
            updated_at: TS_ISO,
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.org_pricing_overrides")) {
        return [
          {
            id: OV_ID,
            organization_id: ORG_ID,
            model_id: MODEL_ID,
            operation: "*",
            override_kind: "EXACT_PRICE",
            price_version_id: vals[5],
            multiplier_numerator: null,
            multiplier_denominator: null,
            enabled: true,
            created_at: TS_ISO,
            updated_at: TS_ISO,
          },
        ];
      }
      if (q.startsWith("DELETE FROM public.pricing_modifiers"))
        return [{ id: MOD_ID, name: "VIP Mod" }];
      if (q.startsWith("DELETE FROM public.org_pricing_overrides")) {
        return [{ id: OV_ID, organization_id: ORG_ID }];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    expect(
      (
        await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/modifiers", {
          name: "Bad Sole Attach",
          layer: "COMMERCIAL",
          kind: "EXACT_RATE_CARD",
          stacking: "EXCLUSIVE",
          rate_card_price_version_id: PV_STD_ID,
          match: { side: "CUSTOMER", model: "gpt-4o" },
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/overrides", {
          organization_id: ORG_ID,
          model_id: MODEL_ID,
          operation: "*",
          override_kind: "EXACT_PRICE",
          price_version_id: PV_STD_ID,
        })
      ).status,
    ).toBe(409);
    expect(markedDedicatedIds).toEqual([]);

    targetCard = { ...makePvRow({ id: PV_V2_ID, is_dedicated: false }), is_expired: false };
    hasOtherActiveStandard = true;
    expect(
      (
        await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/overrides", {
          organization_id: ORG_ID,
          model_id: MODEL_ID,
          operation: "*",
          override_kind: "EXACT_PRICE",
          price_version_id: PV_V2_ID,
        })
      ).status,
    ).toBe(201);
    expect(markedDedicatedIds).toEqual([PV_V2_ID]);

    targetCard = { ...makePvRow({ id: PV_DED_ID, is_dedicated: true }), is_expired: false };
    hasOtherActiveStandard = false;
    expect(
      (
        await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/modifiers", {
          name: "Dedicated VIP Mod",
          layer: "COMMERCIAL",
          kind: "EXACT_RATE_CARD",
          stacking: "EXCLUSIVE",
          rate_card_price_version_id: PV_DED_ID,
          match: { side: "CUSTOMER", model: "gpt-4o" },
        })
      ).status,
    ).toBe(201);
    expect(markedDedicatedIds).toEqual([PV_V2_ID]);

    expect(
      (await adminReq(apps.adminApp, "DELETE", `/admin/v1/pricing/modifiers/${MOD_ID}`)).status,
    ).toBe(200);
    expect(
      (await adminReq(apps.adminApp, "DELETE", `/admin/v1/pricing/overrides/${OV_ID}`)).status,
    ).toBe(200);
    expect(revertedDedicated).toBe(false);
    await apps.close();
  });

  test("POST /admin/v1/pricing/sync/apply checks POINTS existence and enforces negative-margin guard", async () => {
    let hasPointsCurrency = false;

    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return adminSession();
      if (q.includes("SELECT code, decimals FROM public.currencies")) {
        return hasPointsCurrency
          ? [
              { code: "USD", decimals: 9 },
              { code: "POINTS", decimals: 0 },
            ]
          : [{ code: "USD", decimals: 9 }];
      }
      if (q.includes("FROM public.models")) {
        return [
          {
            id: MODEL_ID,
            public_id: "sync-model",
            context_window: 128000,
            max_output_tokens: 8192,
          },
        ];
      }
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        return [
          makePvRow({
            side: "SUPPLIER",
            rates: { input_tokens: perMillionRateToAtomRational("2.00", "USD") },
          }),
        ];
      }
      if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 2 }];
      if (q.startsWith("INSERT INTO public.price_versions")) {
        return [
          makePvRow({ id: String(vals[0]), side: vals[3], currency: vals[4], source: "SYNC" }),
        ];
      }
      if (q.includes("AS lifecycle_status FROM public.price_versions pv")) {
        return [{ lifecycle_status: "ACTIVE" }];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const missingPoints = await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/sync/apply", {
      source: "openrouter",
      entries: [
        {
          model_id: MODEL_ID,
          supplier_rates_usd: { input: "1.00", output: "2.00" },
          customer_rates_usd: { input: "1.50", output: "3.00" },
          customer_rates_points: { input: "1500", output: "3000" },
        },
      ],
    });
    expect(missingPoints.status).toBe(404);
    expect(((await missingPoints.json()) as { error: { code: string } }).error.code).toBe(
      "currency_not_found",
    );

    hasPointsCurrency = true;
    const negBlocked = await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/sync/apply", {
      source: "openrouter",
      entries: [
        {
          model_id: MODEL_ID,
          supplier_rates_usd: { input: "2.00" },
          customer_rates_usd: { input: "1.00" },
        },
      ],
    });
    expect(negBlocked.status).toBe(422);
    expect(((await negBlocked.json()) as { error: { code: string } }).error.code).toBe(
      "negative_margin_detected",
    );

    const negAllowed = await adminReq(apps.adminApp, "POST", "/admin/v1/pricing/sync/apply", {
      source: "openrouter",
      allow_negative_margin: true,
      entries: [
        {
          model_id: MODEL_ID,
          supplier_rates_usd: { input: "2.00" },
          customer_rates_usd: { input: "1.00" },
        },
      ],
    });
    expect(negAllowed.status).toBe(200);
    await apps.close();
  });
});

describe("Module 5B-1: quickstart, currencies, channels, and onboarding hardening", () => {
  test("admin-quickstart rate-limits, skips hashing on unauthorized requests, deduplicates models, rejects empty rates, and grants credit in tx", async () => {
    let hasSuperAdmin = true;
    let txEntered = false;
    let walletGrantInTx = false;
    const insertedModelPublicIds: string[] = [];
    const lockedExistingModelSqls: string[] = [];
    let syncedBalanceCalls = 0;

    const db = createMockSql((q, vals, meta) => {
      if (meta.inTx) txEntered = true;
      if (q.includes("FROM public.sessions s")) return adminSession();
      if (q.includes("EXISTS (SELECT 1 FROM public.users WHERE role = 'SUPER_ADMIN')")) {
        return [{ exists: hasSuperAdmin }];
      }
      if (q.includes("SELECT code, decimals FROM public.currencies"))
        return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.organizations o JOIN public.org_members"))
        return [{ id: ORG_ID }];
      if (q.startsWith("INSERT INTO public.channels")) return [makeChannelRow({ name: "qs-ch" })];
      if (q.startsWith("INSERT INTO public.channel_keys")) {
        return [
          {
            id: "01960000-0000-7000-8000-00000000b999",
            channel_id: CHANNEL_ID,
            label: "primary",
            secret_hint: "sk-t***1234",
            weight: 100,
            enabled: true,
            cooldown_until: null,
            consecutive_failures: 0,
            last_error_code: null,
            created_at: TS_ISO,
          },
        ];
      }
      if (q.includes("FROM public.models WHERE public_id = $1 FOR UPDATE")) {
        lockedExistingModelSqls.push(q);
        return [];
      }
      if (q.startsWith("INSERT INTO public.models")) {
        insertedModelPublicIds.push(String(vals[1]));
        expect(vals[4]).toEqual(["chat"]);
        return [
          makeModelRow({
            public_id: vals[1],
            display_name: vals[2],
            provider_family: vals[3],
            capabilities: vals[4],
          }),
        ];
      }
      if (q.startsWith("INSERT INTO public.model_routes"))
        return [makeRouteRow({ upstream_model_id: vals[2] })];
      if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 1 }];
      if (q.startsWith("INSERT INTO public.price_versions"))
        return [makePvRow({ id: String(vals[0]) })];
      if (q.includes("FROM public.wallets WHERE organization_id = ANY")) {
        return [
          { organization_id: ORG_ID, currency: "USD", cash_atoms: "0", balance_version: "1" },
        ];
      }
      if (q.startsWith("INSERT INTO public.wallet_grants")) {
        if (meta.inTx) walletGrantInTx = true;
        return [{ id: "01960000-0000-7000-8000-00000000b888" }];
      }
      if (q.startsWith("INSERT INTO public.wallet_transactions")) {
        return [{ id: "01960000-0000-7000-8000-00000000b889" }];
      }
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) {
        return [
          {
            organization_id: ORG_ID,
            currency: "USD",
            cash_atoms: "0",
            balance_version: "2",
            frozen_debt: false,
            hydrated_as_of_ms: String(Date.now()),
            grant_atoms: "5000",
            sub_atoms: "0",
            next_expiry_ms: "0",
          },
        ];
      }
      return [];
    });

    const limiter = createAuthRateLimiter({ ipMaxAttempts: 5, ipWindowSec: 60 });
    const baseQuota = createMemoryQuotaGuard();
    const quotaGuard = {
      ...baseQuota,
      async syncBalance(snap: Parameters<typeof baseQuota.syncBalance>[0]) {
        syncedBalanceCalls += 1;
        return baseQuota.syncBalance(snap);
      },
    };
    const config = loadConsoleConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      KEY_PEPPER: TEST_KEY_PEPPER,
      ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
      CLIENT_ORIGIN: TEST_CLIENT_ORIGIN,
      ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
      INSECURE_LOCAL_DEV: "true",
      ADMIN_BOOTSTRAP_TOKEN: "secret-boot-tok",
      GATEWAY_BASE_URL: "http://127.0.0.1:8080",
    });
    const apps = createConsoleApps({ config, db, quotaGuard, authRateLimiter: limiter });

    const unauthPayload = {
      admin_email: "attacker@example.com",
      admin_password: "LongPassword12345!",
      channel_name: "evil",
      provider_preset: "openai",
      api_key: "sk-test-1234",
      models: [{ public_id: "gpt-4o", upstream_model_id: "gpt-4o" }],
    };
    expect(
      (
        await apps.adminApp.request("/admin/v1/quickstart/bootstrap", {
          method: "POST",
          headers: { origin: TEST_ADMIN_ORIGIN, "content-type": "application/json" },
          body: JSON.stringify(unauthPayload),
        })
      ).status,
    ).toBe(401);
    expect(txEntered).toBe(false);

    hasSuperAdmin = false;
    expect(
      (
        await apps.adminApp.request("/admin/v1/quickstart/bootstrap", {
          method: "POST",
          headers: {
            origin: TEST_ADMIN_ORIGIN,
            "content-type": "application/json",
            "x-admin-bootstrap-token": "wrong",
          },
          body: JSON.stringify(unauthPayload),
        })
      ).status,
    ).toBe(403);
    expect(txEntered).toBe(false);

    hasSuperAdmin = true;
    expect(
      (
        await adminReq(apps.adminApp, "POST", "/admin/v1/quickstart/bootstrap", {
          channel_name: "qs-ch",
          provider_preset: "openai",
          api_key: "sk-test-1234",
          models: [
            {
              public_id: "gpt-4o",
              upstream_model_id: "gpt-4o",
              supplier_rates_usd: {},
              customer_rates_usd: { input: "1" },
            },
          ],
          create_demo_api_key: false,
        })
      ).status,
    ).toBe(400);

    insertedModelPublicIds.length = 0;
    lockedExistingModelSqls.length = 0;

    const okRes = await adminReq(apps.adminApp, "POST", "/admin/v1/quickstart/bootstrap", {
      channel_name: "qs-ch",
      provider_preset: "openai",
      api_key: "sk-test-1234",
      models: [
        {
          public_id: "gpt-4o",
          upstream_model_id: "gpt-4o",
          supplier_rates_usd: { input: "1.0", output: "2.0" },
          customer_rates_usd: { input: "1.5", output: "3.0" },
        },
        { public_id: "gpt-4o", upstream_model_id: "gpt-4o-dup" },
      ],
      create_demo_api_key: false,
      initial_grant_atoms: "5000",
    });
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as {
      channel: { soft_budget_currency: string };
      models: { capabilities: string[]; default_rpm_limit: number | null }[];
      routes: { operations: string[] }[];
    };
    expect(insertedModelPublicIds).toEqual(["gpt-4o"]);
    expect(lockedExistingModelSqls).toHaveLength(1);
    expect(walletGrantInTx).toBe(true);
    expect(syncedBalanceCalls).toBe(1);
    expect(okBody.channel.soft_budget_currency).toBe("USD");
    expect(okBody.models[0]?.capabilities).toEqual(["chat"]);
    expect(okBody.models[0]?.default_rpm_limit).toBeNull();
    expect(okBody.routes[0]?.operations).toEqual([]);

    await apps.adminApp.request("/admin/v1/quickstart/bootstrap", {
      method: "POST",
      headers: { origin: TEST_ADMIN_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const rlRes = await apps.adminApp.request("/admin/v1/quickstart/bootstrap", {
      method: "POST",
      headers: { origin: TEST_ADMIN_ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("retry-after")).toBeTruthy();
    await apps.close();
  });
});
