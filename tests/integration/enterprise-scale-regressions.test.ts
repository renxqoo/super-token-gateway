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

test("symptom: invitation list returned null delivery_status after mail delivery and FAILED after revoke", async () => {
  const enterprise = await createEnterprise("inv-delivery-owner@test.invalid", 500);
  const invitedEmail = "inv-delivery-member@test.invalid";
  const created = await h.clientApi<{ id: string; delivery_status: string }>(
    "POST",
    `/api/v1/orgs/${enterprise.organization_id}/invitations`,
    enterprise.owner.accessToken,
    { email: invitedEmail, role: "DEVELOPER" },
  );
  expect(created.status).toBe(201);
  expect(created.data.delivery_status).toBe("PENDING");

  await h.consoleRuntime.deliverMailOnce();
  const afterSend = await h.clientApi<{
    items: { id: string; status: string; delivery_status: string | null }[];
    total: number;
  }>(
    "GET",
    `/api/v1/orgs/${enterprise.organization_id}/invitations?status=PENDING`,
    enterprise.owner.accessToken,
  );
  expect(afterSend.status).toBe(200);
  expect(afterSend.data.total).toBe(1);
  expect(afterSend.data.items[0]).toMatchObject({
    id: created.data.id,
    status: "PENDING",
    delivery_status: "SENT",
  });

  const second = await h.clientApi<{ id: string }>(
    "POST",
    `/api/v1/orgs/${enterprise.organization_id}/invitations`,
    enterprise.owner.accessToken,
    { email: "inv-revoke-cancel@test.invalid", role: "DEVELOPER" },
  );
  expect(second.status).toBe(201);
  const revoked = await h.clientApi(
    "DELETE",
    `/api/v1/orgs/${enterprise.organization_id}/invitations/${second.data.id}`,
    enterprise.owner.accessToken,
  );
  expect(revoked.status).toBe(200);

  const afterRevoke = await h.clientApi<{
    items: { id: string; status: string; delivery_status: string | null }[];
    total: number;
  }>(
    "GET",
    `/api/v1/orgs/${enterprise.organization_id}/invitations?status=REVOKED`,
    enterprise.owner.accessToken,
  );
  expect(afterRevoke.status).toBe(200);
  expect(afterRevoke.data.items[0]).toMatchObject({
    id: second.data.id,
    status: "REVOKED",
    delivery_status: "CANCELLED",
  });
});

test("symptom: enterprise owner wallet returned aggregate member balance without personal quota and pool lots were crowded by allocations", async () => {
  const enterprise = await createEnterprise("wallet-split-owner@test.invalid", 1000);
  const devInvite = await inviteMember(enterprise, "wallet-split-dev@test.invalid");
  const devMemberId = await accept(devInvite);

  const membersRes = await h.clientApi<{
    items: { member_id: string; role: string }[];
    total: number;
  }>("GET", `/api/v1/orgs/${enterprise.organization_id}/members`, enterprise.owner.accessToken);
  expect(membersRes.status).toBe(200);
  expect(membersRes.data.total).toBe(2);
  expect(membersRes.data.items[0]?.role).toBe("OWNER");
  const ownerMemberId = membersRes.data.items[0]!.member_id;

  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(ownerMemberId, 120),
      )
    ).status,
  ).toBe(201);
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(devMemberId, 380),
      )
    ).status,
  ).toBe(201);

  const ownerWallet = await h.clientApi<Record<string, unknown>>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(ownerWallet.status).toBe(200);
  expect(ownerWallet.data).toMatchObject({
    enterprise_managed: true,
    assignable_atoms: atoms(500),
    member_available_atoms: atoms(500),
    enterprise_total_available_atoms: atoms(1000),
    self_member_available_atoms: atoms(120),
  });

  const adminWallet = await h.adminApi<Record<string, unknown>>(
    "GET",
    `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/wallet`,
    adminAccess,
  );
  expect(adminWallet.status).toBe(200);
  expect(adminWallet.data).toMatchObject({
    enterprise_managed: true,
    assignable_atoms: atoms(500),
    member_available_atoms: atoms(500),
    enterprise_total_available_atoms: atoms(1000),
  });
  const adminLots = adminWallet.data.lots as { kind: string }[];
  expect(adminLots.length).toBeGreaterThan(0);
  expect(adminLots.every((lot) => lot.kind !== "MEMBER_ALLOCATION")).toBe(true);

  const adminAllocs = await h.adminApi<{
    items: { member_id: string; member_email?: string }[];
    total: number;
  }>(
    "GET",
    `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/member-allocations?search=wallet-split-dev`,
    adminAccess,
  );
  expect(adminAllocs.status).toBe(200);
  expect(adminAllocs.data.total).toBe(1);
  expect(adminAllocs.data.items[0]).toMatchObject({
    member_id: devMemberId,
    member_email: "wallet-split-dev@test.invalid",
  });
});

