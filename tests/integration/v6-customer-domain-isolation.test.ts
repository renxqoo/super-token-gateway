import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { creditTopup, drainUsageDailyRollups, settleChargeBatch } from "@gateway/billing";
import { createDbPool, fastUuidV7, migrateDatabase, SCHEMA_VERSION } from "@gateway/db";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";
import {
  expectErrCode,
  sendHttp,
  startV14Harness,
  type V14Harness,
} from "./v6-customer-domain-fixture.ts";

let h!: V14Harness;

beforeAll(async () => {
  h = await startV14Harness("iso");
}, 40_000);

afterAll(async () => {
  await h?.stop();
});

describe("V14-1 ~ V14-3: migration 0007 backfill, L2 admin isolation, and reporting purity", () => {
  test("V14-1a~1c: 0006 -> 0007 backfill precision, 47 user tables, idempotent migrate, and bootstrap vs register is_internal", async () => {
    const pgAdminUrl = new URL("/postgres", h.databaseUrl).toString();
    const pgAdmin = createDbPool(pgAdminUrl, "migration");
    const dbName = "stg_v14_backfill_check";
    await pgAdmin.unsafe(`CREATE DATABASE ${dbName}`).finally(() => pgAdmin.close({ timeout: 2 }));
    const mdb = createDbPool(new URL(`/${dbName}`, h.databaseUrl).toString(), "migration");
    try {
      const v6 = await migrateDatabase(mdb, 2026122304);
      expect(v6).toBe(2026122304);

      const [sa1, sa2, extU, sa3] = [fastUuidV7(), fastUuidV7(), fastUuidV7(), fastUuidV7()];
      const [orgDemo, orgPaid, orgExtP, orgExtT] = [
        fastUuidV7(),
        fastUuidV7(),
        fastUuidV7(),
        fastUuidV7(),
      ];
      await mdb`
        INSERT INTO public.users (id, email, name, role, email_verified) VALUES
          (${sa1}::uuid, 'sa1@test.local', 'SA1', 'SUPER_ADMIN', true),
          (${sa2}::uuid, 'sa2@test.local', 'SA2', 'SUPER_ADMIN', true),
          (${extU}::uuid, 'ext@test.local', 'Ext', 'USER', true),
          (${sa3}::uuid, 'sa3@test.local', 'SA3', 'SUPER_ADMIN', true)
      `;
      await mdb`
        INSERT INTO public.organizations (id, name, slug, kind, settlement_currency, referral_code) VALUES
          (${orgDemo}::uuid, 'Admin Demo', 'admin-demo', 'PERSONAL', 'USD', 'REF-D1'),
          (${orgPaid}::uuid, 'Admin Paid', 'admin-paid', 'PERSONAL', 'USD', 'REF-D2'),
          (${orgExtP}::uuid, 'Ext Personal', 'ext-personal', 'PERSONAL', 'USD', 'REF-D3'),
          (${orgExtT}::uuid, 'Ext Team', 'ext-team', 'TEAM', 'USD', 'REF-D4')
      `;
      await mdb`
        INSERT INTO public.org_members (organization_id, user_id, role) VALUES
          (${orgDemo}::uuid, ${sa1}::uuid, 'OWNER'),
          (${orgPaid}::uuid, ${sa2}::uuid, 'OWNER'),
          (${orgExtP}::uuid, ${extU}::uuid, 'OWNER'),
          (${orgExtT}::uuid, ${sa3}::uuid, 'OWNER')
      `;
      await mdb`
        INSERT INTO public.payment_orders (
          id, organization_id, kind, provider, external_id,
          fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, status
        ) VALUES (
          ${fastUuidV7()}::uuid, ${orgPaid}::uuid, 'TOPUP', 'stripe', 'cs_v14_paid',
          'USD', 1000, 'USD', 10000000000, 0, 'PAID'
        )
      `;

      const upgraded = await migrateDatabase(mdb);
      expect(upgraded).toBe(SCHEMA_VERSION);
      expect(await migrateDatabase(mdb)).toBe(SCHEMA_VERSION);

      const flags = await mdb<{ id: string; is_internal: boolean }[]>`
        SELECT id, is_internal FROM public.organizations
        WHERE id IN (${orgDemo}::uuid, ${orgPaid}::uuid, ${orgExtP}::uuid, ${orgExtT}::uuid)
      `;
      const byId = new Map(flags.map((r) => [r.id, r.is_internal]));
      expect(byId.get(orgDemo)).toBe(true);
      expect(byId.get(orgPaid)).toBe(false);
      expect(byId.get(orgExtP)).toBe(false);
      expect(byId.get(orgExtT)).toBe(false);

      const tables = await mdb<{ relname: string }[]>`
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND NOT c.relispartition
      `;
      const names = tables.map((t) => t.relname);
      expect(names).toContain("enterprise_applications");
      expect(names.length).toBe(48);
      expect(names.filter((n) => n !== "schema_migrations").length).toBe(47);
    } finally {
      await mdb.close({ timeout: 2 }).catch(() => undefined);
    }

    const [bootOrg] = await h.db<{ kind: string; is_internal: boolean }[]>`
      SELECT kind, is_internal FROM public.organizations WHERE id = ${h.adminOrgId}::uuid
    `;
    expect(bootOrg).toEqual({ kind: "PERSONAL", is_internal: true });

    const extUser = await h.registerUser("v14-1c-ext@example.com", "Ext 1c");
    const [extOrg] = await h.db<{ kind: string; is_internal: boolean }[]>`
      SELECT kind, is_internal FROM public.organizations WHERE id = ${extUser.orgId}::uuid
    `;
    expect(extOrg).toEqual({ kind: "PERSONAL", is_internal: false });
  });

  test("V14-2a~2d: pure platform admin creation (0 org/wallet), role split, block external promotion 409, and 2-way last_super_admin race", async () => {
    const ext = await h.registerUser("v14-2-ext@example.com", "User Ext");
    const [beforeOrgs, beforeWallets] = await Promise.all([
      h.db<{ cnt: string }[]>`SELECT count(*)::text AS cnt FROM public.organizations`,
      h.db<{ cnt: string }[]>`SELECT count(*)::text AS cnt FROM public.wallets`,
    ]);

    const createRes = await sendHttp(
      h.adminOrigin,
      "POST",
      "/admin/v1/platform-admins",
      h.adminCookie,
      { email: "ops2@example.com", password: "OpsPassword123!", name: "Ops Two" },
    );
    const created = await expectJson<{
      user: { id: string; role: string; email_verified: boolean };
    }>(createRes, 201);
    expect(created.user.role).toBe("SUPER_ADMIN");
    expect(created.user.email_verified).toBe(true);

    const [afterOrgs, afterWallets, memCnt, auditCnt] = await Promise.all([
      h.db<{ cnt: string }[]>`SELECT count(*)::text AS cnt FROM public.organizations`,
      h.db<{ cnt: string }[]>`SELECT count(*)::text AS cnt FROM public.wallets`,
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.org_members WHERE user_id = ${created.user.id}::uuid
      `,
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.admin_audit_logs
        WHERE action = 'platform_admin.create' AND target_id = ${created.user.id}
      `,
    ]);
    expect(Number(afterOrgs[0]!.cnt) - Number(beforeOrgs[0]!.cnt)).toBe(0);
    expect(Number(afterWallets[0]!.cnt) - Number(beforeWallets[0]!.cnt)).toBe(0);
    expect(Number(memCnt[0]!.cnt)).toBe(0);
    expect(Number(auditCnt[0]!.cnt)).toBe(1);

    const ops2Login = await sendHttp(h.adminOrigin, "POST", "/admin/v1/auth/login", null, {
      email: "ops2@example.com",
      password: "OpsPassword123!",
    });
    expect(ops2Login.status).toBe(200);
    const ops2Cookie = extractCookie(ops2Login, "stg_admin_session");
    await ops2Login.arrayBuffer();

    const extList = await expectJson<{
      items: { id: string; role: string; has_external_customer_org: boolean }[];
    }>(await sendHttp(h.adminOrigin, "GET", "/admin/v1/users?role=USER", h.adminCookie), 200);
    expect(extList.items.filter((u) => u.role === "SUPER_ADMIN")).toHaveLength(0);
    const extItem = extList.items.find((u) => u.id === ext.userId);
    expect(extItem?.has_external_customer_org).toBe(true);

    const adminList = await expectJson<{
      items: { id: string; role: string; owned_org_count: number }[];
    }>(
      await sendHttp(h.adminOrigin, "GET", "/admin/v1/users?role=SUPER_ADMIN", h.adminCookie),
      200,
    );
    expect(adminList.items.filter((u) => u.role === "USER")).toHaveLength(0);
    const ops2Row = adminList.items.find((u) => u.id === created.user.id);
    expect(ops2Row?.owned_org_count).toBe(0);

    const auditBeforePromo = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.admin_audit_logs
      WHERE action = 'user.update' AND target_id = ${ext.userId}
    `;
    await expectErrCode(
      await sendHttp(h.adminOrigin, "PATCH", `/admin/v1/users/${ext.userId}`, h.adminCookie, {
        role: "SUPER_ADMIN",
      }),
      409,
      "external_customer_cannot_be_promoted",
    );
    const [extRoleRow] = await h.db<{ role: string }[]>`
      SELECT role FROM public.users WHERE id = ${ext.userId}::uuid
    `;
    expect(extRoleRow?.role).toBe("USER");
    const auditAfterPromo = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.admin_audit_logs
      WHERE action = 'user.update' AND target_id = ${ext.userId}
    `;
    expect(auditAfterPromo[0]!.cnt).toBe(auditBeforePromo[0]!.cnt);

    const [r1, r2] = await Promise.all([
      sendHttp(h.adminOrigin, "PATCH", `/admin/v1/users/${created.user.id}`, h.adminCookie, {
        disabled: true,
      }),
      sendHttp(h.adminOrigin, "PATCH", `/admin/v1/users/${h.adminUserId}`, ops2Cookie, {
        disabled: true,
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failedRes = r1.status === 409 ? r1 : r2;
    const failedBody = (await failedRes.json()) as { error: { code: string } };
    expect(failedBody.error.code).toBe("last_super_admin");
    const winnerCookie = r1.status === 200 ? h.adminCookie : ops2Cookie;
    const loserId = r1.status === 200 ? created.user.id : h.adminUserId;
    const [activeAdmins] = await h.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.users
      WHERE role = 'SUPER_ADMIN' AND disabled = false
    `;
    expect(Number(activeAdmins!.cnt)).toBe(1);
    await expectJson(
      await sendHttp(h.adminOrigin, "PATCH", `/admin/v1/users/${loserId}`, winnerCookie, {
        disabled: false,
      }),
      200,
    );
  });

  test("V14-3a~3d: internal sandbox zero contamination across /orgs, /dashboard/overview, /analytics/timeseries, /overview/action-items, and I1-I6=0", async () => {
    const r = await startV14Harness("rpt");
    try {
      const p1 = await r.registerUser("alice@acme.io", "Alice Acme", "USD");
      const p2 = await r.registerUser("bob@acme.io", "Bob Acme", "USD");
      const cto = await r.registerUser("cto@corp.io", "CTO Corp", "USD");
      await r.db`DELETE FROM public.org_members WHERE organization_id = ${cto.orgId}::uuid`;
      await r.db`DELETE FROM public.wallets WHERE organization_id = ${cto.orgId}::uuid`;
      await r.db`DELETE FROM public.organizations WHERE id = ${cto.orgId}::uuid`;

      const t1Created = await expectJson<{ organization: { id: string } }>(
        await sendHttp(r.adminOrigin, "POST", "/admin/v1/orgs", r.adminCookie, {
          name: "Corp T1",
          settlement_currency: "USD",
          owner_email: "cto@corp.io",
        }),
        201,
      );
      const t1Id = t1Created.organization.id;

      await creditTopup(r.db, r.quotaGuard, {
        organizationId: r.adminOrgId,
        cashAtoms: 9_000_000n,
        idempotencyKey: "v14-3-internal-seed",
        referenceType: "test_seed",
        referenceId: r.adminOrgId,
      });
      await creditTopup(r.db, r.quotaGuard, {
        organizationId: p1.orgId,
        cashAtoms: 10_000_000n,
        idempotencyKey: "v14-3-p1-seed",
        referenceType: "test_seed",
        referenceId: p1.orgId,
      });
      await creditTopup(r.db, r.quotaGuard, {
        organizationId: t1Id,
        cashAtoms: 10_000_000n,
        idempotencyKey: "v14-3-t1-seed",
        referenceType: "test_seed",
        referenceId: t1Id,
      });
      await r.db`
        INSERT INTO public.usage_monitor_findings (
          id, organization_id, rule_code, severity, status, window_start, window_end, metrics
        ) VALUES (
          ${fastUuidV7()}::uuid, ${r.adminOrgId}::uuid, 'SPEND_SPIKE', 'CRITICAL', 'OPEN',
          now() - INTERVAL '10 minutes', now(), ${r.db.json({ source: "internal_test" })}
        )
      `;

      const settled = await settleChargeBatch(r.db, [
        ...Array.from({ length: 5 }, () => ({
          requestId: fastUuidV7(),
          organizationId: r.adminOrgId,
          modelId: r.fixedModelId,
          channelId: r.channelId,
          operation: "chat" as const,
          status: "SETTLED" as const,
          customerCurrency: "USD" as const,
          customerCostAtoms: 2_000_000n,
          supplierCostUsdAtoms: 800_000n,
        })),
        {
          requestId: fastUuidV7(),
          organizationId: p1.orgId,
          modelId: r.fixedModelId,
          channelId: r.channelId,
          operation: "chat",
          status: "SETTLED",
          customerCurrency: "USD",
          customerCostAtoms: 3_000_000n,
          supplierCostUsdAtoms: 1_000_000n,
        },
        {
          requestId: fastUuidV7(),
          organizationId: t1Id,
          modelId: r.fixedModelId,
          channelId: r.channelId,
          operation: "chat",
          status: "SETTLED",
          customerCurrency: "USD",
          customerCostAtoms: 7_000_000n,
          supplierCostUsdAtoms: 2_000_000n,
        },
      ]);
      for (const snap of settled.orgSnapshots.values()) {
        await r.quotaGuard.syncBalance(snap);
      }
      await drainUsageDailyRollups(r.db, 50);

      const listDefault = await expectJson<{
        items: { id: string; is_internal: boolean }[];
        total: number;
      }>(await sendHttp(r.adminOrigin, "GET", "/admin/v1/orgs", r.adminCookie), 200);
      expect(listDefault.items).toHaveLength(3);
      expect(listDefault.total).toBe(3);
      expect(listDefault.items.filter((x) => x.is_internal)).toHaveLength(0);

      const listPersonal = await expectJson<{
        items: {
          id: string;
          owner_user_id: string | null;
          owner_email: string | null;
          owner_name: string | null;
        }[];
        total: number;
      }>(await sendHttp(r.adminOrigin, "GET", "/admin/v1/orgs?kind=PERSONAL", r.adminCookie), 200);
      expect(listPersonal.items).toHaveLength(2);
      expect(listPersonal.total).toBe(2);
      for (const item of listPersonal.items) {
        expect(item.owner_user_id).toBeTruthy();
        expect(item.owner_email).toBeTruthy();
        expect(item.owner_name).toBeTruthy();
      }
      expect(p2.orgId).toBeTruthy();

      const listTeam = await expectJson<{ items: { id: string }[]; total: number }>(
        await sendHttp(r.adminOrigin, "GET", "/admin/v1/orgs?kind=TEAM", r.adminCookie),
        200,
      );
      expect(listTeam.items).toHaveLength(1);
      expect(listTeam.total).toBe(1);

      const listAll = await expectJson<{ items: { id: string }[]; total: number }>(
        await sendHttp(r.adminOrigin, "GET", "/admin/v1/orgs?include_internal=true", r.adminCookie),
        200,
      );
      expect(listAll.items).toHaveLength(4);
      expect(listAll.total).toBe(4);

      const byEmail = await expectJson<{ items: { id: string }[] }>(
        await sendHttp(r.adminOrigin, "GET", "/admin/v1/orgs?q=alice@acme.io", r.adminCookie),
        200,
      );
      expect(byEmail.items).toHaveLength(1);
      expect(byEmail.items[0]!.id).toBe(p1.orgId);

      await expectJson(
        await sendHttp(r.clientOrigin, "POST", `/api/v1/orgs/${p1.orgId}/api-keys`, p1.cookie, {
          name: "Personal Default Key",
        }),
        201,
      );
      const p1Detail = await expectJson<{
        active_api_key_count: number;
        usage_30d: {
          request_count: string;
          error_count: string;
          customer_cost_atoms: string;
          refunded_atoms: string;
          net_cost_atoms: string;
        };
      }>(
        await sendHttp(r.adminOrigin, "GET", `/admin/v1/orgs/${p1.orgId}/detail`, r.adminCookie),
        200,
      );
      expect(p1Detail.active_api_key_count).toBe(1);
      expect(p1Detail.usage_30d.request_count).toBe("1");
      expect(p1Detail.usage_30d.error_count).toBe("0");
      expect(p1Detail.usage_30d.customer_cost_atoms).toBe("3000000");
      expect(p1Detail.usage_30d.refunded_atoms).toBe("0");
      expect(p1Detail.usage_30d.net_cost_atoms).toBe("3000000");

      const ovDefault = await expectJson<{
        organizations: {
          total: number;
          active: number;
          disabled: number;
          personal_total: number;
          team_total: number;
          internal_total: number;
          frozen_debt: number;
        };
        usd_summary: {
          net_customer_revenue_usd_atoms: string;
          supplier_cost_usd_atoms: string;
          gross_margin_usd_atoms: string;
        };
      }>(await sendHttp(r.adminOrigin, "GET", "/admin/v1/dashboard/overview", r.adminCookie), 200);
      expect(ovDefault.organizations).toEqual({
        total: 3,
        active: 3,
        disabled: 0,
        personal_total: 2,
        team_total: 1,
        internal_total: 1,
        frozen_debt: 0,
      });
      expect(ovDefault.usd_summary.net_customer_revenue_usd_atoms).toBe("10000000");
      expect(ovDefault.usd_summary.supplier_cost_usd_atoms).toBe("3000000");
      expect(ovDefault.usd_summary.gross_margin_usd_atoms).toBe("7000000");

      const ovInternal = await expectJson<{
        organizations: { total: number; frozen_debt: number };
        usd_summary: {
          net_customer_revenue_usd_atoms: string;
          supplier_cost_usd_atoms: string;
        };
      }>(
        await sendHttp(
          r.adminOrigin,
          "GET",
          "/admin/v1/dashboard/overview?include_internal=true",
          r.adminCookie,
        ),
        200,
      );
      expect(ovInternal.organizations.total).toBe(4);
      expect(ovInternal.organizations.frozen_debt).toBe(1);
      expect(ovInternal.usd_summary.net_customer_revenue_usd_atoms).toBe("20000000");
      expect(ovInternal.usd_summary.supplier_cost_usd_atoms).toBe("7000000");

      const tsDefault = await expectJson<{
        totals: { net_revenue_reporting_atoms: string };
        breakdown: { key: string }[];
      }>(
        await sendHttp(
          r.adminOrigin,
          "GET",
          "/admin/v1/analytics/timeseries?group_by=org",
          r.adminCookie,
        ),
        200,
      );
      expect(tsDefault.breakdown.some((b) => b.key === r.adminOrgId)).toBe(false);
      expect(tsDefault.totals.net_revenue_reporting_atoms).toBe("10000000");

      const tsWithInternal = await expectJson<{
        totals: { net_revenue_reporting_atoms: string };
      }>(
        await sendHttp(
          r.adminOrigin,
          "GET",
          "/admin/v1/analytics/timeseries?group_by=org&include_internal=true",
          r.adminCookie,
        ),
        200,
      );
      expect(tsWithInternal.totals.net_revenue_reporting_atoms).toBe("20000000");

      const actionItems = await expectJson<{
        counts: { frozen_debt_organizations: number; open_usage_monitor_findings: number };
      }>(
        await sendHttp(r.adminOrigin, "GET", "/admin/v1/overview/action-items", r.adminCookie),
        200,
      );
      expect(actionItems.counts.frozen_debt_organizations).toBe(0);
      expect(actionItems.counts.open_usage_monitor_findings).toBe(0);

      const p2OrgBefore = await expectJson<{ currency_locked: boolean }>(
        await sendHttp(r.clientOrigin, "GET", `/api/v1/orgs/${p2.orgId}`, p2.cookie),
        200,
      );
      expect(p2OrgBefore.currency_locked).toBe(false);

      const p1OrgAfter = await expectJson<{ currency_locked: boolean }>(
        await sendHttp(r.clientOrigin, "GET", `/api/v1/orgs/${p1.orgId}`, p1.cookie),
        200,
      );
      expect(p1OrgAfter.currency_locked).toBe(true);

      await r.db`
        INSERT INTO public.api_keys (
          id, organization_id, name, key_prefix, key_hash, enabled
        ) VALUES (
          ${fastUuidV7()}::uuid,
          ${r.adminOrgId}::uuid,
          'Internal Debug Key',
          'sk_int_dbg01',
          ${`hash-internal-${fastUuidV7()}`},
          true
        )
      `;
      const keysDefault = await expectJson<{
        items: {
          organization_id: string;
          organization_kind: string | null;
          organization_is_internal: boolean;
        }[];
        total: number;
      }>(await sendHttp(r.adminOrigin, "GET", "/admin/v1/api-keys", r.adminCookie), 200);
      expect(keysDefault.items.some((k) => k.organization_id === r.adminOrgId)).toBe(false);
      expect(keysDefault.items.some((k) => k.organization_id === p1.orgId)).toBe(true);
      expect(keysDefault.items.find((k) => k.organization_id === p1.orgId)?.organization_kind).toBe(
        "PERSONAL",
      );
      expect(
        keysDefault.items.find((k) => k.organization_id === p1.orgId)?.organization_is_internal,
      ).toBe(false);

      const keysWithInternal = await expectJson<{
        items: { organization_id: string; organization_is_internal: boolean }[];
        total: number;
      }>(
        await sendHttp(
          r.adminOrigin,
          "GET",
          "/admin/v1/api-keys?include_internal=true",
          r.adminCookie,
        ),
        200,
      );
      expect(keysWithInternal.items.some((k) => k.organization_id === r.adminOrgId)).toBe(true);
      expect(
        keysWithInternal.items.find((k) => k.organization_id === r.adminOrgId)
          ?.organization_is_internal,
      ).toBe(true);

      const keysExplicitInternalOrg = await expectJson<{
        items: { organization_id: string }[];
      }>(
        await sendHttp(
          r.adminOrigin,
          "GET",
          `/admin/v1/api-keys?organization_id=${r.adminOrgId}`,
          r.adminCookie,
        ),
        200,
      );
      expect(keysExplicitInternalOrg.items).toHaveLength(1);

      await expectJson(
        await sendHttp(r.adminOrigin, "POST", "/admin/v1/fx-rates", r.adminCookie, {
          base_currency: "USD",
          quote_currency: "CNY",
          rate_numerator: "725",
          rate_denominator: "100",
          effective_from: new Date(Date.now() - 3_600_000).toISOString(),
        }),
        201,
      );
      const cnyOrg = await expectJson<{ organization: { id: string } }>(
        await sendHttp(r.adminOrigin, "POST", "/admin/v1/orgs", r.adminCookie, {
          name: "CNY FX Corp",
          settlement_currency: "CNY",
          owner_email: "cny-fx-corp@acme.io",
          owner_password: "Password123!",
          owner_name: "CNY Owner",
        }),
        201,
      );
      await creditTopup(r.db, r.quotaGuard, {
        organizationId: cnyOrg.organization.id,
        cashAtoms: 100_000_000n,
        idempotencyKey: "v14-3-cny-seed",
        referenceType: "test_seed",
        referenceId: cnyOrg.organization.id,
      });
      const cnySettled = await settleChargeBatch(r.db, [
        {
          requestId: fastUuidV7(),
          organizationId: cnyOrg.organization.id,
          modelId: r.fixedModelId,
          channelId: r.channelId,
          operation: "chat",
          status: "SETTLED",
          customerCurrency: "CNY",
          customerCostAtoms: 72_500_000n,
          supplierCostUsdAtoms: 5_000_000n,
        },
      ]);
      for (const snap of cnySettled.orgSnapshots.values()) {
        await r.quotaGuard.syncBalance(snap);
      }
      await drainUsageDailyRollups(r.db, 50);

      const ovFx = await expectJson<{
        reporting_base_currency: string;
        revenue_by_currency: Record<
          string,
          { net_revenue_atoms: string; net_revenue_reporting_atoms: string | null }
        >;
      }>(await sendHttp(r.adminOrigin, "GET", "/admin/v1/dashboard/overview", r.adminCookie), 200);
      expect(ovFx.reporting_base_currency).toBe("USD");
      expect(ovFx.revenue_by_currency.USD?.net_revenue_atoms).toBe("10000000");
      expect(ovFx.revenue_by_currency.USD?.net_revenue_reporting_atoms).toBe("10000000");
      expect(ovFx.revenue_by_currency.CNY?.net_revenue_atoms).toBe("72500000");
      expect(ovFx.revenue_by_currency.CNY?.net_revenue_reporting_atoms).toBe("10000000");

      await r.assertCleanConservation();
    } finally {
      await r.stop();
    }
  }, 45_000);
});
