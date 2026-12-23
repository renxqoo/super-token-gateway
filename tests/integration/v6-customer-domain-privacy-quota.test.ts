import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { activateOrResetSubscription, creditTopup } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { expectJson } from "./v6-console-test-harness.ts";
import {
  expectErrCode,
  sendHttp,
  startV14Harness,
  type V14Harness,
} from "./v6-customer-domain-fixture.ts";
import { waitFor } from "./v6-test-infra.ts";

let h!: V14Harness;

beforeAll(async () => {
  h = await startV14Harness("priv");
}, 40_000);

afterAll(async () => {
  await h?.stop();
});

describe("V14-6 ~ V14-8: enterprise MEMBER privacy boundary, Model 1 multi-currency quota isolation & self-leave", () => {
  test("V14-6a~6d: 12 sensitive endpoints strictly 403 for MEMBER, 12/12 200 for OWNER/ADMIN, and self-scoped isolation", async () => {
    const [owner, admin, member1, member2] = await Promise.all([
      h.registerUser("v14-6-owner@example.com", "Ent Owner", "USD"),
      h.registerUser("v14-6-admin@example.com", "Ent Admin", "USD"),
      h.registerUser("v14-6-m1@example.com", "Member One", "USD"),
      h.registerUser("v14-6-m2@example.com", "Member Two", "USD"),
    ]);

    const orgE = (
      await expectJson<{ organization: { id: string } }>(
        await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
          name: "Privacy Corp",
          settlement_currency: "USD",
          owner_email: "v14-6-owner@example.com",
        }),
        201,
      )
    ).organization.id;

    await h.db`
      INSERT INTO public.org_members (organization_id, user_id, role) VALUES
        (${orgE}::uuid, ${admin.userId}::uuid, 'ADMIN'),
        (${orgE}::uuid, ${member1.userId}::uuid, 'MEMBER'),
        (${orgE}::uuid, ${member2.userId}::uuid, 'MEMBER')
    `;

    await creditTopup(h.db, h.quotaGuard, {
      organizationId: orgE,
      cashAtoms: 499_000_000_000n,
      idempotencyKey: `v14-6-topup-${orgE}`,
      referenceType: "test_seed",
      referenceId: orgE,
    });

    const orderId = fastUuidV7();
    await h.db`
      INSERT INTO public.payment_orders (
        id, organization_id, kind, provider, external_id,
        fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms, status, paid_at
      ) VALUES (
        ${orderId}::uuid, ${orgE}::uuid, 'TOPUP', 'stripe', 'cs_v14_6_secret',
        'USD', 50000, 'USD', 500000000000, 0, 'PAID', now()
      )
    `;
    await h.db`
      INSERT INTO public.invoices (
        id, organization_id, payment_order_id, invoice_number,
        currency, amount_cents, status, billing_profile
      ) VALUES (
        ${fastUuidV7()}::uuid, ${orgE}::uuid, ${orderId}::uuid, 'INV-V14-6-0001',
        'USD', 50000, 'ISSUED',
        ${h.db.json({ legal_name: "Privacy Corp LLC", tax_id: "91110000SECRET" })}
      )
    `;
    const plan = await expectJson<{ plan: { id: string } }>(
      await sendHttp(h.adminOrigin, "POST", "/admin/v1/plans", h.adminCookie, {
        code: "v14-6-plan",
        name: "V14-6 Plan",
        currency: "USD",
        billing_cycle: "MONTHLY",
        price_fiat_cents: 1000,
        price_fiat_currency: "USD",
        allowance_atoms: "1000000000",
        reset_interval: "MONTHLY",
        enabled: true,
      }),
      201,
    );
    const nowIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 30 * 86_400_000).toISOString();
    await activateOrResetSubscription(h.db, h.quotaGuard, {
      organizationId: orgE,
      planId: plan.plan.id,
      allowanceAtoms: 1_000_000_000n,
      periodStart: nowIso,
      periodEnd: endIso,
      nextAllowanceResetAt: endIso,
      idempotencyKey: `v14-6-sub-${orgE}`,
    });
    await expectJson(
      await sendHttp(h.clientOrigin, "PUT", `/api/v1/orgs/${orgE}/billing-profile`, owner.cookie, {
        legal_name: "Privacy Corp LLC",
        tax_id: "91110000SECRET",
        billing_email: "finance-secret@privacy.io",
      }),
      200,
    );
    await expectJson(
      await sendHttp(h.clientOrigin, "POST", `/api/v1/orgs/${orgE}/alerts`, owner.cookie, {
        kind: "LOW_BALANCE",
        threshold_atoms: "1000000000",
        webhook_url: "https://hooks.privacy-secret.example/v14",
        enabled: true,
      }),
      201,
    );

    await expectJson(
      await sendHttp(h.clientOrigin, "POST", `/api/v1/orgs/${orgE}/allocations`, owner.cookie, {
        user_id: member1.userId,
        allocated_atoms: "10000000",
        reason: "M1 budget",
      }),
      201,
    );
    await expectJson(
      await sendHttp(h.clientOrigin, "POST", `/api/v1/orgs/${orgE}/allocations`, owner.cookie, {
        user_id: member2.userId,
        allocated_atoms: "20000000",
        reason: "M2 budget",
      }),
      201,
    );

    const kM1 = await h.createKey(orgE, member1.cookie, "Key M1");
    const kM2 = await h.createKey(orgE, member2.cookie, "Key M2");
    expect(kM1.memberUserId).toBe(member1.userId);
    expect(kM2.memberUserId).toBe(member2.userId);

    await expectJson(
      await sendHttp(h.adminOrigin, "PUT", "/admin/v1/rate-limit-overrides", h.adminCookie, {
        scope_type: "ORG",
        scope_id: orgE,
        model_id: h.fixedModelId,
        rpm_limit: 500,
      }),
      200,
    );
    await expectJson(
      await sendHttp(h.adminOrigin, "PUT", "/admin/v1/rate-limit-overrides", h.adminCookie, {
        scope_type: "API_KEY",
        scope_id: kM1.id,
        model_id: h.fixedModelId,
        rpm_limit: 60,
      }),
      200,
    );
    await expectJson(
      await sendHttp(h.adminOrigin, "PUT", "/admin/v1/rate-limit-overrides", h.adminCookie, {
        scope_type: "API_KEY",
        scope_id: kM2.id,
        model_id: h.fixedModelId,
        rpm_limit: 90,
      }),
      200,
    );

    for (let i = 0; i < 2; i++) {
      const gw = await h.callFixedChat(kM2.secretKey);
      expect(gw.status).toBe(200);
      await gw.arrayBuffer();
    }
    await h.gateway.deps.settlementBatcher.drain();
    await waitFor(async () => {
      const [row] = await h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.usage_charges
        WHERE organization_id = ${orgE}::uuid AND member_user_id = ${member2.userId}::uuid
      `;
      return Number(row?.cnt ?? "0") === 2 ? true : null;
    }, 5_000);

    const sensitivePaths = [
      `/api/v1/orgs/${orgE}/wallet`,
      `/api/v1/orgs/${orgE}/transactions`,
      `/api/v1/orgs/${orgE}/orders`,
      `/api/v1/orgs/${orgE}/invoices`,
      `/api/v1/orgs/${orgE}/subscription`,
      `/api/v1/orgs/${orgE}/referrals`,
      `/api/v1/orgs/${orgE}/billing-profile`,
      `/api/v1/orgs/${orgE}/members`,
      `/api/v1/orgs/${orgE}/invitations`,
      `/api/v1/orgs/${orgE}/alerts`,
      `/api/v1/orgs/${orgE}/alerts/deliveries`,
      `/api/v1/orgs/${orgE}/audit-logs`,
    ];
    expect(sensitivePaths).toHaveLength(12);

    for (const p of sensitivePaths) {
      const res = await sendHttp(h.clientOrigin, "GET", p, member1.cookie);
      expect(res.status, p).toBe(403);
      const text = await res.text();
      expect(text).not.toContain("500000000000");
      expect(text).not.toContain("91110000SECRET");
      expect(text).not.toContain("finance-secret@privacy.io");
      expect(text).not.toContain("hooks.privacy-secret.example");
      const parsed = JSON.parse(text) as { error: { code: string } };
      expect(parsed.error.code).toBe("forbidden");
    }

    const m1ByMember = await expectJson<{
      budget_summary?: unknown;
      items: { user_id: string }[];
    }>(
      await sendHttp(h.clientOrigin, "GET", `/api/v1/orgs/${orgE}/usage/by-member`, member1.cookie),
      200,
    );
    expect(m1ByMember.budget_summary).toBeUndefined();
    expect(m1ByMember.items.map((x) => x.user_id)).toEqual([member1.userId]);

    const m1Orgs = await expectJson<{
      items: {
        id: string;
        kind: string;
        member_role: string;
        wallet_available_atoms: string | null;
        my_allocation: {
          allocated_atoms: string;
          spent_atoms: string;
          remaining_atoms: string;
        } | null;
      }[];
    }>(await sendHttp(h.clientOrigin, "GET", "/api/v1/orgs", member1.cookie), 200);
    const m1Ent = m1Orgs.items.find((x) => x.id === orgE)!;
    expect(m1Ent.member_role).toBe("MEMBER");
    expect(m1Ent.wallet_available_atoms).toBeNull();
    expect(m1Ent.my_allocation).toMatchObject({
      allocated_atoms: "10000000",
      spent_atoms: "0",
      remaining_atoms: "10000000",
    });
    const m1Per = m1Orgs.items.find((x) => x.id === member1.orgId)!;
    expect(m1Per.kind).toBe("PERSONAL");
    expect(m1Per.wallet_available_atoms).not.toBeNull();
    expect(m1Per.my_allocation).toBeNull();

    const m1Allocs = await expectJson<{
      items: { user_id: string }[];
      budget_summary?: unknown;
    }>(
      await sendHttp(h.clientOrigin, "GET", `/api/v1/orgs/${orgE}/allocations`, member1.cookie),
      200,
    );
    expect(m1Allocs.budget_summary).toBeUndefined();
    expect(m1Allocs.items).toHaveLength(1);
    expect(m1Allocs.items[0]!.user_id).toBe(member1.userId);

    const m1Keys = await expectJson<{ items: { id: string }[] }>(
      await sendHttp(h.clientOrigin, "GET", `/api/v1/orgs/${orgE}/api-keys`, member1.cookie),
      200,
    );
    expect(m1Keys.items.map((x) => x.id)).toEqual([kM1.id]);

    const m1Overrides = await expectJson<{
      items: { api_key_id: string | null; scope_type: string }[];
    }>(
      await sendHttp(
        h.clientOrigin,
        "GET",
        `/api/v1/orgs/${orgE}/rate-limit-overrides`,
        member1.cookie,
      ),
      200,
    );
    expect(m1Overrides.items).toHaveLength(1);
    expect(m1Overrides.items[0]!.scope_type).toBe("API_KEY");
    expect(m1Overrides.items[0]!.api_key_id).toBe(kM1.id);

    const m1Usage = await expectJson<{ items: { member_user_id: string | null }[] }>(
      await sendHttp(h.clientOrigin, "GET", `/api/v1/orgs/${orgE}/usage`, member1.cookie),
      200,
    );
    expect(m1Usage.items.filter((x) => x.member_user_id === member2.userId)).toHaveLength(0);

    const m1Summary = await expectJson<{ totals: { request_count: string } }>(
      await sendHttp(h.clientOrigin, "GET", `/api/v1/orgs/${orgE}/usage/summary`, member1.cookie),
      200,
    );
    expect(m1Summary.totals.request_count).toBe("0");

    const m1Logs = await expectJson<{ items: { api_key_id: string | null }[] }>(
      await sendHttp(h.clientOrigin, "GET", `/api/v1/orgs/${orgE}/request-logs`, member1.cookie),
      200,
    );
    expect(m1Logs.items.filter((x) => x.api_key_id === kM2.id)).toHaveLength(0);

    for (const [label, cookie] of [
      ["OWNER", owner.cookie],
      ["ADMIN", admin.cookie],
    ] as const) {
      for (const p of sensitivePaths) {
        const res = await sendHttp(h.clientOrigin, "GET", p, cookie);
        expect(res.status, `${label} ${p}`).toBe(200);
        await res.arrayBuffer();
      }
      const orgsView = await expectJson<{
        items: { id: string; wallet_available_atoms: string | null }[];
      }>(await sendHttp(h.clientOrigin, "GET", "/api/v1/orgs", cookie), 200);
      expect(orgsView.items.find((x) => x.id === orgE)?.wallet_available_atoms).toBe(
        "499999800000",
      );
    }

    await h.assertCleanConservation();
  });

  test("V14-7a~7c & V14-8a: Model 1 multi-currency zero transfer, zero cross-charge, quota exhaustion/revoke <=1s, and self-leave cascade", async () => {
    const [u, e1Owner, e2Owner] = await Promise.all([
      h.registerUser("v14-7-u@example.com", "Dual Account Dev", "USD"),
      h.registerUser("v14-7-e1@example.com", "E1 Owner", "POINTS"),
      h.registerUser("v14-7-e2@example.com", "E2 Owner", "CNY"),
    ]);

    const orgP = u.orgId;
    await creditTopup(h.db, h.quotaGuard, {
      organizationId: orgP,
      cashAtoms: 10_000_000_000n,
      idempotencyKey: `v14-7-topup-p-${orgP}`,
      referenceType: "test_seed",
      referenceId: orgP,
    });

    const orgE1 = (
      await expectJson<{ organization: { id: string } }>(
        await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
          name: "Enterprise E1 Points",
          settlement_currency: "POINTS",
          owner_email: "v14-7-e1@example.com",
        }),
        201,
      )
    ).organization.id;
    const orgE2 = (
      await expectJson<{ organization: { id: string } }>(
        await sendHttp(h.adminOrigin, "POST", "/admin/v1/orgs", h.adminCookie, {
          name: "Enterprise E2 CNY",
          settlement_currency: "CNY",
          owner_email: "v14-7-e2@example.com",
        }),
        201,
      )
    ).organization.id;

    await creditTopup(h.db, h.quotaGuard, {
      organizationId: orgE1,
      cashAtoms: 1_000_000_000n,
      idempotencyKey: `v14-7-topup-e1-${orgE1}`,
      referenceType: "test_seed",
      referenceId: orgE1,
    });
    await creditTopup(h.db, h.quotaGuard, {
      organizationId: orgE2,
      cashAtoms: 500_000_000n,
      idempotencyKey: `v14-7-topup-e2-${orgE2}`,
      referenceType: "test_seed",
      referenceId: orgE2,
    });

    await h.db`
      INSERT INTO public.org_members (organization_id, user_id, role) VALUES
        (${orgE1}::uuid, ${u.userId}::uuid, 'MEMBER'),
        (${orgE2}::uuid, ${u.userId}::uuid, 'MEMBER')
    `;

    const allocE1 = (
      await expectJson<{ allocation: { id: string } }>(
        await sendHttp(
          h.clientOrigin,
          "POST",
          `/api/v1/orgs/${orgE1}/allocations`,
          e1Owner.cookie,
          {
            user_id: u.userId,
            allocated_atoms: "300000",
            reason: "E1 3 calls",
          },
        ),
        201,
      )
    ).allocation.id;
    await expectJson(
      await sendHttp(h.clientOrigin, "POST", `/api/v1/orgs/${orgE2}/allocations`, e2Owner.cookie, {
        user_id: u.userId,
        allocated_atoms: "100000000",
        reason: "E2 CNY quota",
      }),
      201,
    );

    const readCash = async (orgId: string) => {
      const [row] = await h.db<{ cash_atoms: string }[]>`
        SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${orgId}::uuid
      `;
      return BigInt(row!.cash_atoms);
    };

    expect(await readCash(orgE1)).toBe(1_000_000_000n);
    expect(await readCash(orgP)).toBe(10_000_000_000n);
    expect(await readCash(orgE2)).toBe(500_000_000n);

    const kP = await h.createKey(orgP, u.cookie, "Key Personal");
    const kE1 = await h.createKey(orgE1, u.cookie, "Key E1");
    const kE2 = await h.createKey(orgE2, u.cookie, "Key E2");

    for (let i = 0; i < 2; i++) {
      const res = await h.callFixedChat(kP.secretKey);
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    await h.gateway.deps.settlementBatcher.drain();
    const cashPAfterKP = await readCash(orgP);
    expect(cashPAfterKP).toBe(9_999_800_000n);
    expect(await readCash(orgE1)).toBe(1_000_000_000n);
    expect(await readCash(orgE2)).toBe(500_000_000n);

    for (let i = 0; i < 3; i++) {
      const res = await h.callFixedChat(kE1.secretKey);
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    await h.gateway.deps.settlementBatcher.drain();
    await expectErrCode(await h.callFixedChat(kE1.secretKey), 402, "member_allocation_exceeded");

    expect(await readCash(orgE1)).toBe(999_700_000n);
    const [e1AllocRow] = await h.db<{ spent_atoms: string }[]>`
      SELECT spent_atoms::text FROM public.enterprise_member_allocations WHERE id = ${allocE1}::uuid
    `;
    expect(BigInt(e1AllocRow!.spent_atoms)).toBe(300_000n);
    expect(await readCash(orgP)).toBe(cashPAfterKP);

    await expectJson(
      await sendHttp(
        h.clientOrigin,
        "PATCH",
        `/api/v1/orgs/${orgE1}/allocations/${allocE1}`,
        e1Owner.cookie,
        { allocated_atoms: "500000" },
      ),
      200,
    );
    const revokeStart = Date.now();
    await expectJson(
      await sendHttp(
        h.clientOrigin,
        "DELETE",
        `/api/v1/orgs/${orgE1}/allocations/${allocE1}`,
        e1Owner.cookie,
      ),
      200,
    );

    await waitFor(async () => {
      const probe = await h.callFixedChat(kE1.secretKey);
      const ok = probe.status === 402;
      await probe.arrayBuffer();
      return ok ? true : null;
    }, 1_000);
    expect(Date.now() - revokeStart).toBeLessThanOrEqual(1_000);

    for (let i = 0; i < 5; i++) {
      await expectErrCode(await h.callFixedChat(kE1.secretKey), 402, "member_allocation_exceeded");
    }
    expect(await readCash(orgE1)).toBe(999_700_000n);

    for (let i = 0; i < 5; i++) {
      const rP = await h.callFixedChat(kP.secretKey);
      expect(rP.status).toBe(200);
      await rP.arrayBuffer();
      const rE2 = await h.callFixedChat(kE2.secretKey);
      expect(rE2.status).toBe(200);
      await rE2.arrayBuffer();
    }
    await h.assertCleanConservation();

    const leaveStart = Date.now();
    const leaveBody = await expectJson<{ removed: boolean }>(
      await sendHttp(
        h.clientOrigin,
        "DELETE",
        `/api/v1/orgs/${orgE2}/members/${u.userId}`,
        u.cookie,
      ),
      200,
    );
    expect(leaveBody.removed).toBe(true);

    const [e2Keys, e2Allocs, e2Members] = await Promise.all([
      h.db<{ enabled: boolean; revoked_at: string | null }[]>`
        SELECT enabled, revoked_at::text FROM public.api_keys
        WHERE id = ${kE2.id}::uuid
      `,
      h.db<{ revoked_at: string | null }[]>`
        SELECT revoked_at::text FROM public.enterprise_member_allocations
        WHERE organization_id = ${orgE2}::uuid AND user_id = ${u.userId}::uuid
      `,
      h.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.org_members
        WHERE organization_id = ${orgE2}::uuid AND user_id = ${u.userId}::uuid
      `,
    ]);
    expect(e2Keys.every((k) => !k.enabled && k.revoked_at !== null)).toBe(true);
    expect(e2Keys.length).toBe(0);
    expect(e2Allocs.length).toBeGreaterThanOrEqual(1);
    for (const a of e2Allocs) {
      expect(a.revoked_at).not.toBeNull();
    }
    expect(Number(e2Members[0]!.cnt)).toBe(0);

    const uOrgsAfterLeave = await expectJson<{ items: { id: string }[] }>(
      await sendHttp(h.clientOrigin, "GET", "/api/v1/orgs", u.cookie),
      200,
    );
    expect(uOrgsAfterLeave.items.some((x) => x.id === orgE2)).toBe(false);

    await waitFor(async () => {
      const res = await h.callFixedChat(kE2.secretKey);
      const status = res.status;
      await res.arrayBuffer();
      return status === 401 ? true : null;
    }, 1_000);
    expect(Date.now() - leaveStart).toBeLessThanOrEqual(1_000);

    const pStillOk = await h.callFixedChat(kP.secretKey);
    expect(pStillOk.status).toBe(200);
    await pStillOk.arrayBuffer();

    await h.assertCleanConservation();
  }, 45_000);
});