test("symptom: lazy unsynced personal billing accounts flooded admin pending sync queue", async () => {
  await h.registerUser("lazy-personal-user-1@test.invalid");
  await h.registerUser("lazy-personal-user-2@test.invalid");

  const pending = await h.adminApi<{
    items: { entity_type: string; sync_status: string; last_sync_error: string | null }[];
    total: number;
  }>("GET", "/admin/v1/sync/pending?limit=50&offset=0", adminAccess);
  expect(pending.status).toBe(200);
  expect(pending.data.total).toBe(0);
  expect(pending.data.items).toEqual([]);
});

test("symptom: batch invite, batch allocation, member search, and paginated enterprise directories worked at scale", async () => {
  const enterprise = await createEnterprise("batch-scale-owner@test.invalid", 2000);
  const u1 = await h.registerUser("batch-dev-1@test.invalid");
  const u2 = await h.registerUser("batch-dev-2@test.invalid");

  const batchInvite = await h.clientApi<{
    succeeded: { email: string }[];
    failed: { email: string; code: string }[];
  }>(
    "POST",
    `/api/v1/orgs/${enterprise.organization_id}/invitations/batch`,
    enterprise.owner.accessToken,
    {
      items: [
        { email: u1.user.email, role: "DEVELOPER" },
        { email: u2.user.email, role: "DEVELOPER" },
        { email: u1.user.email, role: "DEVELOPER" },
      ],
    },
  );
  expect(batchInvite.status).toBe(201);
  expect(batchInvite.data.succeeded).toHaveLength(2);
  expect(batchInvite.data.failed).toEqual([
    expect.objectContaining({ email: u1.user.email, code: "duplicate_email" }),
  ]);

  await h.consoleRuntime.deliverMailOnce();
  const tokenFor = (email: string) => {
    const mail = h.mailedInvitations.findLast((item) => item.to.includes(email));
    const url = mail?.text.split("\n").find((line) => line.startsWith("https://"));
    return new URLSearchParams(new URL(url!).hash.slice(1)).get("invitation")!;
  };
  const m1 = await accept({
    user: u1,
    path: `/api/v1/invitations/${tokenFor(u1.user.email)}/accept`,
  });
  const m2 = await accept({
    user: u2,
    path: `/api/v1/invitations/${tokenFor(u2.user.email)}/accept`,
  });

  const batchAlloc = await h.clientApi<{
    succeeded: { status: string }[];
    failed: unknown[];
  }>("POST", `${allocations(enterprise)}/batch`, enterprise.owner.accessToken, {
    items: [grant(m1, 200), grant(m2, 300)],
  });
  expect(batchAlloc.status).toBe(201);
  expect(batchAlloc.data.succeeded).toHaveLength(2);
  expect(batchAlloc.data.failed).toHaveLength(0);

  const key1 = await issueKey(enterprise.billing_account_id, u1.accessToken);
  expect((await inference(key1, "batch-scale-use-1")).status).toBe(200);

  const adminOrgs = await h.adminApi<{
    items: { id: string; kind: string }[];
    total: number;
  }>("GET", "/admin/v1/orgs?kind=ENTERPRISE&limit=10&offset=0", adminAccess);
  expect(adminOrgs.status).toBe(200);
  expect(adminOrgs.data.total).toBeGreaterThanOrEqual(1);
  expect(adminOrgs.data.items.every((org) => org.kind === "ENTERPRISE")).toBe(true);

  const adminOrgMembers = await h.adminApi<{
    items: { email: string }[];
    total: number;
  }>(
    "GET",
    `/admin/v1/orgs/${enterprise.organization_id}/members?search=batch-dev-2&limit=10&offset=0`,
    adminAccess,
  );
  expect(adminOrgMembers.status).toBe(200);
  expect(adminOrgMembers.data.total).toBe(1);
  expect(adminOrgMembers.data.items[0]?.email).toBe("batch-dev-2@test.invalid");

  const adminAccounts = await h.adminApi<{
    items: { id: string; enterpriseManaged: boolean }[];
  }>(
    "GET",
    "/admin/v1/billing-accounts?search=Enterprise%20allocation&limit=10&offset=0",
    adminAccess,
  );
  expect(adminAccounts.status).toBe(200);
  expect(adminAccounts.data.items.some((acct) => acct.id === enterprise.billing_account_id)).toBe(
    true,
  );

  const clientKeys = await h.clientApi<{
    items: { member_email?: string }[];
    total: number;
  }>(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/api-keys?member_id=${m1}&limit=10&offset=0`,
    enterprise.owner.accessToken,
  );
  expect(clientKeys.status).toBe(200);
  expect(clientKeys.data.total).toBe(1);
  expect(clientKeys.data.items[0]?.member_email).toBe("batch-dev-1@test.invalid");
});
