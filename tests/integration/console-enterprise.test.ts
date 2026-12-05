import { expect, test } from "bun:test";
import { waitFor } from "./adversarial-billing-fixture.ts";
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
  latestMailToken,
  registerEnterpriseFixture,
  type Account,
} from "./console-enterprise-fixture.ts";

registerEnterpriseFixture();

test("platform-created customer keeps its ID through activation and cannot log in or gain privileges first", async () => {
  const email = "admin-created@test.invalid";
  const userId = crypto.randomUUID();
  const request = { id: userId, email, display_name: "Provisioned customer" };
  const outsider = await h.registerUser("admin-create-outsider@test.invalid");
  expect((await h.adminApi("POST", "/admin/v1/users", outsider.accessToken, request)).status).toBe(
    401,
  );
  const created = await h.adminApi("POST", "/admin/v1/users", adminAccess, request);
  expect(created).toMatchObject({
    status: 201,
    data: { id: userId, status: "PENDING_ACTIVATION" },
  });
  expect(created.data.password_hash).toBeUndefined();
  expect((await h.adminApi("POST", "/admin/v1/users", adminAccess, request)).data).toEqual(
    created.data,
  );
  expect(
    (
      await h.adminApi("POST", "/admin/v1/users", adminAccess, {
        ...request,
        id: crypto.randomUUID(),
      })
    ).status,
  ).toBe(409);
  await h.consoleRuntime.deliverMailOnce();
  expect(h.mailedInvitations.some((mail) => mail.to.includes(email))).toBe(false);
  expect(
    (
      await h.adminApi("PATCH", "/admin/v1/users/" + userId, adminAccess, {
        status: "ACTIVE",
        is_platform_admin: true,
      })
    ).status,
  ).toBe(409);
  const login = () =>
    h.clientApi("POST", "/api/v1/auth/login", undefined, {
      email,
      password: "CustomerChoosesTheirOwnPassword!",
    });
  expect((await login()).status).toBe(401);
  expect(
    (
      await h.adminApi("POST", "/admin/v1/user-invitations", adminAccess, {
        ...request,
        id: crypto.randomUUID(),
      })
    ).status,
  ).toBe(201);
  const token = await latestMailToken(email);
  const activate = () =>
    h.clientApi("POST", "/api/v1/auth/user-invitations/accept", undefined, {
      email,
      display_name: "Customer",
      password: "CustomerChoosesTheirOwnPassword!",
      invitation_token: token,
    });
  const outcomes = await Promise.all([activate(), activate()]);
  expect(outcomes.filter((result) => result.status === 201)).toHaveLength(1);
  expect(outcomes.find((result) => result.status === 201)?.data.user).toMatchObject({
    id: userId,
    is_platform_admin: false,
  });
  expect((await login()).data.user).toMatchObject({ id: userId });
  expect(
    await h.conDb`SELECT count(*)::int AS count FROM public.organizations WHERE owner_user_id = ${userId}`,
  ).toEqual([{ count: 1 }]);
});

test("approval is owner-scoped and approval cannot race a withdrawal into creating two workspaces", async () => {
  const owner = await h.registerUser("approval-owner@test.invalid");
  const other = await h.registerUser("approval-other@test.invalid");
  const id = crypto.randomUUID();
  const apply = { id, name: "Pending workspace", purpose: "Models" };
  const appPath = "/api/v1/enterprise-applications";
  const pending = await h.clientApi("POST", appPath, owner.accessToken, apply);
  expect(pending.status).toBe(201);
  const direct = await h.clientApi("POST", "/api/v1/orgs", owner.accessToken, {
    name: "Direct",
    slug: "direct",
  });
  expect(direct).toMatchObject({
    status: 404,
  });
  expect((await h.clientApi("GET", `${appPath}/${id}`, other.accessToken)).status).toBe(404);
  expect(
    (
      await h.adminApi(
        "POST",
        `/admin/v1/enterprise-applications/${id}/decision`,
        owner.accessToken,
        {
          operation_id: crypto.randomUUID(),
          decision: "APPROVE",
          reason: "Unauthorized",
        },
      )
    ).status,
  ).toBe(401);
  const decision = await Promise.all([
    h.clientApi("POST", `${appPath}/${id}/withdraw`, owner.accessToken),
    h.adminApi("POST", `/admin/v1/enterprise-applications/${id}/decision`, adminAccess, {
      operation_id: crypto.randomUUID(),
      decision: "APPROVE",
      reason: "Approved",
    }),
  ]);
  expect(decision.map((res) => res.status).sort()).toEqual([200, 409]);
  const result = await h.clientApi<Account>("GET", `${appPath}/${id}`, owner.accessToken);
  expect(result.data.status).toBe(decision[0]!.status === 200 ? "WITHDRAWN" : "OPEN");
  expect(Boolean(result.data.billing_account_id)).toBe(decision[1]!.status === 200);
});

