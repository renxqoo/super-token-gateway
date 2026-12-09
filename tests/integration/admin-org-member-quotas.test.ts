import { expect, test } from "bun:test";
import { createLedgerEngine } from "@gateway/ledger";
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
import {
  accountId as supplierAccountId,
  adminAccess,
  channelId,
  h,
} from "./console-finance-fixture.ts";

registerEnterpriseFixture();

test("organization member quotas keep availability, settled spend and grants distinct across pages", async () => {
  const enterprise = await createEnterprise("quota-org-owner@test.invalid", 100);
  const worker = await inviteMember(enterprise, "quota-org-a-worker@test.invalid");
  const memberId = await accept(worker);
  const empty = await inviteMember(enterprise, "quota-org-b-empty@test.invalid");
  const emptyId = await accept(empty);
  expect(
    await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/topups`,
      adminAccess,
      { external_ref: crypto.randomUUID(), amount_atoms: atoms(400) },
    ),
  ).toMatchObject({ status: 200 });
  const issue = async (cents: number) => {
    const input = grant(memberId, cents);
    expect(
      await h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, input),
    ).toMatchObject({ status: 201 });
    return input.operation_id;
  };
  const revoked = await issue(10);
  expect(
    await h.clientApi(
      "POST",
      `${allocations(enterprise)}/${revoked}/revoke`,
      enterprise.owner.accessToken,
      { operation_id: crypto.randomUUID(), reason: "Withdraw unused grant" },
    ),
  ).toMatchObject({ status: 200 });
  const active = await issue(300);
  expect(
    await h.gwDb`
    SELECT count(*)::int AS parts FROM public.wallet_lots WHERE enterprise_allocation_id = ${active}
  `,
  ).toEqual([{ parts: 2 }]);
  const key = await issueKey(enterprise.billing_account_id, worker.user.accessToken);
  expect((await inference(key, "quota-org-settled-usage")).status).toBe(200);
  const expired = await issue(15);
  await h.gwDb`
    UPDATE public.enterprise_allocations
    SET expires_at = date_trunc('minute', statement_timestamp()) - interval '1 minute'
    WHERE id = ${expired}
  `;

  const internalPath = `/internal/v1/console/billing-accounts/${enterprise.billing_account_id}/enterprise/member-quotas/query`;
  const lookups: unknown[] = [];
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (new URL(url).pathname === internalPath) {
      lookups.push(JSON.parse(String(init?.body)));
    }
    return forward();
  });
  try {
    const membersPath = `/admin/v1/orgs/${enterprise.organization_id}/members`;
    const page = (offset: number, account = enterprise.billing_account_id, limit = 1) =>
      h.adminApi(
        "GET",
        `${membersPath}?search=quota-org-&role=DEVELOPER&limit=${limit}&offset=${offset}&billing_account_id=${account}`,
        adminAccess,
      );
    expect(await page(0)).toMatchObject({
      status: 200,
      data: {
        quota_currency: "USD",
        total: 2,
        items: [
          {
            member_id: memberId,
            quota: {
              available_atoms: atoms(280),
              spent_atoms: atoms(20),
              total_granted_atoms: atoms(325),
            },
          },
        ],
      },
    });
    expect(await page(1)).toMatchObject({
      status: 200,
      data: {
        total: 2,
        items: [
          {
            member_id: emptyId,
            quota: { available_atoms: "0", spent_atoms: "0", total_granted_atoms: "0" },
          },
        ],
      },
    });
    expect(await page(2)).toMatchObject({ status: 200, data: { total: 2, items: [] } });
    expect(await page(0, worker.user.defaultBillingAccountId)).toMatchObject({ status: 404 });
    expect(await page(0, enterprise.billing_account_id, 20)).toMatchObject({
      status: 200,
      data: { items: [{ member_id: memberId }, { member_id: emptyId }] },
    });
    expect(lookups).toEqual([
      { member_ids: [memberId] },
      { member_ids: [emptyId] },
      { member_ids: [memberId, emptyId] },
    ]);
    expect(
      await h.gwDb`
      SELECT phase FROM public.admin_audit_events WHERE target = ${internalPath}
    `,
    ).toEqual([]);
  } finally {
    h.setGatewayInterceptor(null);
  }

  h.setGatewayInterceptor(async (url, _init, forward) =>
    new URL(url).pathname === internalPath ? new Response(null, { status: 503 }) : forward(),
  );
  try {
    const response = await h.adminApi<{ items: { member_id: string; quota?: unknown }[] }>(
      "GET",
      `/admin/v1/orgs/${enterprise.organization_id}/members?role=DEVELOPER&billing_account_id=${enterprise.billing_account_id}`,
      adminAccess,
    );
    expect(response).toMatchObject({
      status: 200,
      data: { total: 2, quota_unavailable: true },
    });
    expect(response.data.items.map((item) => item.member_id)).toEqual([memberId, emptyId]);
    expect(response.data.items.every((item) => item.quota === undefined)).toBe(true);
  } finally {
    h.setGatewayInterceptor(null);
  }
});

test("a member quota snapshot is scoped to the current currency wallet and a stale Console label is suppressed", async () => {
  const enterprise = await createEnterprise("quota-currency-owner@test.invalid", 100);
  const member = await accept(await inviteMember(enterprise, "quota-currency-member@test.invalid"));
  const accountId = enterprise.billing_account_id;
  const usdGrant = grant(member, 22);
  expect(
    await h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, usdGrant),
  ).toMatchObject({ status: 201 });
  expect(
    await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
      id: accountId,
      name: "Quota currency fixture",
      currency: "EUR",
      rpm: 100,
      tpm: 10000,
      concurrency: 100,
      enabled: true,
    }),
  ).toMatchObject({ status: 200 });
  expect(
    await h.gatewayInternalApi("POST", `/internal/v1/wallets/${accountId}/credits`, {
      currency: "EUR",
      kind: "CASH",
      amount_atoms: atoms(80),
      external_ref: crypto.randomUUID(),
    }),
  ).toMatchObject({ status: 200 });
  const eurGrant = grant(member, 15);
  expect(
    await h.gatewayInternalApi(
      "POST",
      `/internal/v1/console/billing-accounts/${accountId}/enterprise/allocations`,
      { ...eurGrant, actor_id: enterprise.owner.user.id },
    ),
  ).toMatchObject({ status: 200 });

  expect(
    await h.gatewayInternalApi(
      "POST",
      `/internal/v1/console/billing-accounts/${accountId}/enterprise/member-quotas/query`,
      { member_ids: [member] },
    ),
  ).toMatchObject({
    status: 200,
    data: {
      currency: "EUR",
      items: [{ member_id: member, available_atoms: atoms(15), total_granted_atoms: atoms(15) }],
    },
  });
  expect(
    await h.gatewayInternalApi(
      "POST",
      `/internal/v1/console/billing-accounts/${accountId}/enterprise/allocations/query`,
      { member_id: member, limit: 20, offset: 0 },
    ),
  ).toMatchObject({
    status: 200,
    data: {
      currency: "EUR",
      total: 1,
      total_granted_atoms: atoms(15),
      items: [{ id: eurGrant.operation_id, member_id: member, amount_atoms: atoms(15) }],
    },
  });
  expect(
    await h.gatewayInternalApi(
      "POST",
      `/internal/v1/console/billing-accounts/${accountId}/enterprise/allocations/query`,
      { member_id: member, member_ids: [], limit: 20, offset: 0 },
    ),
  ).toMatchObject({
    status: 200,
    data: {
      currency: "EUR",
      items: [],
      total: 0,
      total_granted_atoms: "0",
    },
  });
  expect(
    await h.adminApi(
      "GET",
      `/admin/v1/finance/billing-accounts/${accountId}/member-allocations?member_id=${member}`,
      adminAccess,
    ),
  ).toMatchObject({
    status: 503,
    data: { error: { code: "currency_mismatch" } },
  });
  expect(
    await h.clientApi(
      "GET",
      `${allocations(enterprise)}?member_id=${member}`,
      enterprise.owner.accessToken,
    ),
  ).toMatchObject({
    status: 503,
    data: { error: { code: "currency_mismatch" } },
  });
  const staleWallet = await h.adminApi<Record<string, unknown>>(
    "GET",
    `/admin/v1/finance/billing-accounts/${accountId}/wallet`,
    adminAccess,
  );
  expect(staleWallet.status).toBe(200);
  expect(staleWallet.data.currency).toBe("USD");
  expect(staleWallet.data.assignable_atoms).toBeUndefined();
  expect(staleWallet.data.member_available_atoms).toBeUndefined();
  expect(staleWallet.data.enterprise_total_available_atoms).toBeUndefined();
  const page = await h.adminApi<{ items: { member_id: string; quota?: unknown }[] }>(
    "GET",
    `/admin/v1/orgs/${enterprise.organization_id}/members?role=DEVELOPER&billing_account_id=${accountId}`,
    adminAccess,
  );
  expect(page).toMatchObject({
    status: 200,
    data: { quota_currency: "USD", quota_unavailable: true },
  });
  expect(page.data.items).toMatchObject([{ member_id: member }]);
  expect(page.data.items[0]?.quota).toBeUndefined();
});

test("in-flight holds reduce member quota available_atoms and malformed or invalid quota queries are guarded", async () => {
  const enterprise = await createEnterprise("quota-hold-owner@test.invalid", 200);
  const dev = await inviteMember(enterprise, "quota-hold-dev@test.invalid");
  const memberId = await accept(dev);
  expect(
    await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      grant(memberId, 50),
    ),
  ).toMatchObject({ status: 201 });
  const keyRes = await h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/api-keys`,
    dev.user.accessToken,
    { name: "quota-hold-key" },
  );
  expect(keyRes.status).toBe(201);

  const ledger = createLedgerEngine(h.gwDb, { enableLeases: false, batchWindowMs: 1 });
  const requestId = crypto.randomUUID();
  try {
    const held = await ledger.acquireHold({
      request_id: requestId,
      attempt_id: crypto.randomUUID(),
      billing_account_id: enterprise.billing_account_id,
      api_key_id: keyRes.data.id,
      currency: "USD",
      operation: "chat",
      model: "audit-gpt",
      idempotency_key: null,
      fingerprint: "quota-hold-fp",
      customer_atoms: atoms(18),
      supplier_account_id: supplierAccountId,
      supplier_channel_id: channelId,
      supplier_currency: "USD",
      supplier_atoms: atoms(5),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(held.ok).toBe(true);

    const duringHold = await h.adminApi<{
      items: {
        member_id: string;
        quota?: { available_atoms: string; spent_atoms: string; total_granted_atoms: string };
      }[];
    }>(
      "GET",
      `/admin/v1/orgs/${enterprise.organization_id}/members?role=DEVELOPER&billing_account_id=${enterprise.billing_account_id}`,
      adminAccess,
    );
    expect(duringHold.status).toBe(200);
    expect(duringHold.data.items).toMatchObject([
      {
        member_id: memberId,
        quota: {
          available_atoms: atoms(32),
          spent_atoms: "0",
          total_granted_atoms: atoms(50),
        },
      },
    ]);
    await ledger.releaseHold(requestId);
  } finally {
    await ledger.drain();
  }

  const internalPath = `/internal/v1/console/billing-accounts/${enterprise.billing_account_id}/enterprise/member-quotas/query`;
  for (const responseFactory of [
    () =>
      new Response(JSON.stringify({ currency: "USD" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    () => new Response("404 Not Found", { status: 404 }),
  ]) {
    h.setGatewayInterceptor(async (url, _init, forward) =>
      new URL(url).pathname === internalPath ? responseFactory() : forward(),
    );
    try {
      const degraded = await h.adminApi<{
        quota_unavailable?: boolean;
        items: { member_id: string; quota?: unknown }[];
      }>(
        "GET",
        `/admin/v1/orgs/${enterprise.organization_id}/members?role=DEVELOPER&billing_account_id=${enterprise.billing_account_id}`,
        adminAccess,
      );
      expect(degraded).toMatchObject({
        status: 200,
        data: { quota_unavailable: true },
      });
      expect(degraded.data.items[0]?.quota).toBeUndefined();
    } finally {
      h.setGatewayInterceptor(null);
    }
  }

  expect(
    await h.adminApi(
      "GET",
      `/admin/v1/orgs/${enterprise.organization_id}/members?billing_account_id=not-a-uuid`,
      adminAccess,
    ),
  ).toMatchObject({ status: 400 });
  expect(
    await h.adminApi(
      "GET",
      `/admin/v1/orgs/${enterprise.organization_id}/members?billing_account_id=${enterprise.billing_account_id}`,
      dev.user.accessToken,
    ),
  ).toMatchObject({ status: 401 });
  expect(await h.gatewayInternalApi("POST", internalPath, { member_ids: [] })).toMatchObject({
    status: 400,
  });
  expect(
    await h.gatewayInternalApi("POST", internalPath, {
      member_ids: Array.from({ length: 201 }, () => crypto.randomUUID()),
    }),
  ).toMatchObject({ status: 400 });
});
