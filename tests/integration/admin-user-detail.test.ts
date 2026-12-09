import { expect, test } from "bun:test";
import {
  accept,
  allocations,
  atoms,
  createEnterprise,
  grant,
  inviteExisting,
  registerEnterpriseFixture,
} from "./console-enterprise-fixture.ts";
import { adminAccess, h } from "./console-finance-fixture.ts";

registerEnterpriseFixture();

test("admins can read a user with no enterprise memberships, with profile fields only", async () => {
  const customer = await h.registerUser("personal-user-detail@test.invalid");
  const path = `/admin/v1/users/${customer.user.id}`;
  expect(await h.adminApi("GET", path, customer.accessToken)).toMatchObject({ status: 401 });
  expect(await h.adminApi("GET", path)).toMatchObject({ status: 401 });
  expect(
    await h.adminApi("GET", `/admin/v1/users/${crypto.randomUUID()}`, adminAccess),
  ).toMatchObject({
    status: 404,
  });
  const detail = await h.adminApi<{ user: object; organizations: unknown[] }>(
    "GET",
    path,
    adminAccess,
  );
  expect(detail.status).toBe(200);
  expect(detail.data.user).toEqual({
    id: customer.user.id,
    email: "personal-user-detail@test.invalid",
    display_name: expect.any(String),
    is_platform_admin: false,
    status: "ACTIVE",
    created_at: expect.any(String),
    last_login_at: expect.any(String),
  });
  expect(detail.data.organizations).toMatchObject([
    {
      id: customer.defaultOrgId,
      kind: "PERSONAL",
      billing_accounts: [{ id: customer.defaultBillingAccountId, enterprise_managed: false }],
    },
  ]);
});

test("an active legacy member is not waiting for enterprise wallet synchronization", async () => {
  const customer = await h.registerUser("legacy-user-detail@test.invalid");
  const legacy = await h.seedLegacyOrganization(customer.accessToken, {
    name: "Legacy detail test",
    slug: "legacy-detail-test",
  });
  expect(await h.adminApi("GET", `/admin/v1/users/${customer.user.id}`, adminAccess)).toMatchObject(
    {
      status: 200,
      data: {
        organizations: expect.arrayContaining([
          expect.objectContaining({
            id: legacy.data.id,
            memberships: [expect.objectContaining({ role: "OWNER", status: "ACTIVE" })],
            billing_accounts: [
              expect.objectContaining({
                id: legacy.data.default_billing_account_id,
                enterprise_managed: false,
              }),
            ],
          }),
        ]),
      },
    },
  );
});

