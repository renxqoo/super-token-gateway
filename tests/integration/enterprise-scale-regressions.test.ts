import { expect, test } from "bun:test";
import { adminAccess, h } from "./console-finance-fixture.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";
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

test("symptom: a missing Gateway allocation query is reported as a missing enterprise", async () => {
  const enterprise = await createEnterprise("allocation-contract-owner@test.invalid");
  const owner = enterprise.owner.accessToken;
  const adminPath = `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/member-allocations`;
  const internalPath = `/internal/v1/console/billing-accounts/${enterprise.billing_account_id}/enterprise/allocations`;
  expect(await h.clientApi("GET", allocations(enterprise), owner)).toMatchObject({
    status: 200,
    data: { items: [], total: 0 },
  });
  h.setGatewayInterceptor(async (url, init, forward) => {
    const path = new URL(url).pathname;
    if (
      (init?.method === "GET" && path === internalPath) ||
      (init?.method === "POST" && path === `${internalPath}/query`)
    ) {
      return new Response("404 Not Found", { status: 404 });
    }
    return forward();
  });
  try {
    const expected = { status: 503, data: { error: { code: "gateway_incompatible_api" } } };
    expect(await h.clientApi("GET", allocations(enterprise), owner)).toMatchObject(expected);
    expect(await h.adminApi("GET", adminPath, adminAccess)).toMatchObject(expected);
  } finally {
    h.setGatewayInterceptor(null);
  }
  expect(await h.adminApi("GET", adminPath, adminAccess)).toMatchObject({
    status: 200,
    data: { items: [], total: 0 },
  });
});

test.each([1, 3])(
  "symptom: reading enterprise allocations %i times writes mutation audit events",
  async (reads) => {
    const enterprise = await createEnterprise(`allocation-audit-${reads}@test.invalid`);
    const internalPath = `/internal/v1/console/billing-accounts/${enterprise.billing_account_id}/enterprise/allocations`;
    const adminPath = `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/member-allocations`;
    expect(await h.gatewayInternalApi("GET", internalPath)).toMatchObject({ status: 404 });
    for (let read = 0; read < reads; read++) {
      expect(
        await h.clientApi("GET", allocations(enterprise), enterprise.owner.accessToken),
      ).toMatchObject({
        status: 200,
        data: { items: [], total: 0 },
      });
      expect(await h.adminApi("GET", adminPath, adminAccess)).toMatchObject({
        status: 200,
        data: { items: [], total: 0 },
      });
    }
    expect(
      await h.gwDb`SELECT phase FROM public.admin_audit_events WHERE target = ${`${internalPath}/query`}`,
    ).toEqual([]);
  },
);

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

test.each([216, 217, 1001])(
  "property: allocation search paginates independently of the %i matching members",
  async (matchingCount) => {
    const prefix = `allocation-search-${matchingCount}`;
    const ownerEmail = `search-owner-${matchingCount}@test.invalid`;
    const enterprise = await createEnterprise(ownerEmail, 500);
    const emails = [`${prefix}-one@test.invalid`, `${prefix}-two@test.invalid`];
    const firstMember = await accept(await inviteMember(enterprise, emails[0]!));
    const secondMember = await accept(await inviteMember(enterprise, emails[1]!));
    const first = grant(firstMember, 10);
    const second = grant(secondMember, 20);
    for (const input of [first, second]) {
      expect(
        await h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, input),
      ).toMatchObject({ status: 201 });
    }
    await h.conDb`
      WITH users AS (
        INSERT INTO public.users (id, email, display_name, password_hash)
        SELECT gen_random_uuid(), ${prefix} || '-extra-' || n || '@test.invalid', ${prefix},
          (SELECT password_hash FROM public.users WHERE email = ${ownerEmail})
        FROM generate_series(1, ${matchingCount - 2}::int) AS n
        RETURNING id, email
      )
      INSERT INTO public.org_members (org_id, user_id, role, scope_id)
      SELECT ${enterprise.organization_id}, id, 'DEVELOPER',
        ('00000000-0000-4000-8000-' ||
          lpad((row_number() OVER (ORDER BY email) + ${matchingCount * 1000}::int)::text, 12, '0'))::uuid
      FROM users
    `;
    const search = `?search=${prefix}&limit=1`;
    const targets = [
      [allocations(enterprise), enterprise.owner.accessToken, h.clientApi],
      [
        `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/member-allocations`,
        adminAccess,
        h.adminApi,
      ],
    ] as const;
    for (const [path, token, api] of targets) {
      expect(await api("GET", path + search, token)).toMatchObject({
        status: 200,
        data: { total: 2, items: [{ id: second.operation_id, member_email: emails[1] }] },
      });
      expect(await api("GET", path + search + "&offset=1", token)).toMatchObject({
        status: 200,
        data: { total: 2, items: [{ id: first.operation_id, member_email: emails[0] }] },
      });
    }
  },
);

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

