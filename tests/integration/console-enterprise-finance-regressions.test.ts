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
