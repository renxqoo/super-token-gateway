import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  createPointsFixture,
  points,
  type PointOrderView,
  type PointsFixture,
} from "./helpers/points-fixture.ts";

let f: PointsFixture;

beforeAll(async () => {
  f = await createPointsFixture({
    mail: {
      url: "https://mail.test.invalid/send",
      portalUrl: "https://console.test.invalid",
      from: "notify@test.invalid",
      token: "fixture-only",
      encryptionKey: "39".repeat(32),
    },
  });
});

afterAll(async () => {
  await f?.h.close();
});

type PointsEnterprise = {
  owner: Awaited<ReturnType<PointsFixture["pointsCustomer"]>>;
  orgId: string;
  accountId: string;
};

async function openPointsEnterpriseViaApplication(
  email: string,
  name: string,
): Promise<PointsEnterprise> {
  const owner = await f.pointsCustomer(email);
  const appId = crypto.randomUUID();
  const submitted = await f.h.clientApi<{ id: string; billing_currency: string; status: string }>(
    "POST",
    "/api/v1/enterprise-applications",
    owner.accessToken,
    {
      id: appId,
      name,
      billing_currency: "POINTS",
      purpose: "Enterprise points workspace",
    },
  );
  expect(submitted).toMatchObject({
    status: 201,
    data: { id: appId, billing_currency: "POINTS", status: "PENDING" },
  });
  const approved = await f.h.adminApi<{
    status: string;
    organization_id: string;
    billing_account_id: string;
    billing_currency: string;
  }>("POST", `/admin/v1/enterprise-applications/${appId}/decision`, f.admin, {
    operation_id: crypto.randomUUID(),
    decision: "APPROVE",
    reason: "Approved points enterprise",
  });
  expect(approved).toMatchObject({
    status: 200,
    data: {
      status: "OPEN",
      billing_currency: "POINTS",
    },
  });
  return {
    owner,
    orgId: approved.data.organization_id,
    accountId: approved.data.billing_account_id,
  };
}

async function addEnterpriseMember(
  enterprise: PointsEnterprise,
  email: string,
  role: "FINANCE" | "DEVELOPER",
) {
  const user = await f.pointsCustomer(email);
  const invite = await f.h.clientApi(
    "POST",
    `/api/v1/orgs/${enterprise.orgId}/invitations`,
    enterprise.owner.accessToken,
    { email, role },
  );
  expect(invite.status).toBe(201);
  await f.h.consoleRuntime.deliverMailOnce();
  const envelope = f.h.mailedInvitations.findLast((mail) => mail.to.includes(email));
  const url = envelope?.text.split("\n").find((line) => line.startsWith("https://"));
  const token = url ? new URLSearchParams(new URL(url).hash.slice(1)).get("invitation") : null;
  expect(token).toBeTruthy();
  const accepted = await f.h.clientApi<{ member_id: string; status: string }>(
    "POST",
    `/api/v1/invitations/${token}/accept`,
    user.accessToken,
  );
  expect(accepted).toMatchObject({ status: 200, data: { status: "ACTIVE" } });
  return { user, memberId: accepted.data.member_id };
}

test("points enterprise opens with prepaid GIFT_FIRST invariants and rejects credit, manual topup, and unit switch", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-invariants@example.test",
    "Points Invariants Corp",
  );
  const wallet = await f.h.adminApi<{
    currency: string;
    enterprise_managed: boolean;
    policy: string;
    credit_limit_atoms: string;
    credit_sync_status: string;
  }>("GET", `/admin/v1/finance/billing-accounts/${enterprise.accountId}/wallet`, f.admin);
  expect(wallet).toMatchObject({
    status: 200,
    data: {
      currency: "POINTS",
      enterprise_managed: true,
      policy: "GIFT_FIRST",
      credit_limit_atoms: "0",
      credit_sync_status: "SYNCED",
    },
  });
  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${enterprise.accountId}/topups`,
      f.admin,
      { external_ref: "ent-pts-topup", amount_atoms: points(100n) },
    ),
  ).toMatchObject({ status: 409, data: { error: { code: "points_manual_credit_unsupported" } } });
  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${enterprise.accountId}/credit-policy`,
      f.admin,
      { expected_version: "0", credit_limit_mode: "CUSTOM", credit_limit_atoms: points(10n) },
    ),
  ).toMatchObject({ status: 409, data: { error: { code: "points_credit_unsupported" } } });
  expect(
    await f.h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
      id: enterprise.accountId,
      name: "Points Invariants Corp",
      currency: "USD",
    }),
  ).toMatchObject({ status: 409 });
});