test("user detail and allocation totals isolate accounts and retain a previous membership after rejoining", async () => {
  const customer = await h.registerUser("multi-org-user-detail@test.invalid");
  const first = await createEnterprise("first-owner-user-detail@test.invalid", 20);
  const second = await createEnterprise("second-owner-user-detail@test.invalid");
  const previousId = await accept(await inviteExisting(first, customer));
  const secondId = await accept(await inviteExisting(second, customer));

  const issue = async (enterprise: typeof first, memberId: string, cents: number) => {
    const input = grant(memberId, cents);
    const response = await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      input,
    );
    expect(response.status).toBe(201);
    return input.operation_id;
  };
  const oldMinor = await issue(first, previousId, 13);
  expect(
    await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${first.billing_account_id}/topups`,
      adminAccess,
      { external_ref: crypto.randomUUID(), amount_atoms: atoms(80) },
    ),
  ).toMatchObject({ status: 200 });
  const oldMajor = await issue(first, previousId, 21);
  expect(
    await h.gwDb`
    SELECT count(*)::int AS parts FROM public.wallet_lots WHERE enterprise_allocation_id = ${oldMajor}
  `,
  ).toEqual([{ parts: 2 }]);
  const secondGrant = await issue(second, secondId, 8);
  expect(
    await h.clientApi(
      "DELETE",
      `/api/v1/orgs/${first.organization_id}/members/${previousId}`,
      first.owner.accessToken,
    ),
  ).toMatchObject({ status: 200, data: { status: "REMOVED" } });
  const currentId = await accept(await inviteExisting(first, customer));
  expect(currentId).not.toBe(previousId);
  const currentGrant = await issue(first, currentId, 5);

  const detail = await h.adminApi<{ organizations: unknown[] }>(
    "GET",
    `/admin/v1/users/${customer.user.id}`,
    adminAccess,
  );
  expect(detail.status).toBe(200);
  expect(detail.data.organizations).toHaveLength(3);
  expect(detail.data.organizations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: customer.defaultOrgId,
        kind: "PERSONAL",
        billing_accounts: [expect.objectContaining({ id: customer.defaultBillingAccountId })],
      }),
      expect.objectContaining({
        id: first.organization_id,
        kind: "ENTERPRISE",
        memberships: [
          expect.objectContaining({ member_id: currentId, role: "DEVELOPER", status: "ACTIVE" }),
          expect.objectContaining({ member_id: previousId, status: "FORMER" }),
        ],
        billing_accounts: [expect.objectContaining({ id: first.billing_account_id })],
      }),
      expect.objectContaining({
        id: second.organization_id,
        memberships: [expect.objectContaining({ member_id: secondId, status: "ACTIVE" })],
        billing_accounts: [expect.objectContaining({ id: second.billing_account_id })],
      }),
    ]),
  );

  const page = (accountId: string, memberId: string, offset = 0) =>
    h.adminApi(
      "GET",
      `/admin/v1/finance/billing-accounts/${accountId}/member-allocations?member_id=${memberId}&limit=1&offset=${offset}`,
      adminAccess,
    );
  for (const [account, memberId, offset, expectedId, subtotal, total, status] of [
    [first, previousId, 0, oldMajor, 21, 34, "REVOKED"],
    [first, previousId, 1, oldMinor, 13, 34, "REVOKED"],
    [first, currentId, 0, currentGrant, 5, 5, "ACTIVE"],
    [second, secondId, 0, secondGrant, 8, 8, "ACTIVE"],
  ] as const) {
    expect(await page(account.billing_account_id, memberId, offset)).toMatchObject({
      status: 200,
      data: {
        items: [{ id: expectedId, member_id: memberId, amount_atoms: atoms(subtotal), status }],
        total: memberId === previousId ? 2 : 1,
        total_granted_atoms: atoms(total),
      },
    });
  }
  expect(await page(first.billing_account_id, secondId)).toMatchObject({
    status: 200,
    data: { items: [], total: 0, total_granted_atoms: "0" },
  });
});

test("client allocation list omits total_granted_atoms, grants and revokes record audit logs, and enterprise indexes serve lookups", async () => {
  const enterprise = await createEnterprise("audit-index-owner@test.invalid", 200);
  const dev1 = await h.registerUser("audit-index-dev1@test.invalid");
  const dev2 = await h.registerUser("audit-index-dev2@test.invalid");
  const m1 = await accept(await inviteExisting(enterprise, dev1));
  const m2 = await accept(await inviteExisting(enterprise, dev2));

  const single = grant(m1, 12);
  expect(
    await h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, single),
  ).toMatchObject({ status: 201 });

  const batchItems = [grant(m1, 7), grant(m2, 9)];
  expect(
    await h.clientApi("POST", `${allocations(enterprise)}/batch`, enterprise.owner.accessToken, {
      items: batchItems,
    }),
  ).toMatchObject({ status: 201 });

  const revokeOp = crypto.randomUUID();
  expect(
    await h.clientApi(
      "POST",
      `${allocations(enterprise)}/${single.operation_id}/revoke`,
      enterprise.owner.accessToken,
      { operation_id: revokeOp, reason: "Audit coverage revoke" },
    ),
  ).toMatchObject({ status: 200 });

  const clientList = await h.clientApi<{
    items: unknown[];
    total: number;
    total_granted_atoms?: string;
  }>(
    "GET",
    `${allocations(enterprise)}?member_id=${m1}&limit=10&offset=0`,
    enterprise.owner.accessToken,
  );
  expect(clientList.status).toBe(200);
  expect(clientList.data.total).toBe(2);
  expect(clientList.data.total_granted_atoms).toBeUndefined();

  const auditRows = await h.conDb<
    {
      action: string;
      actor_user_id: string;
      target_id: string;
      metadata: string | Record<string, unknown>;
    }[]
  >`
    SELECT action, actor_user_id, target_id, metadata
    FROM public.console_audit_logs
    WHERE org_id = ${enterprise.organization_id}
      AND action IN ('enterprise.allocation.grant', 'enterprise.allocation.revoke')
    ORDER BY created_at ASC, id ASC
  `;
  const parsedAudits = auditRows.map((row) => ({
    ...row,
    metadata:
      typeof row.metadata === "string"
        ? (JSON.parse(row.metadata) as Record<string, unknown>)
        : row.metadata,
  }));
  expect(parsedAudits).toHaveLength(4);
  expect(parsedAudits.filter((r) => r.action === "enterprise.allocation.grant")).toHaveLength(3);
  expect(
    parsedAudits.filter(
      (r) => r.action === "enterprise.allocation.grant" && r.metadata.batch === true,
    ),
  ).toHaveLength(2);
  expect(parsedAudits.find((r) => r.action === "enterprise.allocation.revoke")).toMatchObject({
    actor_user_id: enterprise.owner.user.id,
    target_id: single.operation_id,
    metadata: { operation_id: revokeOp },
  });

  const conIndexes = await h.conDb<{ indexname: string }[]>`
    SELECT indexname
    FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'enterprise_membership_history'
  `;
  expect(conIndexes.map((r) => r.indexname)).toEqual(
    expect.arrayContaining([
      "enterprise_membership_history_user_idx",
      "enterprise_membership_history_org_idx",
    ]),
  );

  const planRows = await h.gwDb.begin(async (tx) => {
    await tx`SET LOCAL enable_seqscan = off`;
    return tx<{ "QUERY PLAN": unknown }[]>`
      EXPLAIN (FORMAT JSON)
      SELECT a.member_id, COALESCE(SUM(a.amount_atoms), 0)::text AS total_granted_atoms
      FROM public.billing_accounts b
      JOIN public.enterprise_accounts e ON e.billing_account_id = b.id
      LEFT JOIN public.wallets w
        ON w.billing_account_id = b.id AND w.currency = b.currency
      LEFT JOIN public.enterprise_allocations a
        ON a.billing_account_id = b.id AND a.wallet_id = w.id AND a.member_id = ANY(${[m1, m2]}::uuid[])
      WHERE b.id = ${enterprise.billing_account_id}
      GROUP BY a.member_id
    `;
  });
  expect(JSON.stringify(planRows)).toContain("enterprise_allocations_member_idx");
});