test("pending invitees, forged member identifiers, malformed expirations and duplicate grants conserve cash", async () => {
  const enterprise = await createEnterprise("grant-owner@test.invalid");
  const invitation = await inviteMember(enterprise, "grant-member@test.invalid");
  const bad = await h.clientApi("POST", invitation.path, enterprise.owner.accessToken);
  expect(bad.status).toBe(403);
  const fake = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    grant(invitation.user.user.id, 30),
  );
  expect(fake.status).toBe(404);
  const memberId = await accept(invitation);
  for (const value of [
    "2026-11-31T10:00:00+08:00",
    "2090-01-01T10:00:01Z",
    "2000-01-01T10:00:00Z",
  ]) {
    const rejected = await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      grant(memberId, 30, value),
    );
    expect(rejected.status).toBe(400);
  }
  const denied = await h.clientApi(
    "POST",
    allocations(enterprise),
    invitation.user.accessToken,
    grant(memberId, 30),
  );
  expect(denied.status).toBe(403);
  const operation = grant(memberId, 30);
  const requests = await Promise.all(
    [operation, operation].map((body) =>
      h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, body),
    ),
  );
  expect(requests.map((response) => response.status)).toEqual([201, 201]);
  const conflict = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    {
      ...operation,
      amount_atoms: atoms(31),
    },
  );
  expect(conflict.status).toBe(409);
  const ledger = await h.gatewayInternalApi(
    "GET",
    `/internal/v1/console/billing-accounts/${enterprise.billing_account_id}/enterprise/balance`,
  );
  expect(ledger.data).toMatchObject({
    assignable_atoms: atoms(70),
    member_available_atoms: atoms(30),
  });
  const mismatches = await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation");
  expect(mismatches.status).toBe(200);
});

test("a lost Gateway membership acknowledgment defers allocation until reconciliation confirms it", async () => {
  const enterprise = await createEnterprise("join-sync-owner@test.invalid");
  const invite = await inviteMember(enterprise, "join-sync-member@test.invalid");
  const canSwitch = async () => {
    const me = await h.clientApi<{ organizations: { org_id: string }[] }>(
      "GET",
      "/api/v1/auth/me",
      invite.user.accessToken,
    );
    return me.data.organizations.some((item) => item.org_id === enterprise.organization_id);
  };
  h.setGatewayInterceptor(async (url, init, forward) => {
    const response = await forward();
    if (init?.method !== "PUT" || !url.includes("/enterprise/members/")) return response;
    expect(response.status).toBe(200);
    await response.body?.cancel();
    return Response.json(
      { error: { code: "upstream_unavailable", message: "Fixture reply lost" } },
      { status: 503 },
    );
  });
  let request: ReturnType<typeof grant>;
  try {
    const pending = await h.clientApi<{ member_id: string; status: string }>(
      "POST",
      invite.path,
      invite.user.accessToken,
    );
    expect(pending).toMatchObject({ status: 202, data: { status: "SYNCING" } });
    request = grant(pending.data.member_id, 30);
    const denied = await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      request,
    );
    expect(denied).toMatchObject({ status: 409, data: { error: { code: "member_not_active" } } });
    expect(await canSwitch()).toBe(false);
  } finally {
    h.setGatewayInterceptor(null);
  }
  const until = performance.now() + 3000;
  while (!(await canSwitch()) && performance.now() < until) await Bun.sleep(10);
  expect(await canSwitch()).toBe(true);
  const granted = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    request,
  );
  expect(granted.status).toBe(201);
  const wallet = await h.clientApi(
    "GET",
    "/api/v1/billing-accounts/" + enterprise.billing_account_id + "/wallet",
    enterprise.owner.accessToken,
  );
  expect(wallet.data).toMatchObject({
    assignable_atoms: atoms(70),
    member_available_atoms: atoms(30),
  });
});

