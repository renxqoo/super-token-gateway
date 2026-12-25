import { describe, expect, test } from "bun:test";
import { queryOrgBudgetSummary, queryOrgMemberUsage } from "../routes/org-member-usage.ts";
import { createMockSql, createTestConsoleApps, makeSessionRow } from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000001101";
const TX_ID = "01960000-0000-7000-8000-000000001201";
const REQ_1 = "01960000-0000-7000-8000-000000001301";
const REQ_2 = "01960000-0000-7000-8000-000000001302";
const KEY_ID = "01960000-0000-7000-8000-000000001401";
const MODEL_ID = "01960000-0000-7000-8000-000000001501";
const USER_OWNER = "01960000-0000-7000-8000-000000001601";
const USER_ADMIN = "01960000-0000-7000-8000-000000001602";

describe("v6 field-trial billing, wallet breakdown, observability, and allocations regressions", () => {
  test("symptom P1-3: USAGE_BATCH transactions omit legacy batch_count/batch_request_ids and lack charge drill-down endpoint", async () => {
    const epochMin = 29_968_000;
    const baseTx = {
      id: TX_ID,
      organization_id: ORG_ID,
      idempotency_key: `ub:${epochMin}:0`,
      kind: "USAGE_BATCH",
      currency: "CNY",
      sub_delta_atoms: "0",
      grant_delta_atoms: "0",
      cash_delta_atoms: "-3000",
      grant_breakdown: [],
      subscription_id: null,
      reference_type: "usage_batch",
      reference_id: REQ_1,
      batch_count: 1,
      batch_request_ids: [],
      balance_version: "5",
      created_at: "2026-12-24T00:00:10.000Z",
    };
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
      if (q.includes("FROM public.wallet_transactions")) {
        return [baseTx];
      }
      if (q.includes("FROM unnest(") && q.includes("JOIN public.usage_charges uc")) {
        const expectedStart = new Date(epochMin * 60_000).toISOString();
        const expectedEnd = new Date((epochMin + 1) * 60_000).toISOString();
        expect(vals[0]).toEqual([expectedStart]);
        expect(vals[1]).toEqual([expectedEnd]);
        expect(vals[3]).toBe(expectedStart);
        expect(vals[4]).toBe(expectedEnd);
        return [{ window_start: expectedStart, total_count: 2, request_ids: [REQ_2, REQ_1] }];
      }
      if (q.includes("FROM public.usage_charges uc LEFT JOIN public.models m")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000001702",
            request_id: REQ_2,
            created_at: "2026-12-24T00:00:09.000Z",
            organization_id: ORG_ID,
            api_key_id: KEY_ID,
            model_id: MODEL_ID,
            model_public_id: "deepseek-chat",
            operation: "chat",
            status: "SETTLED",
            input_tokens: "1000",
            output_tokens: "200",
            cache_read_tokens: "0",
            cache_write_5m_tokens: "0",
            cache_write_1h_tokens: "0",
            reasoning_tokens: "0",
            media_units: "0",
            customer_currency: "CNY",
            customer_cost_atoms: "2000",
            sub_deducted_atoms: "0",
            grant_deducted_atoms: "0",
            cash_deducted_atoms: "2000",
            refunded_atoms: "0",
            fx_rate_snapshot: null,
            latency_ms: 120,
            ttft_ms: 30,
            error_code: null,
          },
          {
            id: "01960000-0000-7000-8000-000000001701",
            request_id: REQ_1,
            created_at: "2026-12-24T00:00:05.000Z",
            organization_id: ORG_ID,
            api_key_id: KEY_ID,
            model_id: MODEL_ID,
            model_public_id: "deepseek-chat",
            operation: "chat",
            status: "SETTLED",
            input_tokens: "500",
            output_tokens: "100",
            cache_read_tokens: "0",
            cache_write_5m_tokens: "0",
            cache_write_1h_tokens: "0",
            reasoning_tokens: "0",
            media_units: "0",
            customer_currency: "CNY",
            customer_cost_atoms: "1000",
            sub_deducted_atoms: "0",
            grant_deducted_atoms: "0",
            cash_deducted_atoms: "1000",
            refunded_atoms: "0",
            fx_rate_snapshot: null,
            latency_ms: 95,
            ttft_ms: 25,
            error_code: null,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const txRes = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/transactions`, {
      method: "GET",
      headers: { cookie: "stg_client_session=tok" },
    });
    expect(txRes.status).toBe(200);
    const txBody = (await txRes.json()) as {
      items: { batch_count: number; batch_request_ids: string[] }[];
    };
    expect(txBody.items[0]?.batch_count).toBe(2);
    expect(txBody.items[0]?.batch_request_ids).toEqual([REQ_2, REQ_1]);

    const drillRes = await apps.clientApp.request(
      `/api/v1/orgs/${ORG_ID}/transactions/${TX_ID}/charges`,
      { method: "GET", headers: { cookie: "stg_client_session=tok" } },
    );
    expect(drillRes.status).toBe(200);
    const drillBody = (await drillRes.json()) as {
      transaction: { id: string; batch_count: number; batch_request_ids: string[] };
      items: { request_id: string }[];
    };
    expect(drillBody.transaction.batch_count).toBe(2);
    expect(drillBody.transaction.batch_request_ids).toEqual([REQ_2, REQ_1]);
    expect(drillBody.items.map((item) => item.request_id)).toEqual([REQ_2, REQ_1]);
    await apps.close();
  });

  test("symptom P1-5 & P2-3: admin /orgs omits wallet breakdown and client/admin allocations omit overspent_atoms & has_overspent_member", async () => {
    const allocRow = {
      id: "01960000-0000-7000-8000-000000001901",
      organization_id: ORG_ID,
      user_id: USER_OWNER,
      user_email: "owner@example.com",
      user_name: "Owner",
      currency: "USD",
      allocated_atoms: "1000",
      spent_atoms: "1350",
      expires_at: null,
      revoked_at: null,
      revoked_by_user_id: null,
      reason: "Q4",
      allocation_version: "2",
      created_at: "2026-12-24T00:00:00.000Z",
    };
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
      if (q.includes("SELECT id FROM public.organizations WHERE id =")) {
        return [{ id: ORG_ID }];
      }
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) {
        return [
          {
            organization_id: ORG_ID,
            currency: "USD",
            cash_atoms: "1000",
            balance_version: "2",
            frozen_debt: false,
            hydrated_as_of_ms: String(Date.now()),
            grant_atoms: "2500",
            sub_atoms: "500",
            next_expiry_ms: "0",
          },
          {
            organization_id: "01960000-0000-7000-8000-000000001102",
            currency: "USD",
            cash_atoms: "-200",
            balance_version: "3",
            frozen_debt: true,
            hydrated_as_of_ms: String(Date.now()),
            grant_atoms: "5000",
            sub_atoms: "1000",
            next_expiry_ms: "0",
          },
        ];
      }
      if (q.includes("AS member_count") && q.includes("AS total_allocated_atoms")) {
        return [
          {
            id: ORG_ID,
            name: "Funded Org",
            slug: "funded-org",
            kind: "TEAM",
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REF111",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: true,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            owner_user_id: USER_OWNER,
            owner_email: "owner@example.com",
            owner_name: "Owner",
            created_at: "2026-12-24T00:00:00.000Z",
            cursor_created_at: "2026-12-24T00:00:00.000000Z",
            cash_atoms: "1000",
            grant_atoms: "2500",
            subscription_atoms: "500",
            balance_version: "2",
            frozen_debt: false,
            member_count: "2",
            active_allocation_count: "1",
            total_allocated_atoms: "1000",
          },
          {
            id: "01960000-0000-7000-8000-000000001102",
            name: "Debt Org",
            slug: "debt-org",
            kind: "PERSONAL",
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REF222",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 20,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: true,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            owner_user_id: USER_OWNER,
            owner_email: "debt@example.com",
            owner_name: "Debt",
            created_at: "2026-12-23T00:00:00.000Z",
            cursor_created_at: "2026-12-23T00:00:00.000000Z",
            cash_atoms: "-200",
            grant_atoms: "5000",
            subscription_atoms: "1000",
            balance_version: "3",
            frozen_debt: true,
            member_count: "1",
            active_allocation_count: "0",
            total_allocated_atoms: "0",
          },
        ];
      }
      if (q.includes("SELECT count(*)::text AS total FROM public.organizations")) {
        return [{ total: "2" }];
      }
      if (q.includes("AS total_overspent FROM public.enterprise_member_allocations")) {
        return [
          {
            active_count: "1",
            total_allocated: "1000",
            total_spent: "1350",
            total_remaining: "0",
            total_overspent: "350",
          },
        ];
      }
      if (q.includes("FROM public.enterprise_member_allocations a")) {
        return [allocRow];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const orgsRes = await apps.adminApp.request("/admin/v1/orgs", {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(orgsRes.status).toBe(200);
    const orgsBody = (await orgsRes.json()) as {
      items: {
        grant_atoms: string;
        subscription_atoms: string;
        available_atoms: string;
      }[];
    };
    expect(orgsBody.items[0]?.grant_atoms).toBe("2500");
    expect(orgsBody.items[0]?.subscription_atoms).toBe("500");
    expect(orgsBody.items[0]?.available_atoms).toBe("4000");
    expect(orgsBody.items[1]?.available_atoms).toBe("0");

    const summary = await queryOrgBudgetSummary(db, ORG_ID);
    expect(summary.grant_atoms).toBe("2500");
    expect(summary.subscription_atoms).toBe("500");
    expect(summary.total_allocation_overspent_atoms).toBe("350");
    expect(summary.has_overspent_member).toBe(true);

    const clientAllocs = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/allocations`, {
      method: "GET",
      headers: { cookie: "stg_client_session=tok" },
    });
    expect(clientAllocs.status).toBe(200);
    const clientAllocBody = (await clientAllocs.json()) as {
      items: { remaining_atoms: string; overspent_atoms: string }[];
      budget_summary: { has_overspent_member: boolean; total_allocation_overspent_atoms: string };
    };
    expect(clientAllocBody.items[0]?.remaining_atoms).toBe("0");
    expect(clientAllocBody.items[0]?.overspent_atoms).toBe("350");
    expect(clientAllocBody.budget_summary.has_overspent_member).toBe(true);

    const adminAllocs = await apps.adminApp.request(`/admin/v1/orgs/${ORG_ID}/allocations`, {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(adminAllocs.status).toBe(200);
    const adminAllocBody = (await adminAllocs.json()) as {
      items: { overspent_atoms: string }[];
    };
    expect(adminAllocBody.items[0]?.overspent_atoms).toBe("350");
    await apps.close();
  });

  test("symptom P1-6: dashboard, analytics timeseries, client usage summary, and member usage hide uncharged gateway_rejected_count", async () => {
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        const audience = vals.includes("admin") ? "admin" : "client";
        return [
          makeSessionRow({
            userId: audience === "admin" ? USER_ADMIN : USER_OWNER,
            email: "tester@example.com",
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
      if (q.includes("rejected_agg AS")) {
        return [
          {
            user_id: USER_OWNER,
            user_email: "owner@example.com",
            user_name: "Owner",
            role: "OWNER",
            suspended: false,
            joined_at: "2026-12-20T00:00:00.000Z",
            api_key_count: "1",
            request_count: "5",
            error_count: "1",
            gateway_rejected_count: "6",
            input_tokens: "500",
            output_tokens: "100",
            customer_cost_atoms: "1200",
            refunded_atoms: "0",
            allocation_id: "01960000-0000-7000-8000-000000001901",
            allocated_atoms: "1000",
            allocation_spent_atoms: "1200",
            allocation_expires_at: null,
          },
        ];
      }
      if (
        q.includes("FROM public.usage_daily_rollups r") &&
        q.includes("GROUP BY r.customer_currency")
      ) {
        return [
          {
            customer_currency: "USD",
            request_count: "10",
            error_count: "2",
            customer_cost_atoms: "100000000",
            refunded_atoms: "0",
            supplier_cost_usd_atoms: "40000000",
            subsidy_atoms: "0",
          },
        ];
      }
      if (q.includes("FROM public.usage_daily_rollups r") && q.includes("ORDER BY r.day ASC")) {
        return [
          {
            day: "2026-12-23",
            organization_id: ORG_ID,
            organization_name: "Acme",
            organization_slug: "acme",
            model_id: MODEL_ID,
            model_public_id: "gpt-4o",
            model_display_name: "GPT-4o",
            channel_id: "01960000-0000-7000-8000-000000001801",
            channel_name: "OpenAI",
            customer_currency: "USD",
            request_count: "10",
            error_count: "2",
            input_tokens: "1000",
            output_tokens: "500",
            cache_read_tokens: "0",
            reasoning_tokens: "0",
            customer_cost_atoms: "100000000",
            refunded_atoms: "0",
            supplier_cost_usd_atoms: "40000000",
            subsidy_atoms: "0",
          },
        ];
      }
      if (
        q.includes("FROM public.usage_daily_rollups") &&
        q.includes("GROUP BY day, organization_id")
      ) {
        return [
          {
            day: "2026-12-23",
            organization_id: ORG_ID,
            api_key_id: KEY_ID,
            model_id: MODEL_ID,
            customer_currency: "USD",
            request_count: "8",
            error_count: "1",
            input_tokens: "800",
            output_tokens: "200",
            cache_read_tokens: "0",
            reasoning_tokens: "0",
            customer_cost_atoms: "5000",
            refunded_atoms: "0",
          },
        ];
      }
      if (q.includes("FROM public.inference_request_logs l") && q.includes("GROUP BY 1")) {
        return [
          { day: "2026-12-23", gateway_rejected_count: "4" },
          { day: "2026-12-24", gateway_rejected_count: "7" },
        ];
      }
      if (
        q.includes("FROM public.inference_request_logs l") &&
        q.includes("AS gateway_rejected_count")
      ) {
        return [{ gateway_rejected_count: "11" }];
      }
      if (q.includes("FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (q.includes("AS total_orgs")) {
        return [
          {
            total_orgs: "1",
            active_orgs: "1",
            disabled_orgs: "0",
            frozen_debt_orgs: "0",
            personal_total: "0",
            team_total: "1",
            internal_total: "0",
          },
        ];
      }
      if (q.includes("AS total_channels")) {
        return [{ total_channels: "1", enabled_channels: "1", auto_disabled_channels: "0" }];
      }
      if (q.includes("AS total_keys")) {
        return [{ total_keys: "1", healthy_keys: "1", cooling_down_keys: "0", disabled_keys: "0" }];
      }
      if (q.includes("SELECT settlement_currency FROM public.organizations")) {
        return [{ settlement_currency: "USD" }];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const dashRes = await apps.adminApp.request(
      "/admin/v1/dashboard/overview?from=2026-12-23&to=2026-12-24",
      { method: "GET", headers: { cookie: "stg_admin_session=tok" } },
    );
    expect(dashRes.status).toBe(200);
    const dashBody = (await dashRes.json()) as {
      gateway_rejected_count: string;
      request_summary: {
        settled_requests: string;
        charge_errors: string;
        gateway_rejected: string;
        total_errors: string;
      };
    };
    expect(dashBody.gateway_rejected_count).toBe("11");
    expect(dashBody.request_summary).toEqual({
      settled_requests: "10",
      charge_errors: "2",
      gateway_rejected: "11",
      total_errors: "13",
    });

    const tsRes = await apps.adminApp.request(
      "/admin/v1/analytics/timeseries?from=2026-12-23&to=2026-12-24",
      { method: "GET", headers: { cookie: "stg_admin_session=tok" } },
    );
    expect(tsRes.status).toBe(200);
    const tsBody = (await tsRes.json()) as {
      timeseries: { day: string; gateway_rejected_count: string }[];
      totals: { error_count: string; gateway_rejected_count: string; total_error_count: string };
    };
    expect(tsBody.timeseries).toHaveLength(2);
    expect(tsBody.timeseries[0]?.gateway_rejected_count).toBe("4");
    expect(tsBody.timeseries[1]?.day).toBe("2026-12-24");
    expect(tsBody.timeseries[1]?.gateway_rejected_count).toBe("7");
    expect(tsBody.totals.gateway_rejected_count).toBe("11");
    expect(tsBody.totals.total_error_count).toBe("13");

    const clientSummaryRes = await apps.clientApp.request(
      `/api/v1/orgs/${ORG_ID}/usage/summary?from=2026-12-23&to=2026-12-24`,
      { method: "GET", headers: { cookie: "stg_client_session=tok" } },
    );
    expect(clientSummaryRes.status).toBe(200);
    const clientSummary = (await clientSummaryRes.json()) as {
      totals: { error_count: string; gateway_rejected_count: string; total_error_count: string };
    };
    expect(clientSummary.totals.error_count).toBe("1");
    expect(clientSummary.totals.gateway_rejected_count).toBe("11");
    expect(clientSummary.totals.total_error_count).toBe("12");

    const memberReport = await queryOrgMemberUsage(db, {
      organizationId: ORG_ID,
      fromIso: "2026-12-23T00:00:00.000Z",
      toIso: "2026-12-24T23:59:59.000Z",
      includeBudgetSummary: false,
    });
    expect(memberReport.items[0]?.gateway_rejected_count).toBe("6");
    expect(memberReport.items[0]?.allocation_overspent_atoms).toBe("200");
    expect(memberReport.totals.gateway_rejected_count).toBe("6");
    await apps.close();
  });
});
