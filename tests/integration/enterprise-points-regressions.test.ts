import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  POINTS_BONUS_REFUND_REFERENCE_PREFIX,
  POINTS_REFUND_REFERENCE_PREFIX,
} from "@gateway/kernel";
import { createCatalogRepository } from "@gateway/ledger";
import { createPointsFixture, points, type PointsFixture } from "./helpers/points-fixture.ts";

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

test.each([1, 3])(
  "symptom: %i reads of a points order and account directory write administrative audit mutations",
  async (reads) => {
    const customer = await f.pointsCustomer(`points-read-audit-${reads}@example.test`);
    const order = await f.paidOrder(
      customer,
      await f.savePackage({
        payment_currency: "CNY",
        payment_minor: "100",
      }),
    );
    const auditCount = async () => {
      const [row] = await f.h.gwDb<{ count: number }[]>`
      SELECT count(*)::int AS count FROM public.admin_audit_events
      WHERE target IN ('/internal/v1/wallets/query', '/internal/v1/wallet-lots/query')
    `;
      return row?.count;
    };
    const before = await auditCount();
    for (let i = 0; i < reads; i++) {
      expect(await f.orderDetails(order.id)).toMatchObject({
        status: 200,
        data: { id: order.id, state: "CREDITED" },
      });
      expect(
        await f.h.adminApi("GET", "/admin/v1/billing-accounts?currency=POINTS", f.admin),
      ).toMatchObject({
        status: 200,
        data: {
          items: expect.arrayContaining([expect.objectContaining({ id: customer.accountId })]),
        },
      });
    }
    expect(await auditCount()).toBe(before);
  },
);

test.each([0n, 30n])(
  "symptom: the refunds filter omits points debits and their reversal with %s bonus points",
  async (bonus) => {
    const customer = await f.pointsCustomer(`points-refund-list-${bonus}@example.test`);
    const order = await f.paidOrder(
      customer,
      await f.savePackage({
        payment_currency: "CNY",
        payment_minor: "100",
        bonus_points_atoms: points(bonus),
      }),
    );
    const refundId = crypto.randomUUID();
    const refund = `/internal/points-orders/${order.id}/refunds`;
    expect(
      await f.h.adminApi("POST", refund, f.token, { id: refundId, refund_minor: "50" }),
    ).toMatchObject({
      status: 200,
      data: { state: "READY" },
    });
    expect(
      await f.h.adminApi("PUT", `${refund}/${refundId}`, f.token, {
        action: "CANCEL",
        provider_ref: `cancel:${refundId}`,
      }),
    ).toMatchObject({ status: 200, data: { state: "CANCELED" } });
    const legacyRef = `points-refund:${crypto.randomUUID()}`;
    const manualRef = `points-refund:${crypto.randomUUID()}`;
    for (const [ref, reason] of [
      [legacyRef, "Reserve points for purchase refund"],
      [manualRef, "Correct opening balance"],
    ]) {
      const path = `/internal/v1/wallets/${customer.accountId}/adjustments`;
      const target = { currency: "POINTS", lot_kind: "CASH", target_lot_id: order.lot_id };
      expect(
        await f.h.gatewayInternalApi("POST", path, {
          ...target,
          external_ref: ref,
          delta_atoms: `-${points(1n)}`,
          reason,
        }),
      ).toMatchObject({ status: 200 });
      expect(
        await f.h.gatewayInternalApi("POST", path, {
          ...target,
          external_ref: `restore:${ref}`,
          reverse_adjustment_ref: ref,
          delta_atoms: points(1n),
          reason: "Restore reserved points",
        }),
      ).toMatchObject({ status: 200 });
    }

    const expected = [`points-refund:${refundId}`, legacyRef];
    if (bonus > 0n) expected.push(`points-refund-bonus:${refundId}`);
    const expectedRefs = [...expected, ...expected.map((ref) => `restore:${ref}`)].sort();
    type Page = { total: number; items: { kind: string; external_ref: string }[] };
    const adminPath = `/admin/v1/finance/transactions?billing_account_id=${customer.accountId}`;
    const admin = (search: string) => f.h.adminApi<Page>("GET", `${adminPath}&${search}`, f.admin);
    const [first, last, adjustment] = await Promise.all([
      admin("kind=REFUND&limit=1&offset=0"),
      admin("kind=REFUND&limit=50&offset=1"),
      admin("kind=ADJUST"),
    ]);
    expect(first).toMatchObject({ status: 200, data: { total: expectedRefs.length } });
    expect(last).toMatchObject({ status: 200, data: { total: expectedRefs.length } });
    expect(first.data.items).toHaveLength(1);
    expect([...first.data.items, ...last.data.items].map((row) => row.external_ref).sort()).toEqual(
      expectedRefs,
    );
    expect([...first.data.items, ...last.data.items].every((row) => row.kind === "REFUND")).toBe(
      true,
    );
    expect(adjustment).toMatchObject({
      status: 200,
      data: {
        total: 2,
        items: expect.arrayContaining(
          [
            { kind: "ADJUST", external_ref: manualRef },
            { kind: "ADJUST", external_ref: `restore:${manualRef}` },
          ].map((row) => expect.objectContaining(row)),
        ),
      },
    });
    const portal = await f.h.clientApi<Page>(
      "GET",
      `/api/v1/billing-accounts/${customer.accountId}/transactions?kind=REFUND`,
      customer.accessToken,
    );
    expect(portal).toMatchObject({ status: 200, data: { total: expectedRefs.length } });
    expect(portal.data.items.map((row) => row.external_ref).sort()).toEqual(expectedRefs);
  },
);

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