test("same idempotency key and body are independent across members while each allocation remains isolated", async () => {
  const enterprise = await createEnterprise("call-owner@test.invalid");
  const a = await inviteMember(enterprise, "call-a@test.invalid");
  const b = await inviteMember(enterprise, "call-b@test.invalid");
  const [memberA, memberB] = await Promise.all([accept(a), accept(b)]);
  for (const memberId of [memberA, memberB]) {
    const funded = await h.clientApi(
      "POST",
      allocations(enterprise),
      enterprise.owner.accessToken,
      grant(memberId, 45),
    );
    expect(funded.status).toBe(201);
  }
  const keyPath = `/api/v1/billing-accounts/${enterprise.billing_account_id}/api-keys`;
  const keys = await Promise.all(
    [a, b].map(({ user }) =>
      h.clientApi<{ key: string }>("POST", keyPath, user.accessToken, { name: "Enterprise key" }),
    ),
  );
  expect(keys.map((key) => key.status)).toEqual([201, 201]);
  const modelCall = (key: string, identity: string) =>
    fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "idempotency-key": identity,
      },
      body: JSON.stringify({
        model: "audit-gpt",
        messages: [{ role: "user", content: "Account isolation" }],
        max_tokens: 100,
      }),
    });
  const first = await modelCall(keys[0]!.data.key, "shared-work");
  const second = await modelCall(keys[1]!.data.key, "shared-work");
  expect([first.status, second.status]).toEqual([200, 200]);
  expect(first.headers.get("x-request-id")).not.toBe(second.headers.get("x-request-id"));
  const replay = await modelCall(keys[0]!.data.key, "shared-work");
  expect(replay.status).toBe(409);
  expect(replay.headers.get("x-request-id")).toBe(first.headers.get("x-request-id"));
  const rejected = await modelCall(keys[0]!.data.key, "new-work");
  expect(rejected.status).toBe(402);
  const own = await h.clientApi<{ items: { member_id: string; spent_atoms: string }[] }>(
    "GET",
    allocations(enterprise),
    a.user.accessToken,
  );
  expect(own.data.items).toHaveLength(1);
  expect(own.data.items[0]).toMatchObject({ member_id: memberA, spent_atoms: atoms(20) });
  const account = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
  const memberWallet = await h.clientApi("GET", `${account}/wallet`, a.user.accessToken);
  expect(memberWallet.data).toMatchObject({
    member_available_atoms: atoms(25),
    member_spent_atoms: atoms(20),
  });
  expect(memberWallet.data.assignable_atoms).toBeUndefined();
  const charges = (accessToken: string) =>
    h.clientApi<{ items: { request_id: string }[]; total: number }>(
      "GET",
      `${account}/charges`,
      accessToken,
    );
  const firstId = first.headers.get("x-request-id")!;
  const secondId = second.headers.get("x-request-id")!;
  const checkVisibleCharges = async (
    token: string,
    expectedIds: readonly string[],
    role: string,
  ) => {
    const result = await charges(token);
    expect(result.status, role).toBe(200);
    expect(result.data.total, role).toBe(expectedIds.length);
    expect(result.data.items.map((item) => item.request_id).sort(), role).toEqual(
      [...expectedIds].sort(),
    );
    for (const id of [firstId, secondId]) {
      const detail = await h.clientApi("GET", `${account}/charges/by-request/${id}`, token);
      expect(detail.status, `${role} ${id}`).toBe(expectedIds.includes(id) ? 200 : 404);
    }
  };
  await checkVisibleCharges(a.user.accessToken, [firstId], "original member");
  await checkVisibleCharges(enterprise.owner.accessToken, [firstId, secondId], "original owner");
  const membership = `/api/v1/orgs/${enterprise.organization_id}/members/${memberB}`;
  for (const [role, visible] of [
    ["FINANCE", [firstId, secondId]],
    ["ADMIN", [secondId]],
    ["OWNER", [firstId, secondId]],
    ["VIEWER", [secondId]],
    ["DEVELOPER", [secondId]],
    ["FINANCE", [firstId, secondId]],
  ] as const) {
    const changed = await h.clientApi("PATCH", membership, enterprise.owner.accessToken, { role });
    expect(changed.status, role).toBe(200);
    await checkVisibleCharges(b.user.accessToken, visible, role);
  }
  await h.consoleRuntime.pullOutboxOnce();
  const aggregate = await h.clientApi<{ items: { user_id: string }[] }>(
    "GET",
    `${account}/usage/by-member`,
    enterprise.owner.accessToken,
  );
  expect(aggregate.data.items.map((row) => row.user_id).sort()).toEqual(
    [a.user.user.id, b.user.user.id].sort(),
  );
  const removed = await h.clientApi(
    "DELETE",
    `/api/v1/orgs/${enterprise.organization_id}/members/${memberA}`,
    enterprise.owner.accessToken,
  );
  expect(removed.status).toBe(200);
  expect((await modelCall(keys[0]!.data.key, "after-removal")).status).toBe(401);
  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("new-email代开 waits for activation, invalidates a resent link and creates one enterprise", async () => {
  const email = "open-owner@test.invalid";
  const id = crypto.randomUUID();
  const pending = await h.adminApi("POST", "/admin/v1/enterprise-openings", adminAccess, {
    id,
    name: "A new company",
    purpose: "Corporate work",
    owner_email: email,
    owner_display_name: "New Owner",
  });
  expect(pending).toMatchObject({ status: 202, data: { status: "WAITING_FOR_OWNER" } });
  const oldToken = await latestMailToken(email);
  const resent = await h.adminApi("POST", `/admin/v1/user-invitations/${id}/resend`, adminAccess);
  expect(resent.status).toBe(200);
  const newToken = await latestMailToken(email);
  expect(newToken).not.toBe(oldToken);
  const register = {
    email,
    display_name: "New Owner",
    password: "My-test-password-2026!",
    confirm_enterprise_owner: true,
  };
  const route = "/api/v1/auth/user-invitations/accept";
  expect(
    await h.clientApi("POST", "/api/v1/auth/user-invitations/preview", undefined, {
      invitation_token: newToken,
    }),
  ).toMatchObject({
    status: 200,
    data: { kind: "ENTERPRISE_OWNER", enterprise_name: "A new company" },
  });
  expect(
    await h.clientApi("POST", route, undefined, {
      ...register,
      invitation_token: newToken,
      confirm_enterprise_owner: false,
    }),
  ).toMatchObject({ status: 400, data: { error: { code: "ownership_confirmation_required" } } });
  const stale = await h.clientApi("POST", route, undefined, {
    ...register,
    invitation_token: oldToken,
  });
  expect(stale.status).toBe(403);
  const wrong = await h.clientApi("POST", route, undefined, {
    ...register,
    email: "wrong-owner@test.invalid",
    invitation_token: newToken,
  });
  expect(wrong.status).toBe(403);
  const activated = await h.clientApi<{ access_token: string }>("POST", route, undefined, {
    ...register,
    invitation_token: newToken,
  });
  expect(activated.status).toBe(201);
  const replay = await h.clientApi("POST", route, undefined, {
    ...register,
    invitation_token: newToken,
  });
  expect(replay.status).toBe(403);
  const readOpening = () =>
    h.adminApi<Account>("GET", `/admin/v1/enterprise-openings/${id}`, adminAccess);
  await waitFor(async () => {
    const response = await readOpening();
    expect(response.status).toBe(200);
    expect(["OPENING", "OPEN"]).toContain(response.data.status);
    return response.data.status === "OPEN";
  });
  const opened = await readOpening();
  expect(opened).toMatchObject({ status: 200, data: { status: "OPEN" } });
  const me = await h.clientApi<{ organizations: { org_id: string; kind: string; role: string }[] }>(
    "GET",
    "/api/v1/auth/me",
    activated.data.access_token,
  );
  expect(me.data.organizations.map((org) => org.kind).sort()).toEqual(["ENTERPRISE", "PERSONAL"]);
  expect(
    me.data.organizations.find((org) => org.org_id === opened.data.organization_id)?.role,
  ).toBe("OWNER");
});

