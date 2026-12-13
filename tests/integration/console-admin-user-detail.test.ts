import { expect, test } from "bun:test";
import { adminAccess, h } from "./console-finance-fixture.ts";
import {
  accept,
  allocations,
  atoms,
  createEnterprise,
  grant,
  inference,
  inviteExisting,
  inviteMember,
  issueKey,
  registerEnterpriseFixture,
} from "./console-enterprise-fixture.ts";

registerEnterpriseFixture();

test("admin user detail keeps personal funds and each current enterprise member's quota separate", async () => {
  const enterprise = await createEnterprise("detail-owner@test.invalid");
  const otherEnterprise = await createEnterprise("detail-other-owner@test.invalid");
  const invite = await inviteMember(enterprise, "detail-member@test.invalid");
  const memberId = await accept(invite);
  const otherMemberId = await accept(await inviteExisting(otherEnterprise, invite.user));
  const personalId = invite.user.defaultBillingAccountId;
  const path = `/admin/v1/users/${invite.user.user.id}`;

  expect((await h.adminApi("GET", path, invite.user.accessToken)).status).toBe(401);
  const topup = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${personalId}/topups`,
    adminAccess,
    { external_ref: crypto.randomUUID(), amount_atoms: atoms(35) },
  );
  expect(topup.status).toBe(200);
  const funded = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    grant(memberId, 60),
  );
  expect(funded.status).toBe(201);
  const key = await issueKey(enterprise.billing_account_id, invite.user.accessToken);
  expect((await inference(key, "user-detail-member-quota")).status).toBe(200);

  const detail = await h.adminApi("GET", path, adminAccess);
  expect(detail.status).toBe(200);
  expect(detail.data.organizations).toHaveLength(3);
  expect(detail.data.organizations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "PERSONAL",
        billing_accounts: [
          expect.objectContaining({
            id: personalId,
            wallet: { available_atoms: atoms(35) },
            member_quota: null,
          }),
        ],
      }),
      expect.objectContaining({
        id: enterprise.organization_id,
        memberships: [expect.objectContaining({ member_id: memberId, status: "ACTIVE" })],
        billing_accounts: [
          expect.objectContaining({
            id: enterprise.billing_account_id,
            wallet: null,
            member_quota: {
              status: "ASSIGNED",
              available_atoms: atoms(40),
              spent_atoms: atoms(20),
              total_granted_atoms: atoms(60),
            },
          }),
        ],
      }),
      expect.objectContaining({
        id: otherEnterprise.organization_id,
        memberships: [expect.objectContaining({ member_id: otherMemberId, status: "ACTIVE" })],
        billing_accounts: [
          expect.objectContaining({
            id: otherEnterprise.billing_account_id,
            member_quota: { status: "UNASSIGNED" },
          }),
        ],
      }),
    ]),
  );
});

test("malformed wallet summaries leave admin user details and enterprise quotas available", async () => {
  const enterprise = await createEnterprise("detail-wallet-response-owner@test.invalid");
  const userId = enterprise.owner.user.id;
  const personalId = enterprise.owner.defaultBillingAccountId;
  const path = `/admin/v1/users/${userId}`;
  const topup = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${personalId}/topups`,
    adminAccess,
    { external_ref: crypto.randomUUID(), amount_atoms: atoms(15) },
  );
  expect(topup.status).toBe(200);
  expect(await h.adminApi("GET", path, adminAccess)).toMatchObject({
    status: 200,
    data: {
      organizations: expect.arrayContaining([
        expect.objectContaining({
          kind: "PERSONAL",
          billing_accounts: [
            expect.objectContaining({ id: personalId, wallet: { available_atoms: atoms(15) } }),
          ],
        }),
      ]),
    },
  });

  h.setGatewayInterceptor(async (url, _init, forward) =>
    new URL(url).pathname === "/internal/v1/wallets/query" ? Response.json({}) : forward(),
  );
  try {
    expect(await h.adminApi("GET", path, adminAccess)).toMatchObject({
      status: 200,
      data: {
        user: { id: userId },
        organizations: expect.arrayContaining([
          expect.objectContaining({
            kind: "PERSONAL",
            billing_accounts: [expect.objectContaining({ id: personalId, wallet: null })],
          }),
          expect.objectContaining({
            id: enterprise.organization_id,
            billing_accounts: [expect.objectContaining({ member_quota: { status: "UNASSIGNED" } })],
          }),
        ]),
      },
    });
  } finally {
    h.setGatewayInterceptor(null);
  }
});