test.each([2, 3])(
  "property: symptom unsent revoked enterprise invitations counted toward hourly invite cap (limit %i)",
  async (hourlyLimit) => {
    const isolated = await createConsoleTestHarness({
      enableWorker: false,
      consoleConfigOverrides: {
        dbMaxConnections: 2,
        mail: {
          url: "https://mail.test.invalid/send",
          portalUrl: "https://console.test.invalid",
          from: "notify@test.invalid",
          token: "fixture-only",
          encryptionKey: "39".repeat(32),
          inviteHourlyLimit: hourlyLimit,
        },
      },
    });
    try {
      const boot = await isolated.bootstrapAdmin();
      const owner = await isolated.registerUser(`invite-cap-${hourlyLimit}@test.invalid`);
      const appId = crypto.randomUUID();
      expect(
        await isolated.clientApi("POST", "/api/v1/enterprise-applications", owner.accessToken, {
          id: appId,
          name: `Cap Org ${hourlyLimit}`,
          billing_currency: "USD",
          purpose: "Invite rate limit check",
        }),
      ).toMatchObject({ status: 201 });
      const opened = await isolated.adminApi<{ organization_id: string }>(
        "POST",
        `/admin/v1/enterprise-applications/${appId}/decision`,
        boot.accessToken,
        { operation_id: crypto.randomUUID(), decision: "APPROVE", reason: "Approve cap org" },
      );
      expect(opened.status).toBe(200);
      const orgId = opened.data.organization_id;

      for (let i = 0; i < hourlyLimit + 2; i++) {
        const unsent = await isolated.clientApi<{ id: string }>(
          "POST",
          `/api/v1/orgs/${orgId}/invitations`,
          owner.accessToken,
          { email: `unsent-${hourlyLimit}-${i}@test.invalid`, role: "DEVELOPER" },
        );
        expect(unsent.status).toBe(201);
        expect(
          await isolated.clientApi(
            "DELETE",
            `/api/v1/orgs/${orgId}/invitations/${unsent.data.id}`,
            owner.accessToken,
          ),
        ).toMatchObject({ status: 200 });
      }

      const delivered = await isolated.clientApi<{ id: string }>(
        "POST",
        `/api/v1/orgs/${orgId}/invitations`,
        owner.accessToken,
        { email: `sent-revoked-${hourlyLimit}@test.invalid`, role: "DEVELOPER" },
      );
      expect(delivered.status).toBe(201);
      await isolated.consoleRuntime.deliverMailOnce();
      expect(
        await isolated.clientApi(
          "DELETE",
          `/api/v1/orgs/${orgId}/invitations/${delivered.data.id}`,
          owner.accessToken,
        ),
      ).toMatchObject({ status: 200 });

      for (let i = 1; i < hourlyLimit; i++) {
        const pending = await isolated.clientApi(
          "POST",
          `/api/v1/orgs/${orgId}/invitations`,
          owner.accessToken,
          { email: `pending-${hourlyLimit}-${i}@test.invalid`, role: "DEVELOPER" },
        );
        expect(pending.status).toBe(201);
      }

      const blocked = await isolated.clientApi(
        "POST",
        `/api/v1/orgs/${orgId}/invitations`,
        owner.accessToken,
        { email: `over-cap-${hourlyLimit}@test.invalid`, role: "DEVELOPER" },
      );
      expect(blocked).toMatchObject({
        status: 429,
        data: { error: { code: "invitation_rate_limited" } },
      });
    } finally {
      await isolated.close();
    }
  },
);
