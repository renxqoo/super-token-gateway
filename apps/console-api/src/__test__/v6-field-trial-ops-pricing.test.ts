import { describe, expect, test } from "bun:test";
import { perMillionRateToAtomRational } from "@gateway/kernel";
import { computeHalfUpMarginBps, simulatePricing } from "../pricing-simulator.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000002101";
const KEY_ID = "01960000-0000-7000-8000-000000002401";
const MODEL_ID = "01960000-0000-7000-8000-000000002501";
const USER_OWNER = "01960000-0000-7000-8000-000000002601";
const USER_ADMIN = "01960000-0000-7000-8000-000000002602";

describe("v6 field-trial usage monitor, org keys, pricing simulator, and preferences regressions", () => {
  test("symptom P2-4 & P3-10: usage-monitor findings omit organization_currency and replay ignores lookback_minutes", async () => {
    const auditPayloads: Record<string, unknown>[] = [];
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_ADMIN, email: "admin@example.com", audience: "admin" }),
        ];
      }
      if (q.includes("FROM public.usage_monitor_findings f")) {
        if (q.includes("count(*)::text")) return [{ total: "1" }];
        expect(q).toContain("o.settlement_currency AS organization_currency");
        return [
          {
            id: "01960000-0000-7000-8000-000000002001",
            organization_id: ORG_ID,
            organization_name: "CN Org",
            organization_slug: "cn-org",
            organization_currency: "CNY",
            organization_is_internal: false,
            api_key_id: KEY_ID,
            api_key_name: "k1",
            api_key_prefix: "sk_live_abc",
            rule_code: "SPEND_SPIKE",
            severity: "WARN",
            status: "OPEN",
            window_start: "2026-12-24T10:00:00.000Z",
            window_end: "2026-12-24T10:01:00.000Z",
            metrics: { minute_spend_atoms: "5000000" },
            resolved_by_user_id: null,
            resolved_at: null,
            created_at: "2026-12-24T10:01:05.000Z",
            cursor_created_at: "2026-12-24T10:01:05.000000Z",
          },
        ];
      }
      if (q.includes("AS minute_ms")) {
        return [{ minute_ms: String(Date.UTC(2026, 11, 24, 10, 0, 0)) }];
      }
      if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
        auditPayloads.push(vals[6] as Record<string, unknown>);
        return [];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const findingsRes = await apps.adminApp.request("/admin/v1/usage-monitor/findings", {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(findingsRes.status).toBe(200);
    const findingsBody = (await findingsRes.json()) as {
      items: { organization_currency: string }[];
    };
    expect(findingsBody.items[0]?.organization_currency).toBe("CNY");

    const replayRes = await apps.adminApp.request("/admin/v1/usage-monitor/replay", {
      method: "POST",
      headers: {
        cookie: "stg_admin_session=tok",
        origin: TEST_ADMIN_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        now_ms: Date.UTC(2026, 11, 24, 11, 0, 0),
        lookback_minutes: 120,
      }),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { summary: { windows_evaluated: number } };
    expect(replayBody.summary.windows_evaluated).toBe(1);
    expect(auditPayloads[0]?.windows_evaluated).toBe(1);
    expect(auditPayloads[0]?.lookback_minutes).toBe(120);
    await apps.close();
  });

  test("symptom P2-5 & P2-8: admin org detail/members omit org_level_api_key_count and unbudgeted API keys show 0 current_spend_atoms", async () => {
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        const audience = vals.includes("admin") ? "admin" : "client";
        return [
          makeSessionRow({
            userId: audience === "admin" ? USER_ADMIN : USER_OWNER,
            email: audience === "admin" ? "admin@example.com" : "owner@example.com",
            audience,
          }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: "OWNER", suspended: false }];
      }
      if (q.includes("LEFT JOIN public.organizations ref ON ref.id = o.referred_by_org_id")) {
        return [
          {
            id: ORG_ID,
            name: "Enterprise Org",
            slug: "ent-org",
            kind: "TEAM",
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REF999",
            referred_by_org_id: null,
            referred_by_org_name: null,
            referred_by_org_slug: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: false,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            owner_user_id: USER_OWNER,
            owner_email: "owner@example.com",
            owner_name: "Owner",
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.includes("SELECT id FROM public.organizations WHERE id =")) {
        return [{ id: ORG_ID }];
      }
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) {
        return [
          {
            organization_id: ORG_ID,
            currency: "USD",
            cash_atoms: "5000",
            balance_version: "1",
            frozen_debt: false,
            hydrated_as_of_ms: String(Date.now()),
            grant_atoms: "0",
            sub_atoms: "0",
            next_expiry_ms: "0",
          },
        ];
      }
      if (q.includes("AS active_count") && q.includes("AS org_level_count")) {
        return [{ active_count: "5", org_level_count: "2" }];
      }
      if (q.includes("AS org_level_count")) {
        return [{ org_level_count: "2" }];
      }
      if (q.includes("FROM public.org_members WHERE organization_id =")) {
        return [{ total: "3", suspended: "0" }];
      }
      if (
        q.includes("WITH paged AS") ||
        q.includes("FROM public.api_keys k LEFT JOIN public.api_key_spend_buckets b")
      ) {
        expect(q).toContain("total_spend_atoms");
        expect(q).toContain("spend_limit_window IS NOT NULL");
        return [
          {
            id: KEY_ID,
            organization_id: ORG_ID,
            organization_name: "Enterprise Org",
            organization_slug: "ent-org",
            organization_currency: "USD",
            organization_kind: "TEAM",
            organization_is_internal: false,
            created_by_user_id: USER_OWNER,
            member_user_id: null,
            name: "unbudgeted-key",
            key_prefix: "sk_live_unbudg",
            allowed_models: null,
            allowed_ip_cidrs: [],
            tags: [],
            rpm_limit: null,
            tpm_limit: null,
            max_concurrency: null,
            spend_limit_atoms: null,
            spend_limit_window: null,
            total_spend_atoms: "987654",
            current_spend_atoms: "987654",
            current_spend_window_key: null,
            enabled: true,
            disabled_by_admin: false,
            revoked_at: null,
            expires_at: null,
            last_used_at: null,
            created_at: "2026-12-24T00:00:00.000Z",
            cursor_created_at: "2026-12-24T00:00:00.000000Z",
          },
        ];
      }
      if (q.includes("SELECT count(*)::text AS total FROM public.api_keys")) {
        return [{ total: "1" }];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const detailRes = await apps.adminApp.request(`/admin/v1/orgs/${ORG_ID}/detail`, {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      active_api_key_count: number;
      org_level_api_key_count: number;
      organization: { allow_member_key_creation: boolean };
    };
    expect(detailBody.active_api_key_count).toBe(5);
    expect(detailBody.org_level_api_key_count).toBe(2);
    expect(detailBody.organization.allow_member_key_creation).toBe(false);

    const membersRes = await apps.adminApp.request(`/admin/v1/orgs/${ORG_ID}/members`, {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(membersRes.status).toBe(200);
    const membersBody = (await membersRes.json()) as { org_level_api_key_count: number };
    expect(membersBody.org_level_api_key_count).toBe(2);

    const adminKeysRes = await apps.adminApp.request("/admin/v1/api-keys", {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(adminKeysRes.status).toBe(200);
    const adminKeysBody = (await adminKeysRes.json()) as {
      items: { current_spend_atoms: string; total_spend_atoms: string }[];
    };
    expect(adminKeysBody.items[0]?.current_spend_atoms).toBe("987654");
    expect(adminKeysBody.items[0]?.total_spend_atoms).toBe("987654");

    const clientKeysRes = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/api-keys`, {
      method: "GET",
      headers: { cookie: "stg_client_session=tok" },
    });
    expect(clientKeysRes.status).toBe(200);
    const clientKeysBody = (await clientKeysRes.json()) as {
      items: { current_spend_atoms: string; total_spend_atoms: string }[];
    };
    expect(clientKeysBody.items[0]?.current_spend_atoms).toBe("987654");
    expect(clientKeysBody.items[0]?.total_spend_atoms).toBe("987654");
    await apps.close();
  });

  test("symptom P3-11: pricing simulator truncates margin_bps 79.2857% to 7928 and omits supplier FX metadata for native CNY customer cards", async () => {
    expect(computeHalfUpMarginBps(555_000_000n, 700_000_000n, 145_000_000n)).toBe(7929n);
    expect(computeHalfUpMarginBps(1n, 20_000n, 19_999n)).toBe(1n);
    expect(computeHalfUpMarginBps(-555_000_000n, 700_000_000n, 1_255_000_000n)).toBe(-7929n);

    const db = createMockSql((q) => {
      if (q.includes("FROM public.models")) {
        return [
          {
            id: MODEL_ID,
            public_id: "cny-formula-model",
            context_window: 128_000,
            max_output_tokens: 16_384,
          },
        ];
      }
      if (q.includes("FROM public.currencies")) {
        return [
          { code: "USD", decimals: 9 },
          { code: "CNY", decimals: 9 },
        ];
      }
      if (q.includes("FROM public.fx_rate_versions")) {
        return [
          {
            id: "fx-usd-cny",
            base_currency: "USD",
            quote_currency: "CNY",
            rate_numerator: "725",
            rate_denominator: "100",
            effective_from: "2026-01-01T00:00:00.000000Z",
            effective_to: null,
          },
        ];
      }
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        return [
          {
            id: "pv-cust-cny",
            model_id: MODEL_ID,
            operation: "*",
            side: "CUSTOMER",
            currency: "CNY",
            basis: "PROVIDER_USAGE",
            rates: {},
            ceilings: {},
            pricing_spec: {
              formula: {
                version: 1,
                mode: "expression",
                expr: "input_tokens / 1e6 * 7.0",
              },
            },
            version: 1,
            source_digest: "d1",
          },
          {
            id: "pv-sup-usd",
            model_id: MODEL_ID,
            operation: "*",
            side: "SUPPLIER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: {
              input_tokens: perMillionRateToAtomRational("0.20", "USD"),
            },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "d2",
          },
        ];
      }
      return [];
    });

    const sim = await simulatePricing(db, {
      model: "cny-formula-model",
      operation: "chat",
      currency: "CNY",
      rated_at: "2026-06-15T12:00:00.000Z",
      execution_mode: "SYNC",
      usage: { input_tokens: "100000" },
    });

    expect(sim.customer.currency).toBe("CNY");
    expect(sim.customer.fx_rate).toBeNull();
    expect(sim.customer.total_atoms).toBe("700000000");
    expect(sim.supplier?.currency).toBe("USD");
    expect(sim.supplier?.total_atoms).toBe("20000000");
    expect(sim.margin?.normalized_supplier_atoms).toBe("145000000");
    expect(sim.margin?.supplier_cost_in_customer_currency_atoms).toBe("145000000");
    expect(sim.margin?.supplier_fx_applied).toBe(true);
    expect(sim.margin?.supplier_fx_rate).toEqual({ numerator: "725", denominator: "100" });
    expect(sim.margin?.gross_margin_atoms).toBe("555000000");
    expect(sim.margin?.margin_bps).toBe("7929");
  });

  test("symptom P3-14: saving only playground_presets bumps org_routing_preferences.updated_at", async () => {
    const originalUpdatedAt = "2026-12-20T08:00:00.000Z";
    const bumpedUpdatedAt = "2026-12-24T12:00:00.000Z";
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_OWNER, email: "owner@example.com", audience: "client" }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: "OWNER", suspended: false }];
      }
      if (q.includes("FROM public.org_routing_preferences WHERE organization_id =")) {
        return [
          {
            default_provider_sort: "latency",
            allowed_providers: ["ch-a"],
            ignored_providers: [],
            fallback_models: [],
            zdr_only: true,
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.org_routing_preferences")) {
        const updatesTimestamp = q.includes("updated_at = now()");
        return [
          {
            organization_id: ORG_ID,
            default_provider_sort: vals[1],
            allowed_providers: vals[2],
            ignored_providers: vals[3],
            fallback_models: vals[4],
            zdr_only: vals[5],
            playground_presets: vals[6],
            updated_at: updatesTimestamp ? bumpedUpdatedAt : originalUpdatedAt,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const presetsOnlyFull = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/preferences`, {
      method: "PUT",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        default_provider_sort: "latency",
        allowed_providers: ["ch-a"],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: true,
        playground_presets: { quick: { model: "gpt-4o" } },
      }),
    });
    expect(presetsOnlyFull.status).toBe(200);
    const presetsBody = (await presetsOnlyFull.json()) as {
      preferences: { updated_at: string };
    };
    expect(presetsBody.preferences.updated_at).toBe(originalUpdatedAt);

    const presetsOnlyPartial = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/preferences`, {
      method: "PUT",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        playground_presets: { another: { model: "deepseek-chat" } },
      }),
    });
    expect(presetsOnlyPartial.status).toBe(200);
    const partialBody = (await presetsOnlyPartial.json()) as {
      preferences: { updated_at: string; default_provider_sort: string };
    };
    expect(partialBody.preferences.updated_at).toBe(originalUpdatedAt);
    expect(partialBody.preferences.default_provider_sort).toBe("latency");

    const routingChangeRes = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/preferences`, {
      method: "PUT",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        default_provider_sort: "price",
        allowed_providers: ["ch-a"],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: true,
        playground_presets: { another: { model: "deepseek-chat" } },
      }),
    });
    expect(routingChangeRes.status).toBe(200);
    const routingBody = (await routingChangeRes.json()) as {
      preferences: { updated_at: string; default_provider_sort: string };
    };
    expect(routingBody.preferences.updated_at).toBe(bumpedUpdatedAt);
    expect(routingBody.preferences.default_provider_sort).toBe("price");
    await apps.close();
  });
});
