import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  activateOrResetSubscription,
  auditBillingConservation,
  grantCredit,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { expectJson } from "./v6-console-test-harness.ts";
import { registerV10P1P2Tests } from "./v6-operational-completeness-cases.ts";
import {
  sendHttp,
  startV10Fixture,
  type V10Fixture,
} from "./v6-operational-completeness-fixture.ts";

let f!: V10Fixture;

beforeAll(async () => {
  f = await startV10Fixture();
}, 30_000);

afterAll(async () => {
  await f?.stop();
});

describe("V10 operational completeness deterministic acceptance (V10-1 .. V10-12)", () => {
  test("V10-1: client & admin subscription cancel zeros remaining atoms with 0 conservation drift", async () => {
    const owner = await f.registerClient("v10-sub-owner@example.com", "Sub Owner");
    const member = await f.registerClient("v10-sub-member@example.com", "Sub Member");
    const teamOrgId = (
      await expectJson<{ organization: { id: string } }>(
        await sendHttp(f.clientOrigin, "POST", "/api/v1/orgs", owner.cookie, {
          name: "Sub Team",
          settlement_currency: "USD",
        }),
        201,
      )
    ).organization.id;
    await f.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${teamOrgId}::uuid, ${member.user.id}::uuid, 'MEMBER')
    `;

    const planId = (
      await expectJson<{ plan: { id: string } }>(
        await sendHttp(f.adminOrigin, "POST", "/admin/v1/plans", f.adminCookie, {
          code: "v10-pro-usd",
          name: "V10 Pro",
          currency: "USD",
          billing_cycle: "MONTHLY",
          price_fiat_cents: 2000,
          price_fiat_currency: "USD",
          allowance_atoms: "25000000000",
          reset_interval: "MONTHLY",
          enabled: true,
        }),
        201,
      )
    ).plan.id;

    const nowIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
    await activateOrResetSubscription(f.db, f.quotaGuard, {
      organizationId: teamOrgId,
      planId,
      allowanceAtoms: 25_000_000_000n,
      periodStart: nowIso,
      periodEnd: endIso,
      nextAllowanceResetAt: endIso,
      idempotencyKey: `v10-sub-act:${teamOrgId}`,
    });
    await f.settleOne({
      requestId: fastUuidV7(),
      organizationId: teamOrgId,
      modelId: f.modelId,
      operation: "chat",
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: 5_000_000_000n,
      supplierCostUsdAtoms: 2_500_000_000n,
    });

    expect((await f.quotaGuard.inspectOrgState(teamOrgId))?.availAtoms).toBe(20_000_000_000n);
    expect(
      (
        await sendHttp(
          f.clientOrigin,
          "POST",
          `/api/v1/orgs/${teamOrgId}/subscription/cancel`,
          member.cookie,
          { reason: "member_try" },
        )
      ).status,
    ).toBe(403);

    const cancelled = await expectJson<{
      subscription_id: string;
      status: string;
      expired_atoms: string;
      available_atoms: string;
    }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${teamOrgId}/subscription/cancel`,
        owner.cookie,
        { reason: "self_cancel" },
      ),
      200,
    );
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.expired_atoms).toBe("20000000000");
    expect(cancelled.available_atoms).toBe("0");
    expect((await f.quotaGuard.inspectOrgState(teamOrgId))?.availAtoms).toBe(0n);

    const [subRow] = await f.db<{ status: string; remaining_atoms: string }[]>`
      SELECT status, remaining_atoms::text FROM public.subscriptions WHERE id = ${cancelled.subscription_id}::uuid
    `;
    expect(subRow).toEqual({ status: "CANCELLED", remaining_atoms: "0" });

    const [txRow] = await f.db<{ sub_delta_atoms: string }[]>`
      SELECT sub_delta_atoms::text
      FROM public.wallet_transactions
      WHERE subscription_id = ${cancelled.subscription_id}::uuid AND kind = 'SUBSCRIPTION_EXPIRE'
    `;
    expect(txRow?.sub_delta_atoms).toBe("-20000000000");

    const secondErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${teamOrgId}/subscription/cancel`,
        owner.cookie,
        {},
      ),
      409,
    );
    expect(secondErr.error.code).toBe("subscription_not_active");

    const ownerSub = await activateOrResetSubscription(f.db, f.quotaGuard, {
      organizationId: owner.organization.id,
      planId,
      allowanceAtoms: 25_000_000_000n,
      periodStart: nowIso,
      periodEnd: endIso,
      nextAllowanceResetAt: endIso,
      idempotencyKey: `v10-sub-act:${owner.organization.id}`,
    });
    const adminList = await expectJson<{ items: { id: string }[] }>(
      await sendHttp(f.adminOrigin, "GET", "/admin/v1/subscriptions?status=ACTIVE", f.adminCookie),
      200,
    );
    expect(adminList.items.some((s) => s.id === ownerSub.subscriptionId)).toBe(true);

    const adminCancelled = await expectJson<{ status: string; expired_atoms: string }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/subscriptions/${ownerSub.subscriptionId}/cancel`,
        f.adminCookie,
        { reason: "admin_force" },
      ),
      200,
    );
    expect(adminCancelled.status).toBe("CANCELLED");
    expect(adminCancelled.expired_atoms).toBe("25000000000");

    const conservation = await auditBillingConservation(f.db, f.quotaGuard);
    expect(conservation.ok).toBe(true);
    expect(conservation.violations.length).toBe(0);
  });

  test("V10-2: redeem code update guard & immediate expire blocks subsequent claims", async () => {
    const u1 = await f.registerClient("v10-rc1@example.com", "RC1");
    const u2 = await f.registerClient("v10-rc2@example.com", "RC2");
    const u3 = await f.registerClient("v10-rc3@example.com", "RC3");

    const created = await expectJson<{ code: string; redeem_code: { id: string } }>(
      await sendHttp(f.adminOrigin, "POST", "/admin/v1/redeem-codes", f.adminCookie, {
        code: "V10LAUNCH",
        currency: "USD",
        grant_atoms: "5000000000",
        max_uses: 10,
      }),
      201,
    );

    await expectJson(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${u1.organization.id}/redeem`,
        u1.cookie,
        {
          code: created.code,
        },
      ),
      200,
    );
    await expectJson(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${u2.organization.id}/redeem`,
        u2.cookie,
        {
          code: created.code,
        },
      ),
      200,
    );

    const badPatchErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.adminOrigin,
        "PATCH",
        `/admin/v1/redeem-codes/${created.redeem_code.id}`,
        f.adminCookie,
        { max_uses: 1 },
      ),
      400,
    );
    expect(badPatchErr.error.code).toBe("max_uses_below_used_count");

    const patched = await expectJson<{ redeem_code: { max_uses: number } }>(
      await sendHttp(
        f.adminOrigin,
        "PATCH",
        `/admin/v1/redeem-codes/${created.redeem_code.id}`,
        f.adminCookie,
        { max_uses: 5 },
      ),
      200,
    );
    expect(patched.redeem_code.max_uses).toBe(5);

    const expired = await expectJson<{ redeem_code: { expires_at: string | null } }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/redeem-codes/${created.redeem_code.id}/expire`,
        f.adminCookie,
        {},
      ),
      200,
    );
    expect(expired.redeem_code.expires_at).not.toBeNull();

    const blockedErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${u3.organization.id}/redeem`,
        u3.cookie,
        {
          code: created.code,
        },
      ),
      409,
    );
    expect(blockedErr.error.code).toBe("redeem_code_expired");

    const [u3Grants] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.wallet_grants WHERE organization_id = ${u3.organization.id}::uuid
    `;
    expect(Number(u3Grants?.cnt ?? "0")).toBe(0);

    const repeatErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/redeem-codes/${created.redeem_code.id}/expire`,
        f.adminCookie,
        {},
      ),
      409,
    );
    expect(repeatErr.error.code).toBe("redeem_code_already_expired");
  });

  test("V10-3: dynamic payment providers endpoint reflects exactly configured adapters", async () => {
    const body = await expectJson<{
      providers: { id: string; enabled: boolean }[];
      enabled_providers: string[];
    }>(await sendHttp(f.clientOrigin, "GET", "/api/v1/payments/providers"), 200);
    expect(body.providers.length).toBe(4);
    expect(body.enabled_providers).toEqual(["stripe", "epay"]);
    expect(body.providers.find((p) => p.id === "alipay")?.enabled).toBe(false);
    expect(body.providers.find((p) => p.id === "wechat")?.enabled).toBe(false);
  });

  test("V10-4: conservation API reports 0 violations on healthy ledger and detects 123-atom drift", async () => {
    const okBody = await expectJson<{
      ok: boolean;
      invariants_checked: number;
      violation_count: number;
      metrics: { i1_cash_drift_atoms: string };
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        "/admin/v1/billing/conservation?include_redis=true",
        f.adminCookie,
      ),
      200,
    );
    expect(okBody.ok).toBe(true);
    expect(okBody.invariants_checked).toBe(6);
    expect(okBody.violation_count).toBe(0);
    expect(okBody.metrics.i1_cash_drift_atoms).toBe("0");

    const pgOnly = await expectJson<{ ok: boolean; invariants_checked: number }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        "/admin/v1/billing/conservation?include_redis=false",
        f.adminCookie,
      ),
      200,
    );
    expect(pgOnly.ok).toBe(true);
    expect(pgOnly.invariants_checked).toBe(5);

    const [anyWallet] = await f.db<{ organization_id: string }[]>`
      SELECT organization_id FROM public.wallets LIMIT 1
    `;
    const targetOrgId = anyWallet!.organization_id;
    try {
      await f.db`UPDATE public.wallets SET cash_atoms = cash_atoms + 123 WHERE organization_id = ${targetOrgId}::uuid`;
      const driftBody = await expectJson<{
        ok: boolean;
        violation_count: number;
        metrics: { i1_cash_drift_atoms: string };
      }>(
        await sendHttp(
          f.adminOrigin,
          "GET",
          "/admin/v1/billing/conservation?include_redis=false",
          f.adminCookie,
        ),
        200,
      );
      expect(driftBody.ok).toBe(false);
      expect(driftBody.violation_count).toBeGreaterThanOrEqual(1);
      expect(driftBody.metrics.i1_cash_drift_atoms).toBe("123");
    } finally {
      await f.db`UPDATE public.wallets SET cash_atoms = cash_atoms - 123 WHERE organization_id = ${targetOrgId}::uuid`;
    }

    const restored = await expectJson<{ ok: boolean; violation_count: number }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        "/admin/v1/billing/conservation?include_redis=true",
        f.adminCookie,
      ),
      200,
    );
    expect(restored.ok).toBe(true);
    expect(restored.violation_count).toBe(0);
  });

  test("V10-5: route request_policy & retry_policy persist, bump epoch, and enforce strict vs compat on Gateway", async () => {
    const user = await f.registerClient("v10-route-policy@example.com", "Route User");
    await grantCredit(f.db, f.quotaGuard, {
      organizationId: user.organization.id,
      source: "ADMIN_GRANT",
      amountAtoms: 50_000_000_000n,
      idempotencyKey: `v10-route-grant:${user.organization.id}`,
    });
    const secretKey = (
      await expectJson<{ secret_key: string }>(
        await sendHttp(
          f.clientOrigin,
          "POST",
          `/api/v1/orgs/${user.organization.id}/api-keys`,
          user.cookie,
          { name: "route-test-key" },
        ),
        201,
      )
    ).secret_key;

    const epochBefore = await f.quotaGuard.getConfigEpoch();
    const strictRoute = await expectJson<{
      route: {
        request_policy: { conversion_mode?: string; blocked_parameters?: string[] };
        retry_policy: { max_attempts?: number; connect_timeout_ms?: number };
      };
    }>(
      await sendHttp(f.adminOrigin, "PATCH", `/admin/v1/routes/${f.routeId}`, f.adminCookie, {
        request_policy: { conversion_mode: "strict", blocked_parameters: ["seed"] },
        retry_policy: { max_attempts: 2, connect_timeout_ms: 4000 },
      }),
      200,
    );
    expect(strictRoute.route.request_policy.conversion_mode).toBe("strict");
    expect(strictRoute.route.request_policy.blocked_parameters).toEqual(["seed"]);
    expect(strictRoute.route.retry_policy.max_attempts).toBe(2);
    expect(strictRoute.route.retry_policy.connect_timeout_ms).toBe(4000);
    expect(await f.quotaGuard.getConfigEpoch()).toBeGreaterThan(epochBefore);
    await f.gateway.deps.snapshotStore.reload();

    const strictInclude = await fetch(`${f.gatewayOrigin}/v1/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: f.modelPublicId,
        input: "hello",
        include: ["reasoning.encrypted_content"],
      }),
    });
    expect(strictInclude.status).toBe(422);

    const blockedSeed = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: f.modelPublicId,
        messages: [{ role: "user", content: "hi" }],
        seed: 42,
      }),
    });
    expect([400, 422]).toContain(blockedSeed.status);

    await expectJson(
      await sendHttp(f.adminOrigin, "PATCH", `/admin/v1/routes/${f.routeId}`, f.adminCookie, {
        request_policy: { conversion_mode: "compat" },
      }),
      200,
    );
    await f.gateway.deps.snapshotStore.reload();

    const compatInclude = await fetch(`${f.gatewayOrigin}/v1/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: f.modelPublicId,
        input: "hello",
        include: ["reasoning.encrypted_content"],
      }),
    });
    expect(compatInclude.status).toBe(200);
    await f.gateway.deps.settlementBatcher.drain();
  });

  test("V10-6: admin global invoice CSV escapes formulas and void transitions ISSUED -> VOID once", async () => {
    const user = await f.registerClient("v10-inv@example.com", "Invoice Org");
    const orderId = fastUuidV7();
    const invoiceId = fastUuidV7();
    await f.db`
      INSERT INTO public.payment_orders (
        id, organization_id, kind, provider, fiat_currency, fiat_amount_cents,
        credit_currency, credit_atoms, bonus_atoms, status, paid_at
      )
      VALUES (
        ${orderId}::uuid, ${user.organization.id}::uuid, 'TOPUP', 'stripe', 'USD', 5000,
        'USD', 50000000000, 0, 'PAID', now()
      )
    `;
    await f.db`
      INSERT INTO public.invoices (
        id, organization_id, payment_order_id, invoice_number, currency, amount_cents, status, billing_profile
      )
      VALUES (
        ${invoiceId}::uuid, ${user.organization.id}::uuid, ${orderId}::uuid, 'INV-V10-001', 'USD', 5000, 'ISSUED',
        ${f.db.json({ legal_name: "=CMD|test", tax_id: "TX-1" })}
      )
    `;

    const csvRes = await sendHttp(
      f.adminOrigin,
      "GET",
      `/admin/v1/invoices/export.csv?organization_id=${user.organization.id}`,
      f.adminCookie,
    );
    expect(csvRes.status).toBe(200);
    const lines = (await csvRes.text()).trim().split(/\r?\n/);
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain("'=CMD|test");

    const voided = await expectJson<{ invoice: { status: string } }>(
      await sendHttp(f.adminOrigin, "POST", `/admin/v1/invoices/${invoiceId}/void`, f.adminCookie, {
        reason: "reissue_with_new_tax_id",
      }),
      200,
    );
    expect(voided.invoice.status).toBe("VOID");

    const [auditRow] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt
      FROM public.admin_audit_logs
      WHERE action = 'invoice.void' AND target_id = ${invoiceId}
    `;
    expect(Number(auditRow?.cnt ?? "0")).toBe(1);

    const secondVoidErr = await expectJson<{ error: { code: string } }>(
      await sendHttp(f.adminOrigin, "POST", `/admin/v1/invoices/${invoiceId}/void`, f.adminCookie, {
        reason: "duplicate",
      }),
      409,
    );
    expect(secondVoidErr.error.code).toBe("invoice_already_void");
  });

  registerV10P1P2Tests(() => f);
});