test("points enterprise supports OWNER/FINANCE orders, allocates bonus before cash, and recognizes member spend in sales reports", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-sales@example.test",
    "Points Sales Corp",
  );
  const finance = await addEnterpriseMember(enterprise, "ent-pts-finance@example.test", "FINANCE");
  const dev = await addEnterpriseMember(enterprise, "ent-pts-dev@example.test", "DEVELOPER");

  const fixedPkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "10000",
    bonus_points_atoms: points(2000n),
    bonus_valid_days: 30,
  });
  const customPkgId = crypto.randomUUID();
  expect(
    await f.h.adminApi("PUT", "/admin/v1/finance/point-packages", f.admin, {
      id: customPkgId,
      name: "企业按需充值",
      payment_currency: "CNY",
      amount_mode: "CUSTOM",
      min_payment_minor: "1000",
      max_payment_minor: "50000",
      enabled: true,
    }),
  ).toMatchObject({ status: 200 });

  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/point-orders`,
      dev.user.accessToken,
      { id: crypto.randomUUID(), package_id: fixedPkg.id },
    ),
  ).toMatchObject({ status: 403 });

  const fixedOrder = await f.paidOrder(
    { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId },
    fixedPkg,
  );
  expect(fixedOrder).toMatchObject({
    points_atoms: points(10000n),
    bonus_points_atoms: points(2000n),
  });

  const customOrderResp = await f.h.clientApi<PointOrderView>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.accountId}/point-orders`,
    finance.user.accessToken,
    { id: crypto.randomUUID(), package_id: customPkgId, payment_minor: "5000" },
  );
  expect(customOrderResp.status).toBe(201);
  const customPaid = await f.pay(customOrderResp.data.id, {
    payment_ref: `checkout:${customOrderResp.data.id}`,
    payment_currency: "CNY",
    payment_minor: "5000",
    paid_at: customOrderResp.data.created_at,
  });
  expect(customPaid).toMatchObject({
    status: 200,
    data: { state: "CREDITED", points_atoms: points(5000n) },
  });

  const allocOpId = crypto.randomUUID();
  const allocated = await f.h.clientApi(
    "POST",
    `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
    enterprise.owner.accessToken,
    {
      operation_id: allocOpId,
      member_id: dev.memberId,
      amount_atoms: points(3000n),
      expires_at: null,
      reason: "Developer points budget",
    },
  );
  expect(allocated).toMatchObject({ status: 201, data: { available_atoms: points(3000n) } });

  const childLots = await f.h.gwDb<{ kind: string; issued_atoms: string }[]>`
    SELECT kind, issued_atoms::text FROM public.wallet_lots
    WHERE enterprise_allocation_id = ${allocOpId}
    ORDER BY kind DESC
  `;
  expect([...childLots]).toEqual([
    { kind: "GRANT", issued_atoms: points(2000n) },
    { kind: "CASH", issued_atoms: points(1000n) },
  ]);

  const model = `ent-pts-model-${enterprise.accountId.slice(0, 8)}`;
  const post = async <T extends Record<string, unknown>>(path: string, body: object) => {
    const response = await f.h.adminApi<T>("POST", `/admin/v1/${path}`, f.admin, body);
    expect(response.status).toBe(201);
    return response.data;
  };
  const upstreamAccount = await post<{ id: string }>("upstream-accounts", { name: model });
  await f.h.adminApi(
    "POST",
    `/admin/v1/upstream-accounts/${upstreamAccount.id}/recharges`,
    f.admin,
    {
      currency: "USD",
      external_ref: model,
      amount_atoms: "1000000000000000000",
    },
  );
  const { data: channel } = await f.h.createActiveChannel<{ id: string }>(f.admin, {
    account_id: upstreamAccount.id,
    name: model,
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: f.h.mockUrl,
    api_key: "ent-points-key",
  });
  const billingPrice = await post<{ id: string; currentPriceVersionId: string }>(
    "pricing-templates",
    {
      name: model,
      side: "CUSTOMER",
      currency: "POINTS",
      rates: {
        input_tokens: { numerator: points(20n), denominator: "1" },
        output_tokens: { numerator: points(6n), denominator: "1" },
      },
      ceilings: { input_tokens: "30", output_tokens: "50" },
    },
  );
  const supplierPrice = await post<{ currentPriceVersionId: string }>("pricing-templates", {
    name: `${model}-supplier`,
    side: "SUPPLIER",
    currency: "USD",
    rates: {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
    },
    ceilings: { input_tokens: "100", output_tokens: "50" },
  });
  await post("models", {
    name: model,
    display_name: model,
    operations: ["chat"],
    max_output_tokens: 50,
    market_price_version_id: billingPrice.currentPriceVersionId,
  });
  await post("routes", {
    model_name: model,
    channel_id: channel.id,
    upstream_model: model,
    operation_allowlist: ["chat"],
    billing_price_id: billingPrice.currentPriceVersionId,
    cost_version_id: supplierPrice.currentPriceVersionId,
  });

  const devKey = await f.h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.accountId}/api-keys`,
    dev.user.accessToken,
    { name: "ent-pts-dev-key" },
  );
  expect(devKey.status).toBe(201);

  let totalSpent = 0n;
  for (let call = 0; call < 6; call++) {
    const res = await fetch(`${f.h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${devKey.data.key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: `Enterprise points call ${call}` }],
        max_tokens: 50,
      }),
    });
    expect(res.status).toBe(200);
    await res.json();
    const w = await f.h.clientApi<{ member_spent_atoms: string }>(
      "GET",
      `/api/v1/billing-accounts/${enterprise.accountId}/wallet`,
      enterprise.owner.accessToken,
    );
    totalSpent = BigInt(w.data.member_spent_atoms);
    if (totalSpent > BigInt(points(2000n))) break;
  }
  expect(totalSpent).toBeGreaterThan(BigInt(points(2000n)));

  const entWallet = await f.h.clientApi<{
    assignable_atoms: string;
    member_available_atoms: string;
    member_spent_atoms: string;
    enterprise_total_available_atoms: string;
  }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.accountId}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(entWallet.status).toBe(200);
  const spentAtoms = BigInt(entWallet.data.member_spent_atoms);
  expect(spentAtoms).toBeGreaterThan(0n);
  expect(entWallet.data.assignable_atoms).toBe(points(14000n));
  expect(BigInt(entWallet.data.member_available_atoms) + spentAtoms).toBe(BigInt(points(3000n)));
  expect(BigInt(entWallet.data.enterprise_total_available_atoms)).toBe(
    BigInt(points(17000n)) - spentAtoms,
  );

  const bonusConsumed = spentAtoms < BigInt(points(2000n)) ? spentAtoms : BigInt(points(2000n));
  const paidConsumed = spentAtoms > BigInt(points(2000n)) ? spentAtoms - BigInt(points(2000n)) : 0n;
  expect(bonusConsumed).toBe(BigInt(points(2000n)));
  expect(paidConsumed).toBeGreaterThan(0n);
  const expectedRecognized = (paidConsumed * 10000n) / BigInt(points(10000n));
  expect(expectedRecognized).toBeGreaterThan(0n);

  const summary = await f.h.adminApi<{
    items: {
      payment_currency: string;
      paid_minor: string;
      recognized_minor: string;
      deferred_minor: string;
      bonus: {
        issued_atoms: string;
        remaining_atoms: string;
        expired_atoms: string;
        clawed_back_atoms: string;
        other_adjusted_atoms: string;
        consumed_atoms: string;
      };
    }[];
  }>("GET", "/admin/v1/finance/points-summary", f.admin);
  expect(summary.status).toBe(200);
  const cnyRow = summary.data.items.find((item) => item.payment_currency === "CNY")!;
  expect(cnyRow.paid_minor).toBe("15000");
  expect(cnyRow.recognized_minor).toBe(expectedRecognized.toString());
  expect(cnyRow.deferred_minor).toBe((15000n - expectedRecognized).toString());
  expect(cnyRow.bonus.issued_atoms).toBe(points(2000n));
  expect(cnyRow.bonus.consumed_atoms).toBe(bonusConsumed.toString());
  expect(cnyRow.bonus.remaining_atoms).toBe((BigInt(points(2000n)) - bonusConsumed).toString());
  expect(
    BigInt(cnyRow.bonus.remaining_atoms) +
      BigInt(cnyRow.bonus.expired_atoms) +
      BigInt(cnyRow.bonus.clawed_back_atoms) +
      BigInt(cnyRow.bonus.other_adjusted_atoms) +
      BigInt(cnyRow.bonus.consumed_atoms),
  ).toBe(BigInt(cnyRow.bonus.issued_atoms));

  expect((await f.h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("points enterprise enforces unallocated refund caps, blocks unrevoked bonus arbitrage, and preserves conservation on cancel and refund", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-refunds@example.test",
    "Points Refund Corp",
  );
  const alice = await addEnterpriseMember(enterprise, "ent-pts-alice@example.test", "DEVELOPER");
  const bob = await addEnterpriseMember(enterprise, "ent-pts-bob@example.test", "DEVELOPER");

  const pkg = await f.savePackage({
    payment_currency: "USD",
    payment_minor: "1000",
    bonus_points_atoms: points(1800n),
    bonus_valid_days: null,
  });
  const order = await f.paidOrder(
    { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId },
    pkg,
  );
  expect(order).toMatchObject({
    points_atoms: points(7200n),
    bonus_points_atoms: points(1800n),
    refundable_minor: "1000",
  });

  const aliceAllocId = crypto.randomUUID();
  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
      enterprise.owner.accessToken,
      {
        operation_id: aliceAllocId,
        member_id: alice.memberId,
        amount_atoms: points(1500n),
        expires_at: null,
        reason: "Alice bonus allocation",
      },
    ),
  ).toMatchObject({ status: 201 });

  expect(await f.orderDetails(order.id)).toMatchObject({
    status: 200,
    data: { refundable_minor: "166", refund_limit_reason: "enterprise_bonus_allocated" },
  });
  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
      id: crypto.randomUUID(),
      refund_minor: "167",
    }),
  ).toMatchObject({
    status: 409,
    data: { error: { code: "enterprise_bonus_allocated" } },
  });
  const partialId = crypto.randomUUID();
  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
      id: partialId,
      refund_minor: "166",
    }),
  ).toMatchObject({
    status: 200,
    data: { state: "READY", bonus_points_atoms: "298800000000000000000" },
  });
  expect(
    await f.h.adminApi("PUT", `/internal/points-orders/${order.id}/refunds/${partialId}`, f.token, {
      action: "CANCEL",
      provider_ref: `cancel:${partialId}`,
    }),
  ).toMatchObject({ status: 200, data: { state: "CANCELED" } });

  const bobAllocId = crypto.randomUUID();
  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
      enterprise.owner.accessToken,
      {
        operation_id: bobAllocId,
        member_id: bob.memberId,
        amount_atoms: points(3900n),
        expires_at: null,
        reason: "Bob mixed bonus and cash allocation",
      },
    ),
  ).toMatchObject({ status: 201 });

  const afterAlloc = await f.orderDetails(order.id);
  expect(afterAlloc).toMatchObject({
    status: 200,
    data: { refundable_minor: "0", refund_limit_reason: "enterprise_bonus_allocated" },
  });

  expect(
    await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
      id: crypto.randomUUID(),
      refund_minor: "600",
    }),
  ).toMatchObject({
    status: 409,
    data: { error: { code: "refund_amount_exceeded" } },
  });

  for (const allocId of [aliceAllocId, bobAllocId]) {
    expect(
      await f.h.clientApi(
        "POST",
        `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations/${allocId}/revoke`,
        enterprise.owner.accessToken,
        { operation_id: crypto.randomUUID(), reason: "Reclaim before refund" },
      ),
    ).toMatchObject({ status: 200 });
  }

  expect(await f.orderDetails(order.id)).toMatchObject({
    status: 200,
    data: { refundable_minor: "1000" },
  });

  const cancelRefundId = crypto.randomUUID();
  const startedCancel = await f.h.adminApi<{
    state: string;
    points_atoms: string;
    bonus_points_atoms: string;
  }>("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
    id: cancelRefundId,
    refund_minor: "400",
  });
  expect(startedCancel).toMatchObject({
    status: 200,
    data: {
      state: "READY",
      points_atoms: points(2880n),
      bonus_points_atoms: points(720n),
    },
  });
  expect(
    await f.h.adminApi(
      "PUT",
      `/internal/points-orders/${order.id}/refunds/${cancelRefundId}`,
      f.token,
      { action: "CANCEL", provider_ref: `checkout:cancel-${cancelRefundId}` },
    ),
  ).toMatchObject({ status: 200, data: { state: "CANCELED" } });

  const restoredWallet = await f.h.clientApi<{ assignable_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.accountId}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(restoredWallet).toMatchObject({ status: 200, data: { assignable_atoms: points(9000n) } });

  const fullRefundId = crypto.randomUUID();
  const startedFull = await f.h.adminApi<{
    state: string;
    points_atoms: string;
    bonus_points_atoms: string;
  }>("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
    id: fullRefundId,
    refund_minor: "1000",
  });
  expect(startedFull).toMatchObject({
    status: 200,
    data: {
      state: "READY",
      points_atoms: points(7200n),
      bonus_points_atoms: points(1800n),
    },
  });
  expect(
    await f.h.adminApi(
      "PUT",
      `/internal/points-orders/${order.id}/refunds/${fullRefundId}`,
      f.token,
      {
        action: "REFUND",
        provider_ref: `checkout:refund-${fullRefundId}`,
        payment_currency: "USD",
        refund_minor: "1000",
        refunded_at: new Date().toISOString(),
      },
    ),
  ).toMatchObject({ status: 200, data: { state: "REFUNDED" } });

  const afterRefundWallet = await f.h.clientApi<{ assignable_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.accountId}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(afterRefundWallet).toMatchObject({ status: 200, data: { assignable_atoms: "0" } });

  const summary = await f.h.adminApi<{
    items: {
      payment_currency: string;
      paid_minor: string;
      refunded_minor: string;
      deferred_minor: string;
      bonus: {
        issued_atoms: string;
        remaining_atoms: string;
        clawed_back_atoms: string;
      };
    }[];
  }>("GET", "/admin/v1/finance/points-summary", f.admin);
  expect(summary.status).toBe(200);
  const usdRow = summary.data.items.find((item) => item.payment_currency === "USD")!;
  expect(usdRow).toMatchObject({
    paid_minor: "1000",
    refunded_minor: "1000",
    deferred_minor: "0",
    bonus: {
      issued_atoms: points(1800n),
      remaining_atoms: "0",
      clawed_back_atoms: points(1800n),
    },
  });

  expect((await f.h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("admin can directly open a points enterprise and grant points into the assignable pool", async () => {
  const owner = await f.pointsCustomer("ent-pts-direct-owner@example.test");
  const openingId = crypto.randomUUID();
  const opened = await f.h.adminApi<{
    status: string;
    billing_currency: string;
    organization_id: string;
    billing_account_id: string;
  }>("POST", "/admin/v1/enterprise-openings", f.admin, {
    id: openingId,
    name: "Direct Points Enterprise",
    billing_currency: "POINTS",
    purpose: "Admin direct points opening",
    owner_user_id: owner.user.id,
  });
  expect(opened).toMatchObject({
    status: 201,
    data: { status: "OPEN", billing_currency: "POINTS" },
  });

  const grantRes = await f.h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${opened.data.billing_account_id}/grants`,
    f.admin,
    {
      external_ref: `direct-ent-pts-grant:${openingId}`,
      amount_atoms: points(500n),
      reason: "Onboarding promotional points",
    },
  );
  expect(grantRes.status).toBe(200);

  const wallet = await f.h.clientApi<{
    currency: string;
    enterprise_managed: boolean;
    assignable_atoms: string;
  }>("GET", `/api/v1/billing-accounts/${opened.data.billing_account_id}/wallet`, owner.accessToken);
  expect(wallet).toMatchObject({
    status: 200,
    data: {
      currency: "POINTS",
      enterprise_managed: true,
      assignable_atoms: points(500n),
    },
  });

  expect((await f.h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});