test("competing grants reserve cash once and a debit cannot remove assigned cash", async () => {
  const enterprise = await createEnterprise("competition-owner@test.invalid");
  const arrivals = [
    await inviteMember(enterprise, "competition-a@test.invalid"),
    await inviteMember(enterprise, "competition-b@test.invalid"),
  ];
  const members = await Promise.all(arrivals.map(accept));
  const replies = await Promise.all(
    members.map((id) =>
      h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, grant(id, 70)),
    ),
  );
  expect(replies.map((response) => response.status).sort()).toEqual([201, 409]);
  const debit = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${enterprise.billing_account_id}/adjustments`,
    adminAccess,
    {
      external_ref: crypto.randomUUID(),
      delta_atoms: "-" + atoms(31),
      reason: "Controlled adjustment",
      force_debt: true,
    },
  );
  expect(debit.status).toBe(409);
  const wallet = await h.clientApi(
    "GET",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/wallet`,
    enterprise.owner.accessToken,
  );
  expect(wallet.data).toMatchObject({
    assignable_atoms: atoms(30),
    member_available_atoms: atoms(70),
    member_reserved_atoms: "0",
  });
  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("one enterprise expiry fences only its Key and returns a late refund to that enterprise", async () => {
  const enterprise = await createEnterprise("expiry-owner@test.invalid");
  const invite = await inviteMember(enterprise, "expiry-member@test.invalid");
  const memberId = await accept(invite);
  const other = await createEnterprise("expiry-other-owner@test.invalid");
  const memberB = await accept(await inviteExisting(other, invite.user));
  const [idA, idB] = [enterprise.billing_account_id, other.billing_account_id];
  const expires = new Date((Math.floor(Date.now() / 60_000) + 2) * 60_000)
    .toISOString()
    .replace(".000Z", "Z");
  const grantA = grant(memberId, 60, expires);
  const funding = await Promise.all([
    h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, grantA),
    h.clientApi("POST", allocations(other), other.owner.accessToken, grant(memberB, 60)),
    h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${invite.user.defaultBillingAccountId}/topups`,
      adminAccess,
      { external_ref: crypto.randomUUID(), amount_atoms: atoms(100) },
    ),
  ]);
  expect(funding.map((response) => response.status)).toEqual([201, 201, 200]);
  const [keyA, keyB, keyPersonal] = await Promise.all(
    [idA, idB, invite.user.defaultBillingAccountId].map((id) =>
      issueKey(id, invite.user.accessToken),
    ),
  );
  const original = await inference(keyA!, "before-expiry");
  expect(original.status).toBe(200);
  const requestId = original.headers.get("x-request-id");
  const charge = await h.clientApi<{ id: string }>(
    "GET",
    `/api/v1/billing-accounts/${idA}/charges/by-request/${requestId}`,
    enterprise.owner.accessToken,
  );
  expect(charge.status).toBe(200);
  await h.gwDb`
    UPDATE public.enterprise_allocations SET expires_at = date_trunc('minute', clock_timestamp())
    WHERE id = ${grantA.operation_id}
  `;
  const attempts = await Promise.all(
    [keyA!, keyB!, keyPersonal!].map((key) => inference(key, "after-expiry")),
  );
  expect(attempts.map((attempt) => attempt.status)).toEqual([402, 200, 200]);
  const refunded = await h.adminApi(
    "POST",
    `/admin/v1/finance/charges/${charge.data.id}/refunds`,
    adminAccess,
    { external_ref: crypto.randomUUID(), amount_atoms: atoms(8), reason: "Late refund" },
  );
  expect(refunded.status).toBe(200);
  const [walletA, walletB] = await Promise.all([
    h.clientApi("GET", `/api/v1/billing-accounts/${idA}/wallet`, enterprise.owner.accessToken),
    h.clientApi("GET", `/api/v1/billing-accounts/${idB}/wallet`, other.owner.accessToken),
  ]);
  expect(walletA.data).toMatchObject({
    assignable_atoms: atoms(88),
    member_available_atoms: "0",
    member_spent_atoms: atoms(12),
  });
  expect(walletB.data).toMatchObject({
    assignable_atoms: atoms(40),
    member_available_atoms: atoms(40),
    member_spent_atoms: atoms(20),
  });
  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("concurrent attempts to bind one API Key cannot move it to a different member", async () => {
  const enterprise = await createEnterprise("binding-owner@test.invalid");
  const a = await inviteMember(enterprise, "binding-a@test.invalid");
  const b = await inviteMember(enterprise, "binding-b@test.invalid");
  const [aId, bId] = await Promise.all([accept(a), accept(b)]);
  const id = crypto.randomUUID();
  const requests = await Promise.all(
    [aId, bId].map((member_id) =>
      h.gatewayInternalApi<{ key?: string }>("PUT", "/internal/v1/api-keys", {
        id,
        billing_account_id: enterprise.billing_account_id,
        enterprise_member_id: member_id,
      }),
    ),
  );
  expect(requests.map((item) => item.status).sort()).toEqual([200, 409]);
  const winner = requests.findIndex((item) => item.status === 200);
  const [winningMember, losingMember] = winner === 0 ? [aId, bId] : [bId, aId];
  const first = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    grant(winningMember, 60),
  );
  expect(first.status).toBe(201);
  const foreign = await h.gatewayInternalApi("PUT", "/internal/v1/api-keys", {
    id,
    billing_account_id: enterprise.billing_account_id,
    enterprise_member_id: losingMember,
  });
  expect(foreign.status).toBe(409);
  expect((await inference(requests[winner]!.data.key!, "bound-key")).status).toBe(200);
  const scoped = await h.clientApi<{ items: { member_id: string; spent_atoms: string }[] }>(
    "GET",
    allocations(enterprise) + "?member_id=" + winningMember,
    enterprise.owner.accessToken,
  );
  expect(scoped.data.items).toEqual([
    expect.objectContaining({ member_id: winningMember, spent_atoms: atoms(20) }),
  ]);
});

test("suspending a user fences live enterprise keys and the last active owner retains client access", async () => {
  const enterprise = await createEnterprise("suspend-owner@test.invalid");
  const invite = await inviteMember(enterprise, "suspend-member@test.invalid");
  const memberId = await accept(invite);
  const ownerPath = `/admin/v1/users/${enterprise.owner.user.id}`;
  for (const update of [{ status: "SUSPENDED" }, { is_platform_admin: true }]) {
    const blocked = await h.adminApi("PATCH", ownerPath, adminAccess, update);
    expect(blocked).toMatchObject({ status: 409, data: { error: { code: "last_owner" } } });
  }
  const funded = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    grant(memberId, 80),
  );
  expect(funded.status).toBe(201);
  const key = await issueKey(enterprise.billing_account_id, invite.user.accessToken);
  const userPath = `/admin/v1/users/${invite.user.user.id}`;
  expect((await h.adminApi("PATCH", userPath, adminAccess, { status: "SUSPENDED" })).status).toBe(
    200,
  );
  expect((await inference(key, "after-member-suspended")).status).toBe(401);
  expect((await h.adminApi("PATCH", userPath, adminAccess, { status: "ACTIVE" })).status).toBe(200);
  expect((await inference(key, "after-member-reactivated")).status).toBe(200);
});

test("an administrator cannot delegate finance or keep access to another member's key after demotion", async () => {
  const enterprise = await createEnterprise("delegation-owner@test.invalid");
  const issuer = await inviteMember(enterprise, "delegation-issuer@test.invalid");
  const target = await inviteMember(enterprise, "delegation-target@test.invalid");
  const [issuerId, targetId] = await Promise.all([accept(issuer), accept(target)]);
  const org = `/api/v1/orgs/${enterprise.organization_id}`;
  const issuerMembership = `${org}/members/${issuerId}`;
  const change = (role: string) =>
    h.clientApi("PATCH", issuerMembership, enterprise.owner.accessToken, { role });
  expect((await change("ADMIN")).status).toBe(200);
  const financial = await h.clientApi("POST", `${org}/invitations`, issuer.user.accessToken, {
    email: "delegation-finance@test.invalid",
    role: "FINANCE",
  });
  expect(financial.status).toBe(403);
  const targetMembership = `${org}/members/${targetId}`;
  const setTarget = (role: string) =>
    h.clientApi("PATCH", targetMembership, enterprise.owner.accessToken, { role });
  expect((await setTarget("FINANCE")).status).toBe(200);
  expect(await h.clientApi("DELETE", targetMembership, issuer.user.accessToken)).toMatchObject({
    status: 403,
    data: { error: { code: "forbidden" } },
  });
  expect((await setTarget("DEVELOPER")).status).toBe(200);
  const path = `/api/v1/billing-accounts/${enterprise.billing_account_id}/api-keys`;
  const issued = await h.clientApi<{ id: string }>("POST", path, issuer.user.accessToken, {
    name: "Issued for another member",
    member_id: targetId,
  });
  expect(issued.status).toBe(201);
  expect((await change("DEVELOPER")).status).toBe(200);
  const key = path + "/" + issued.data.id;
  const rejected = await Promise.all([
    h.clientApi("PATCH", key, issuer.user.accessToken, { name: "Not mine" }),
    h.clientApi("POST", key + "/rotate", issuer.user.accessToken),
    h.clientApi("GET", key + "/spend", issuer.user.accessToken),
  ]);
  expect(rejected.map((result) => result.status)).toEqual([404, 404, 404]);
  expect(
    (await h.clientApi("PATCH", key, target.user.accessToken, { name: "My key" })).status,
  ).toBe(200);
});

test("legacy cutover requires acknowledged suspension, retires old keys and preserves the original wallet", async () => {
  const owner = await h.registerUser("legacy-cutover@test.invalid");
  const legacy = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Migrating team",
    slug: "migrating-team",
  });
  const { id: orgId, default_billing_account_id: accountId } = legacy.data;
  const key = await issueKey(accountId, owner.accessToken);
  expect(
    (
      await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${accountId}/topups`,
        adminAccess,
        { external_ref: crypto.randomUUID(), amount_atoms: atoms(100) },
      )
    ).status,
  ).toBe(200);
  const legacyUse = await inference(key, "legacy-use");
  expect(legacyUse.status).toBe(200);
  const payload = { operation_id: crypto.randomUUID(), reason: "Confirmed rollout" };
  const migration = `/admin/v1/enterprise-migrations/${orgId}`;
  expect((await h.adminApi("POST", migration, adminAccess, payload)).status).toBe(409);
  const org = `/admin/v1/orgs/${orgId}`;
  expect((await h.adminApi("PATCH", org, adminAccess, { status: "SUSPENDED" })).status).toBe(200);
  const result = await h.adminApi("POST", migration, adminAccess, payload);
  expect(result).toMatchObject({
    status: 200,
    data: { status: "READY", billing_account_id: accountId },
  });
  expect((await h.adminApi("POST", migration, adminAccess, payload)).status).toBe(200);
  expect((await h.adminApi("PATCH", org, adminAccess, { status: "ACTIVE" })).status).toBe(200);
  expect((await inference(key, "retired-key")).status).toBe(401);
  const account = `/api/v1/billing-accounts/${accountId}`;
  const wallet = await h.clientApi("GET", account + "/wallet", owner.accessToken);
  expect(wallet.data).toMatchObject({ assignable_atoms: atoms(80), member_available_atoms: "0" });
  const newKey = await issueKey(accountId, owner.accessToken);
  expect((await inference(newKey, "without-allocation")).status).toBe(402);
  const members = await h.clientApi<{ items: { member_id: string }[] }>(
    "GET",
    `/api/v1/orgs/${orgId}/members`,
    owner.accessToken,
  );
  const grantResponse = await h.clientApi(
    "POST",
    account + "/member-allocations",
    owner.accessToken,
    grant(members.data.items[0]!.member_id, 60),
  );
  expect(grantResponse.status).toBe(201);
  const replacementUse = await inference(newKey, "funded-replacement");
  expect(replacementUse.status).toBe(200);
  const charges = await h.clientApi<{ items: { request_id: string }[]; total: number }>(
    "GET",
    account + "/charges",
    owner.accessToken,
  );
  expect(charges.status).toBe(200);
  expect(charges.data.total).toBe(2);
  expect(charges.data.items.map((item) => item.request_id).sort()).toEqual(
    [legacyUse.headers.get("x-request-id")!, replacementUse.headers.get("x-request-id")!].sort(),
  );
  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});
