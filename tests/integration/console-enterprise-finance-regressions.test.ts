import { expect, test } from "bun:test";
import { adminAccess, h } from "./console-finance-fixture.ts";
import {
  accept,
  allocations,
  atoms,
  createEnterprise,
  grant,
  inference,
  inviteMember,
  issueKey,
  registerEnterpriseFixture,
} from "./console-enterprise-fixture.ts";

registerEnterpriseFixture();

test("symptom: a grant credited to an enterprise wallet cannot be assigned or consumed", async () => {
  const enterprise = await createEnterprise("grant-pool-owner@test.invalid", 0);
  const invite = await inviteMember(enterprise, "grant-pool-developer@test.invalid");
  const memberId = await accept(invite);
  const expires = new Date(Date.now() + 3600_000).toISOString();
  const path = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
  const issued = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/grants`,
    adminAccess,
    {
      external_ref: "grant-pool",
      amount_atoms: atoms(100),
      expires_at: expires,
      models: ["audit-gpt"],
      operations: ["chat"],
    },
  );
  expect(issued).toMatchObject({ status: 200, data: { available_atoms: atoms(100) } });
  const wallet = () => h.clientApi("GET", path + "/wallet", enterprise.owner.accessToken);
  expect(await wallet()).toMatchObject({ status: 200, data: { assignable_atoms: atoms(100) } });
  const key = await issueKey(enterprise.billing_account_id, invite.user.accessToken);
  expect((await inference(key, "before-grant-allocation")).status).toBe(402);
  const allocation = grant(memberId, 60);
  expect(
    await h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, allocation),
  ).toMatchObject({
    status: 201,
    data: { available_atoms: atoms(60) },
  });
  expect((await inference(key, "after-grant-allocation")).status).toBe(200);
  expect(await wallet()).toMatchObject({
    data: {
      assignable_atoms: atoms(40),
      member_available_atoms: atoms(40),
      member_spent_atoms: atoms(20),
    },
  });
  expect(
    await h.clientApi(
      "POST",
      `${allocations(enterprise)}/${allocation.operation_id}/revoke`,
      enterprise.owner.accessToken,
      { operation_id: crypto.randomUUID(), reason: "Reclaim grant" },
    ),
  ).toMatchObject({ status: 200 });
  expect(await wallet()).toMatchObject({
    data: { assignable_atoms: atoms(80), member_available_atoms: "0" },
  });
  const second = grant(memberId, 60);
  expect(
    await h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, second),
  ).toMatchObject({ status: 201 });
  const allocationList = () => h.clientApi("GET", allocations(enterprise), invite.user.accessToken);
  expect((await allocationList()).data.items).toContainEqual(
    expect.objectContaining({
      id: second.operation_id,
      status: "ACTIVE",
      expires_at: expires,
      available_atoms: atoms(60),
    }),
  );
  const [child] = await h.gwDb`
    SELECT kind, models, operations FROM public.wallet_lots WHERE enterprise_allocation_id = ${second.operation_id}
  `;
  expect(child).toEqual({ kind: "GRANT", models: ["audit-gpt"], operations: ["chat"] });
  await h.gwDb`
    UPDATE public.wallet_lots SET expires_at = clock_timestamp() - interval '1 minute'
    WHERE id = ${issued.data.lot_id} OR enterprise_source_lot_id = ${issued.data.lot_id}
  `;
  expect((await inference(key, "after-source-grant-expiry")).status).toBe(402);
  expect((await allocationList()).data.items).toContainEqual(
    expect.objectContaining({
      id: second.operation_id,
      status: "EXPIRED",
      available_atoms: "0",
    }),
  );
  expect(await wallet()).toMatchObject({
    data: { assignable_atoms: "0", member_available_atoms: "0" },
  });

  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test.each([
  [35, 60, 55, 0],
  [40, 30, 70, 20],
  [50, 21, 51, 20],
] as const)(
  "symptom: allocating %i spendable and %i restricted grant cents together loses their sources for %i cents",
  async (eligible, ineligible, allocated, spent) => {
    const enterprise = await createEnterprise(`grant-source-owner-${eligible}@test.invalid`, 0);
    const member = await inviteMember(enterprise, `grant-source-member-${eligible}@test.invalid`);
    const memberId = await accept(member);
    const sources = [];
    for (const [index, [cents, model]] of (
      [
        [eligible, "audit-gpt"],
        [ineligible, "other-model"],
      ] as const
    ).entries()) {
      const expires = new Date(Date.now() + (index + 1) * 3600_000).toISOString();
      const funded = await h.adminApi<{ lot_id: string }>(
        "POST",
        `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/grants`,
        adminAccess,
        {
          external_ref: `source-${index}`,
          amount_atoms: atoms(cents),
          expires_at: expires,
          models: [model],
          operations: ["chat"],
        },
      );
      expect(funded.status).toBe(200);
      sources.push({ id: funded.data.lot_id, model, expires });
    }
    const allocation = grant(memberId, allocated);
    const path = allocations(enterprise);
    expect(await h.clientApi("POST", path, enterprise.owner.accessToken, allocation)).toMatchObject(
      { status: 201, data: { available_atoms: atoms(allocated) } },
    );
    const children = await h.gwDb<
      {
        source: string;
        available: string;
        models: string[];
        operations: string[];
        expires_at: Date;
        kind: string;
      }[]
    >`SELECT enterprise_source_lot_id AS source, available_atoms::text AS available,
      models, operations, expires_at, kind FROM public.wallet_lots
      WHERE enterprise_allocation_id = ${allocation.operation_id}`;
    expect(children).toHaveLength(sources.length);
    for (const [index, source] of sources.entries()) {
      const child = children.find((lot) => lot.source === source.id);
      expect(child).toMatchObject({
        available: atoms(index === 0 ? eligible : allocated - eligible),
        models: [source.model],
        operations: ["chat"],
        expires_at: new Date(source.expires),
        kind: "GRANT",
      });
    }
    const key = await issueKey(enterprise.billing_account_id, member.user.accessToken);
    const consumed = await inference(key, `grant-source-use-${eligible}`);
    expect(consumed.status).toBe(spent > 0 ? 200 : 402);
    const body = await consumed.json();
    if (spent === 0)
      expect(body).toMatchObject({ error: { code: "member_allocation_insufficient" } });
    expect(
      await h.clientApi(
        "POST",
        `${path}/${allocation.operation_id}/revoke`,
        enterprise.owner.accessToken,
        { operation_id: crypto.randomUUID(), reason: "Return unused funds to their original lot" },
      ),
    ).toMatchObject({ status: 200 });
    const parents = await h.gwDb<{ id: string; available: string }[]>`
      SELECT id, available_atoms::text AS available FROM public.wallet_lots
      WHERE id = ANY(${sources.map((source) => source.id)}::uuid[])
    `;
    expect(parents).toHaveLength(sources.length);
    expect(parents).toEqual(
      expect.arrayContaining([
        { id: sources[0]!.id, available: atoms(eligible - spent) },
        { id: sources[1]!.id, available: atoms(ineligible) },
      ]),
    );
    expect(
      await h.clientApi(
        "GET",
        `/api/v1/billing-accounts/${enterprise.billing_account_id}/wallet`,
        enterprise.owner.accessToken,
      ),
    ).toMatchObject({
      status: 200,
      data: { assignable_atoms: atoms(eligible + ineligible - spent), member_available_atoms: "0" },
    });
  },
);

test.each([8, 20])(
  "symptom: enterprise members' charge CSV hides a refund of %i cents",
  async (cents) => {
    const enterprise = await createEnterprise(`refund-export-owner-${cents}@test.invalid`);
    const member = await inviteMember(enterprise, `refund-export-developer-${cents}@test.invalid`);
    const other = await inviteMember(enterprise, `refund-export-other-${cents}@test.invalid`);
    for (const invite of [member, other]) {
      const memberId = await accept(invite);
      expect(
        await h.clientApi(
          "POST",
          allocations(enterprise),
          enterprise.owner.accessToken,
          grant(memberId, 40),
        ),
      ).toMatchObject({ status: 201 });
    }
    const responses = [];
    for (const [index, invite] of [member, other].entries()) {
      const key = await issueKey(enterprise.billing_account_id, invite.user.accessToken);
      const response = await inference(key, `refund-export-${index}`);
      expect(response.status).toBe(200);
      responses.push(response.headers.get("x-request-id"));
    }
    const [requestId, otherRequestId] = responses;
    const base = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
    const charges = () =>
      h.clientApi<{ items: { id: string }[] }>("GET", base + "/charges", member.user.accessToken);
    const original = await charges();
    expect(original.data.items).toEqual([
      expect.objectContaining({ request_id: requestId, customer_atoms: atoms(20) }),
    ]);
    const refund = await h.adminApi(
      "POST",
      `/admin/v1/finance/charges/${original.data.items[0]!.id}/refunds`,
      adminAccess,
      {
        external_ref: "refund-export",
        amount_atoms: atoms(cents),
        reason: "Customer refund",
      },
    );
    expect(refund.status).toBe(200);
    const conflict = await h.adminApi(
      "POST",
      `/admin/v1/finance/charges/${original.data.items[0]!.id}/refunds`,
      adminAccess,
      { external_ref: "refund-export", amount_atoms: atoms(cents + 1), reason: "Customer refund" },
    );
    expect(conflict.status).toBe(409);
    expect((await charges()).data.items).toEqual([
      expect.objectContaining({
        request_id: requestId,
        customer_atoms: atoms(20),
        refunded_atoms: atoms(cents),
        net_customer_atoms: atoms(20 - cents),
      }),
    ]);
    const headers = { authorization: `Bearer ${member.user.accessToken}` };
    const response = await fetch(h.clientUrl + base + "/export?type=charges", { headers });
    expect(response.status).toBe(200);
    const [csvHeader, line, end] = (await response.text()).split("\n");
    const columns = csvHeader!.split(",");
    const values = line!.split(",");
    expect(Object.fromEntries(columns.map((name, index) => [name, values[index]]))).toMatchObject({
      request_id: requestId,
      customer_decimal: "0.200000000000000000",
      refunded_decimal: cents === 8 ? "0.080000000000000000" : "0.200000000000000000",
      net_customer_decimal: cents === 8 ? "0.120000000000000000" : "0.000000000000000000",
    });
    expect(line).not.toContain(otherRequestId!);
    expect(end).toBe("");
    expect(
      (await fetch(h.clientUrl + base + "/export?type=transactions", { headers })).status,
    ).toBe(403);
  },
);

test("enterprise member quotas, pool lots, charge member attribution, and admin password reset", async () => {
  const enterprise = await createEnterprise("ux-audit-owner@test.invalid", 200);
  const devA = await inviteMember(enterprise, "ux-audit-dev-a@test.invalid");
  const devB = await inviteMember(enterprise, "ux-audit-dev-b@test.invalid");
  const memberA = await accept(devA);
  const memberB = await accept(devB);
  expect(
    await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      grant(memberA, 60),
    ),
  ).toMatchObject({ status: 201 });
  expect(
    await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      grant(memberB, 40),
    ),
  ).toMatchObject({ status: 201 });
  const keyA = await issueKey(enterprise.billing_account_id, devA.user.accessToken);
  const keyB = await issueKey(enterprise.billing_account_id, devB.user.accessToken);
  const respA = await inference(keyA, "ux-member-a");
  const respB = await inference(keyB, "ux-member-b");
  expect(respA.status).toBe(200);
  expect(respB.status).toBe(200);
  const reqA = respA.headers.get("x-request-id");
  const reqB = respB.headers.get("x-request-id");
  expect(reqA).toBeTruthy();
  expect(reqB).toBeTruthy();

  const ownerMembers = await h.clientApi<{
    quota_currency?: string;
    items: Array<{
      member_id: string;
      quota?: { available_atoms: string; spent_atoms: string; total_granted_atoms: string };
    }>;
  }>(
    "GET",
    `/api/v1/orgs/${enterprise.organization_id}/members?include_quotas=true&billing_account_id=${enterprise.billing_account_id}`,
    enterprise.owner.accessToken,
  );
  expect(ownerMembers.status).toBe(200);
  expect(ownerMembers.data.quota_currency).toBe("USD");
  const rowA = ownerMembers.data.items.find((item) => item.member_id === memberA);
  expect(rowA?.quota).toEqual({
    available_atoms: atoms(40),
    spent_atoms: atoms(20),
    total_granted_atoms: atoms(60),
  });

  const devMembers = await h.clientApi<{
    quota_currency?: string;
    items: Array<{ member_id: string; quota?: unknown }>;
  }>(
    "GET",
    `/api/v1/orgs/${enterprise.organization_id}/members?include_quotas=true`,
    devA.user.accessToken,
  );
  expect(devMembers.status).toBe(200);
  expect(devMembers.data.quota_currency).toBeUndefined();
  expect(devMembers.data.items.every((item) => item.quota === undefined)).toBe(true);

  const ownerWallet = await h.clientApi<{
    lots?: Array<{ kind: string; available_atoms: string }>;
  }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(ownerWallet.status).toBe(200);
  expect(Array.isArray(ownerWallet.data.lots)).toBe(true);
  expect(ownerWallet.data.lots!.length).toBeGreaterThan(0);

  const devWallet = await h.clientApi<{ lots?: unknown }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/wallet`,
    devA.user.accessToken,
  );
  expect(devWallet.status).toBe(200);
  expect(devWallet.data.lots).toBeUndefined();

  const allCharges = await h.clientApi<{
    items: Array<{ request_id: string; member_id?: string; member_email?: string }>;
  }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/charges`,
    enterprise.owner.accessToken,
  );
  expect(allCharges.status).toBe(200);
  expect(allCharges.data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        request_id: reqA,
        member_id: memberA,
        member_email: "ux-audit-dev-a@test.invalid",
      }),
      expect.objectContaining({
        request_id: reqB,
        member_id: memberB,
        member_email: "ux-audit-dev-b@test.invalid",
      }),
    ]),
  );

  const filteredCharges = await h.clientApi<{ items: Array<{ request_id: string }> }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/charges?member_id=${memberA}`,
    enterprise.owner.accessToken,
  );
  expect(filteredCharges.status).toBe(200);
  expect(filteredCharges.data.items.map((item) => item.request_id)).toEqual([reqA!]);

  const adminMe = await h.adminApi<{ user: { id: string } }>(
    "GET",
    "/admin/v1/auth/me",
    adminAccess,
  );
  expect(
    await h.adminApi(
      "POST",
      `/admin/v1/users/${adminMe.data.user.id}/reset-password`,
      adminAccess,
      { password: "NewPassword!2026" },
    ),
  ).toMatchObject({ status: 400 });

  const pendingUserId = crypto.randomUUID();
  expect(
    await h.adminApi("POST", "/admin/v1/users", adminAccess, {
      id: pendingUserId,
      email: "pending-reset@test.invalid",
      display_name: "Pending Reset",
    }),
  ).toMatchObject({ status: 201 });
  expect(
    await h.adminApi("POST", `/admin/v1/users/${pendingUserId}/reset-password`, adminAccess, {
      password: "NewPassword!2026",
    }),
  ).toMatchObject({ status: 409 });

  const devAUserId = devA.user.user.id;
  const resetRes = await h.adminApi(
    "POST",
    `/admin/v1/users/${devAUserId}/reset-password`,
    adminAccess,
    { password: "ResetPass!202612" },
  );
  expect(resetRes).toMatchObject({ status: 200, data: { ok: true, id: devAUserId } });

  const revokedSession = await h.clientApi("GET", "/api/v1/auth/me", devA.user.accessToken);
  expect(revokedSession.status).toBe(401);

  const loginNew = await h.clientApi<{ access_token: string }>("POST", "/api/v1/auth/login", "", {
    email: "ux-audit-dev-a@test.invalid",
    password: "ResetPass!202612",
  });
  expect(loginNew.status).toBe(200);
  expect(loginNew.data.access_token).toBeTruthy();

  const auditLogs = await h.adminApi<{ items: Array<{ action: string; targetId: string }> }>(
    "GET",
    "/admin/v1/audit-logs?action=admin.user.reset_password",
    adminAccess,
  );
  expect(auditLogs.status).toBe(200);
  expect(auditLogs.data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: "admin.user.reset_password", targetId: devAUserId }),
    ]),
  );
});
