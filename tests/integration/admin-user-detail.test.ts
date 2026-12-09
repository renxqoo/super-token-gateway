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