test("symptom: revoked member allocation with active bonus hold bypasses bonus clawback on refund", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-revoked-hold@example.test",
    "Revoked Bonus Hold Corp",
  );
  const dev = await addEnterpriseMember(
    enterprise,
    "ent-pts-revoked-dev@example.test",
    "DEVELOPER",
  );
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "100",
    bonus_points_atoms: points(30n),
    bonus_valid_days: null,
  });
  const order = await f.paidOrder(
    { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId },
    pkg,
  );
  const allocId = crypto.randomUUID();
  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
      enterprise.owner.accessToken,
      {
        operation_id: allocId,
        member_id: dev.memberId,
        amount_atoms: points(30n),
        expires_at: null,
        reason: "Bonus slice for hold",
      },
    ),
  ).toMatchObject({ status: 201 });

  const devKey = await f.h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.accountId}/api-keys`,
    dev.user.accessToken,
    { name: "revoked-hold-key" },
  );
  expect(devKey.status).toBe(201);

  const catalog = createCatalogRepository(f.h.gwDb);
  const supplier = await catalog.upsertUpstreamAccount({ name: "ent-revoked-bonus-hold" });
  const channel = await catalog.upsertChannel({
    account_id: supplier.id,
    name: "ent-revoked-bonus-hold",
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: f.h.mockUrl,
    secret_ciphertext: "fixture",
    rpm: 100,
    concurrency: 10,
  });
  const ledger = f.h.gateway.ledger;
  await ledger.rechargeSupplier({
    account_id: supplier.id,
    currency: "USD",
    external_ref: "ent-revoked-bonus-hold",
    amount_atoms: "10",
  });

  const requestId = crypto.randomUUID();
  try {
    expect(
      await ledger.acquireHold({
        request_id: requestId,
        attempt_id: crypto.randomUUID(),
        billing_account_id: enterprise.accountId,
        api_key_id: devKey.data.id,
        currency: "POINTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "ent-revoked-bonus-hold",
        customer_atoms: points(30n),
        supplier_atoms: "1",
        supplier_account_id: supplier.id,
        supplier_channel_id: channel.id,
        supplier_currency: "USD",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toMatchObject({ ok: true, held_atoms: points(30n) });

    expect(
      await f.h.clientApi(
        "POST",
        `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations/${allocId}/revoke`,
        enterprise.owner.accessToken,
        { operation_id: crypto.randomUUID(), reason: "Revoke while hold active" },
      ),
    ).toMatchObject({ status: 200 });

    expect(
      await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
        id: crypto.randomUUID(),
        refund_minor: "100",
      }),
    ).toMatchObject({ status: 409, data: { error: { code: "enterprise_bonus_allocated" } } });

    const directDebit = await f.h.gatewayInternalApi(
      "POST",
      `/internal/v1/wallets/${enterprise.accountId}/adjustments`,
      {
        currency: "POINTS",
        external_ref: `${POINTS_BONUS_REFUND_REFERENCE_PREFIX}${crypto.randomUUID()}`,
        delta_atoms: `-${points(30n)}`,
        lot_kind: "GRANT",
        target_lot_id: order.bonus_lot_id,
        point_refund_debit: true,
        reason: "Claw back while revoked child lot still held",
      },
    );
    expect(directDebit).toMatchObject({
      status: 409,
      data: { error: { code: "active_wallet_leases" } },
    });

    expect(await ledger.releaseHold(requestId)).toBe(true);
    const refundId = crypto.randomUUID();
    expect(
      await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
        id: refundId,
        refund_minor: "100",
      }),
    ).toMatchObject({
      status: 200,
      data: { state: "READY", points_atoms: points(100n), bonus_points_atoms: points(30n) },
    });
    expect((await ledger.auditConservation()).ok).toBe(true);
  } finally {
    await ledger.releaseHold(requestId);
  }
});

test("symptom: concurrent bonus allocation during DEBITING strands paid points in un-cancellable DEBITING state", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-toctou@example.test",
    "TOCTOU Refund Corp",
  );
  const dev = await addEnterpriseMember(enterprise, "ent-pts-toctou-dev@example.test", "DEVELOPER");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "100",
    bonus_points_atoms: points(30n),
    bonus_valid_days: null,
  });
  const order = await f.paidOrder(
    { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId },
    pkg,
  );
  const refundId = crypto.randomUUID();
  await f.h.conDb`
    INSERT INTO public.point_refunds (id, order_id, refund_minor, points_atoms, bonus_debit_limit_atoms, state, next_retry_at)
    VALUES (${refundId}, ${order.id}, 100, ${points(100n)}::numeric, ${points(30n)}::numeric, 'DEBITING', now() - interval '1 minute')
  `;

  const allocId = crypto.randomUUID();
  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
      enterprise.owner.accessToken,
      {
        operation_id: allocId,
        member_id: dev.memberId,
        amount_atoms: points(30n),
        expires_at: null,
        reason: "Concurrent bonus allocation before debit",
      },
    ),
  ).toMatchObject({ status: 201 });

  const replayed = await f.h.adminApi<{ state: string; bonus_points_atoms: string | null }>(
    "POST",
    `/internal/points-orders/${order.id}/refunds`,
    f.token,
    { id: refundId, refund_minor: "100" },
  );
  expect(replayed).toMatchObject({
    status: 200,
    data: { state: "REJECTED", bonus_points_atoms: null },
  });

  const walletAfterReject = await f.h.clientApi<{ assignable_atoms: string }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.accountId}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(walletAfterReject).toMatchObject({
    status: 200,
    data: { assignable_atoms: points(100n) },
  });
  expect(await f.orderDetails(order.id)).toMatchObject({
    status: 200,
    data: {
      refund_in_progress: false,
      refundable_minor: "0",
      refund_limit_reason: "enterprise_bonus_allocated",
    },
  });

  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations/${allocId}/revoke`,
      enterprise.owner.accessToken,
      { operation_id: crypto.randomUUID(), reason: "Revoke after rejected race" },
    ),
  ).toMatchObject({ status: 200 });

  expect(await f.orderDetails(order.id)).toMatchObject({
    status: 200,
    data: { refundable_minor: "100" },
  });
  expect(
    await f.h.gatewayInternalApi(
      "POST",
      `/internal/v1/wallets/${enterprise.accountId}/adjustments`,
      {
        currency: "POINTS",
        external_ref: `${POINTS_REFUND_REFERENCE_PREFIX}${refundId}`,
        delta_atoms: `-${points(100n)}`,
        lot_kind: "CASH",
        target_lot_id: order.lot_id,
        point_refund_debit: true,
        reason: "Reserve points for purchase refund",
      },
    ),
  ).toMatchObject({ status: 200, data: { funded_atoms: "0", delta_atoms: "0" } });

  const nextRefund = await f.h.adminApi<{ state: string; bonus_points_atoms: string }>(
    "POST",
    `/internal/points-orders/${order.id}/refunds`,
    f.token,
    { id: crypto.randomUUID(), refund_minor: "100" },
  );
  expect(nextRefund).toMatchObject({
    status: 200,
    data: { state: "READY", bonus_points_atoms: points(30n) },
  });
  expect((await f.h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test.each([false, true])(
  "property: a duplicate refund cannot become READY after the bonus rejection (lost reply: %s)",
  async (loseReply) => {
    const enterprise = await openPointsEnterpriseViaApplication(
      `ent-pts-refund-race-${loseReply}@example.test`,
      `Concurrent Refund ${loseReply}`,
    );
    const dev = await addEnterpriseMember(
      enterprise,
      `ent-pts-refund-race-dev-${loseReply}@example.test`,
      "DEVELOPER",
    );
    const customer = { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId };
    const order = await f.paidOrder(
      customer,
      await f.savePackage({
        payment_currency: "CNY",
        payment_minor: "100",
        bonus_points_atoms: points(30n),
      }),
    );
    const refund = { id: crypto.randomUUID(), refund_minor: "100" };
    const allocId = crypto.randomUUID();
    const allocations = `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`;
    const begin = () =>
      f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, refund);
    const rejected = Promise.withResolvers<number>();
    const reply = Promise.withResolvers<void>();
    let firstBonusRequest = true;
    f.h.setGatewayInterceptor(async (url, init, forward) => {
      if (
        !firstBonusRequest ||
        !url.endsWith("/adjustments") ||
        !String(init?.body).includes(POINTS_BONUS_REFUND_REFERENCE_PREFIX + refund.id)
      ) {
        return forward();
      }
      firstBonusRequest = false;
      const allocation = await f.h.clientApi("POST", allocations, customer.accessToken, {
        operation_id: allocId,
        member_id: dev.memberId,
        amount_atoms: points(30n),
        expires_at: null,
        reason: "Allocate bonus after the cash debit",
      });
      expect(allocation.status).toBe(201);
      const response = await forward();
      rejected.resolve(response.status);
      await reply.promise;
      return loseReply ? new Response("lost reply", { status: 503 }) : response;
    });
    const first = begin();
    try {
      expect(
        await Promise.race([
          rejected.promise,
          first.then(() => {
            throw new Error("Refund finished before Gateway rejected the allocated bonus");
          }),
        ]),
      ).toBe(409);
      expect(
        await f.h.clientApi("POST", `${allocations}/${allocId}/revoke`, customer.accessToken, {
          operation_id: crypto.randomUUID(),
          reason: "Return the allocated bonus before replaying the refund",
        }),
      ).toMatchObject({ status: 200 });

      const replay = await begin();
      reply.resolve();
      const initial = await first;
      const expected = { status: 200, data: { state: "REJECTED", bonus_points_atoms: null } };
      expect(replay).toMatchObject(expected);
      expect(initial).toMatchObject(expected);
      expect(await f.walletAtoms(customer)).toBe(points(130n));
      expect(
        await f.h.adminApi("POST", `/internal/points-orders/${order.id}/refunds`, f.token, {
          ...refund,
          id: crypto.randomUUID(),
        }),
      ).toMatchObject({ status: 200, data: { state: "READY", bonus_points_atoms: points(30n) } });
      expect((await f.h.gateway.ledger.auditConservation()).ok).toBe(true);
    } finally {
      reply.resolve();
      await first;
      f.h.setGatewayInterceptor(null);
    }
  },
);

test("symptom: manual negative adjustment on enterprise points skips unallocated GRANT lots and violates GIFT_FIRST", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-manual-adjust@example.test",
    "Manual Adjust Points Corp",
  );
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "1000",
    bonus_points_atoms: "0",
    bonus_valid_days: null,
  });
  await f.paidOrder(
    { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId },
    pkg,
  );
  const grantRes = await f.h.adminApi<{ lot_id: string }>(
    "POST",
    `/admin/v1/finance/billing-accounts/${enterprise.accountId}/grants`,
    f.admin,
    {
      external_ref: `manual-adjust-grant:${enterprise.accountId}`,
      amount_atoms: points(500n),
      reason: "Promo points grant",
    },
  );
  expect(grantRes.status).toBe(200);

  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${enterprise.accountId}/adjustments`,
      f.admin,
      {
        external_ref: `manual-grant-debit:${enterprise.accountId}`,
        delta_atoms: `-${points(300n)}`,
        lot_kind: "GRANT",
        reason: "Claw back partial promo grant",
      },
    ),
  ).toMatchObject({ status: 200, data: { funded_atoms: points(300n) } });

  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${enterprise.accountId}/adjustments`,
      f.admin,
      {
        external_ref: `manual-auto-debit:${enterprise.accountId}`,
        delta_atoms: `-${points(400n)}`,
        reason: "Auto GIFT_FIRST reduction",
      },
    ),
  ).toMatchObject({ status: 200, data: { funded_atoms: points(400n) } });

  const lots = await f.h.gwDb<{ kind: string; available_atoms: string; adjusted_atoms: string }[]>`
    SELECT l.kind, l.available_atoms::text, l.adjusted_atoms::text
    FROM public.wallet_lots l
    JOIN public.wallets w ON w.id = l.wallet_id
    WHERE w.billing_account_id = ${enterprise.accountId} AND l.enterprise_allocation_id IS NULL
    ORDER BY l.kind ASC
  `;
  expect([...lots]).toEqual([
    { kind: "CASH", available_atoms: points(800n), adjusted_atoms: points(200n) },
    { kind: "GRANT", available_atoms: "0", adjusted_atoms: points(500n) },
  ]);
  expect((await f.h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("symptom: member with earlier CASH allocation and later GRANT allocation spends CASH before GRANT on enterprise points", async () => {
  const enterprise = await openPointsEnterpriseViaApplication(
    "ent-pts-gift-first-multi@example.test",
    "Gift First Multi Alloc Corp",
  );
  const dev = await addEnterpriseMember(enterprise, "ent-pts-gf-dev@example.test", "DEVELOPER");
  const pkg = await f.savePackage({
    payment_currency: "CNY",
    payment_minor: "1000",
    bonus_points_atoms: "0",
    bonus_valid_days: null,
  });
  await f.paidOrder(
    { accessToken: enterprise.owner.accessToken, accountId: enterprise.accountId },
    pkg,
  );
  const cashAllocId = crypto.randomUUID();
  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
      enterprise.owner.accessToken,
      {
        operation_id: cashAllocId,
        member_id: dev.memberId,
        amount_atoms: points(500n),
        expires_at: new Date(Math.ceil((Date.now() + 7 * 24 * 3600_000) / 60_000) * 60_000)
          .toISOString()
          .replace(".000Z", "Z"),
        reason: "Earlier expiring cash allocation",
      },
    ),
  ).toMatchObject({ status: 201 });

  expect(
    await f.h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${enterprise.accountId}/grants`,
      f.admin,
      {
        external_ref: `later-gift-grant:${enterprise.accountId}`,
        amount_atoms: points(500n),
        reason: "Later promo grant",
      },
    ),
  ).toMatchObject({ status: 200 });

  const grantAllocId = crypto.randomUUID();
  expect(
    await f.h.clientApi(
      "POST",
      `/api/v1/billing-accounts/${enterprise.accountId}/member-allocations`,
      enterprise.owner.accessToken,
      {
        operation_id: grantAllocId,
        member_id: dev.memberId,
        amount_atoms: points(500n),
        expires_at: null,
        reason: "Later non-expiring grant allocation",
      },
    ),
  ).toMatchObject({ status: 201 });

  const devKey = await f.h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.accountId}/api-keys`,
    dev.user.accessToken,
    { name: "gift-first-multi-key" },
  );
  expect(devKey.status).toBe(201);

  const catalog = createCatalogRepository(f.h.gwDb);
  const supplier = await catalog.upsertUpstreamAccount({ name: "ent-gf-multi-supplier" });
  const channel = await catalog.upsertChannel({
    account_id: supplier.id,
    name: "ent-gf-multi-channel",
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: f.h.mockUrl,
    secret_ciphertext: "fixture",
    rpm: 100,
    concurrency: 10,
  });
  const ledger = f.h.gateway.ledger;
  await ledger.rechargeSupplier({
    account_id: supplier.id,
    currency: "USD",
    external_ref: "ent-gf-multi-recharge",
    amount_atoms: "100",
  });
  const billingPrice = await catalog.createPriceVersion({
    side: "CUSTOMER",
    currency: "POINTS",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: points(20n), denominator: "1" },
      output_tokens: { numerator: "0", denominator: "1" },
    },
    ceilings: { input_tokens: "100", output_tokens: "50" },
  });
  const costPrice = await catalog.createPriceVersion({
    side: "SUPPLIER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: "1", denominator: "10" },
      output_tokens: { numerator: "0", denominator: "1" },
    },
    ceilings: { input_tokens: "100", output_tokens: "50" },
  });
  const requestId = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const held = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: enterprise.accountId,
    api_key_id: devKey.data.id,
    currency: "POINTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "ent-gf-multi",
    customer_atoms: points(200n),
    supplier_atoms: "1",
    supplier_account_id: supplier.id,
    supplier_channel_id: channel.id,
    supplier_currency: "USD",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  expect(held).toMatchObject({ ok: true, held_atoms: points(200n) });
  expect(
    await ledger.commitTerminal({
      request_id: requestId,
      selected_attempt_id: attemptId,
      channel_id: channel.id,
      billing_price_id: billingPrice.id,
      cost_version_id: costPrice.id,
      usage: { input_tokens: "10", output_tokens: "0" },
      billing_pricing: { currency: "POINTS", rates: billingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: "USD", rates: costPrice.rates },
      supplier_currency: "USD",
    }),
  ).toMatchObject({ ok: true, customer_atoms: points(200n), debt_atoms: "0" });

  const spentRows = await f.h.gwDb<{ kind: string; spent_atoms: string }[]>`
    SELECT kind, spent_atoms::text FROM public.wallet_lots
    WHERE enterprise_allocation_id IN (${cashAllocId}, ${grantAllocId})
    ORDER BY kind ASC
  `;
  expect([...spentRows]).toEqual([
    { kind: "CASH", spent_atoms: "0" },
    { kind: "GRANT", spent_atoms: points(200n) },
  ]);
  expect((await ledger.auditConservation()).ok).toBe(true);
});
