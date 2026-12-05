import { expect, test } from "bun:test";
import { createConsoleDatabase } from "@gateway/console-api";
import { adminAccess, h } from "./console-finance-fixture.ts";
import {
  accept,
  allocations,
  createEnterprise,
  grant,
  inference,
  inviteExisting,
  inviteMember,
  issueKey,
  latestMailToken,
  registerEnterpriseFixture,
} from "./console-enterprise-fixture.ts";

registerEnterpriseFixture();

test.each(["grant", "revoke"] as const)(
  "symptom: an empty Gateway success falsely confirms an unapplied %s",
  async (kind) => {
    const e = await createEnterprise(`empty-receipt-${kind}@test.invalid`);
    const member = await accept(await inviteMember(e, `empty-receipt-member-${kind}@test.invalid`));
    const body = grant(member, 25);
    const send = (path: string, request: unknown) =>
      h.clientApi("POST", path, e.owner.accessToken, request);
    if (kind === "revoke") expect((await send(allocations(e), body)).status).toBe(201);
    const request =
      kind === "grant" ? body : { operation_id: crypto.randomUUID(), reason: body.reason };
    const path =
      kind === "grant" ? allocations(e) : `${allocations(e)}/${body.operation_id}/revoke`;
    h.setGatewayInterceptor((url, init, forward) =>
      init?.method === "POST" && new URL(url).pathname.includes("/enterprise/allocations")
        ? Promise.resolve(Response.json({}))
        : forward(),
    );
    let receipt;
    try {
      receipt = await send(path, request);
    } finally {
      h.setGatewayInterceptor(null);
    }
    const statusPath = `/api/v1/billing-accounts/${e.billing_account_id}/member-allocation-operations/${request.operation_id}`;
    expect((await h.clientApi("GET", statusPath, e.owner.accessToken)).status).toBe(404);
    expect(receipt).toMatchObject({
      status: 202,
      data: { operation_id: request.operation_id, status: "PENDING_CONFIRMATION" },
    });
    expect((await send(path, request)).status).toBe(kind === "grant" ? 201 : 200);
    expect((await h.clientApi("GET", statusPath, e.owner.accessToken)).status).toBe(200);
  },
);

test.each([
  ["activation", "available"],
  ["enterprise-owner", "available"],
  ["enterprise-owner", "delayed"],
] as const)(
  "symptom: ordinary registration makes an unexpired %s invitation unclaimable (Gateway %s)",
  async (kind, availability) => {
    const email = `ordinary-registration-${kind}-${availability}@test.invalid`;
    const id = crypto.randomUUID();
    const displayName = "Activation claimant";
    const registered = await h.adminApi<{ registration_token: string }>(
      "POST",
      "/admin/v1/auth/registration-token",
      adminAccess,
      { email },
    );
    expect(registered.status).toBe(201);
    const invitation =
      kind === "enterprise-owner"
        ? await h.adminApi("POST", "/admin/v1/enterprise-openings", adminAccess, {
            id,
            owner_email: email,
            owner_display_name: displayName,
            name: "Claim after registration",
            purpose: "Preserve the validated purpose of the email",
          })
        : await h.adminApi("POST", "/admin/v1/user-invitations", adminAccess, {
            id,
            email,
            display_name: displayName,
          });
    expect(invitation.status).toBe(kind === "enterprise-owner" ? 202 : 201);
    const user = { email, display_name: displayName, password: "UserPassword123!" };
    const ordinary = await h.clientApi("POST", "/api/v1/auth/register", undefined, {
      ...user,
      registration_token: registered.data.registration_token,
    });
    expect(ordinary).toMatchObject({
      status: 409,
      data: { error: { code: "activation_required" } },
    });
    const readOpening = () =>
      h.adminApi<{ id: string; status: string }>(
        "GET",
        `/admin/v1/enterprise-openings/${id}`,
        adminAccess,
      );
    if (availability === "delayed")
      h.setGatewayInterceptor((url, init, forward) =>
        init?.method === "PUT" && url.includes("/enterprise/members/")
          ? Promise.resolve(
              Response.json(
                { error: { code: "upstream_unavailable", message: "Member sync pending" } },
                { status: 503 },
              ),
            )
          : forward(),
      );
    try {
      const accepted = await h.clientApi(
        "POST",
        "/api/v1/auth/user-invitations/accept",
        undefined,
        {
          ...user,
          invitation_token: await latestMailToken(email),
          ...(kind === "enterprise-owner" ? { confirm_enterprise_owner: true } : {}),
        },
      );
      expect(accepted.status).toBe(201);
      if (availability === "delayed")
        expect(await readOpening()).toMatchObject({ status: 200, data: { id, status: "OPENING" } });
    } finally {
      if (availability === "delayed") h.setGatewayInterceptor(null);
    }
    if (kind === "enterprise-owner") {
      let opening = await readOpening();
      const deadline = performance.now() + 4000;
      while (
        opening.status === 200 &&
        opening.data.status === "OPENING" &&
        performance.now() < deadline
      ) {
        await Bun.sleep(20);
        opening = await readOpening();
      }
      expect(opening).toMatchObject({ status: 200, data: { id, status: "OPEN" } });
    }
  },
);

test.each([7, 8, 9])(
  "symptom: reclaiming an abandoned mail job ignores the attempt limit (attempts=%s)",
  async (attempts) => {
    const email = `abandoned-mail-${attempts}@test.invalid`;
    const id = crypto.randomUUID();
    expect(
      (
        await h.adminApi("POST", "/admin/v1/user-invitations", adminAccess, {
          id,
          email,
          display_name: "Delivery recipient",
        })
      ).status,
    ).toBe(201);
    await h.consoleRuntime.db`
      UPDATE public.console_mail_jobs SET attempts = ${attempts}, claim = ${crypto.randomUUID()},
        due_at = statement_timestamp() - interval '1 minute' WHERE resource_id = ${id}
    `;
    await h.consoleRuntime.deliverMailOnce();
    await h.consoleRuntime.deliverMailOnce();
    expect(h.mailedInvitations.filter((mail) => mail.to.includes(email))).toHaveLength(
      attempts < 8 ? 1 : 0,
    );
    const [job] = await h.consoleRuntime.db`
      SELECT attempts, ciphertext, claim FROM public.console_mail_jobs WHERE resource_id = ${id}
    `;
    expect(job).toMatchObject({ attempts: Math.max(attempts, 8), ciphertext: null, claim: null });
  },
);

test.each(["active", "expired"] as const)(
  "symptom: Console clock skew can change whether a member invitation is %s",
  async (state) => {
    const e = await createEnterprise(`invite-clock-${state}@test.invalid`);
    const invite = await inviteMember(e, `invite-clock-member-${state}@test.invalid`);
    const db = h.consoleRuntime.db;
    if (state === "expired") {
      await db`
        UPDATE public.org_invitations SET expires_at = statement_timestamp() - interval '1 minute'
        WHERE org_id = ${e.organization_id} AND email = ${invite.user.user.email}
      `;
    }
    const now = Date.now;
    let result;
    try {
      const skew = (state === "active" ? 1 : -1) * 8 * 86_400_000;
      Date.now = () => now() + skew;
      result = await h.clientApi("POST", invite.path, invite.user.accessToken);
    } finally {
      Date.now = now;
    }
    expect(result.status).toBe(state === "active" ? 200 : 410);
  },
);

test.each(["account", "opened", "account-used"] as const)(
  "symptom: an invitation ID can cross purposes if issued first as %s",
  async (first) => {
    const id = crypto.randomUUID();
    const email = `invitation-purpose-${first}@test.invalid`;
    const displayName = "Invitation property";
    const issue = (scope: "account" | "opened") =>
      scope === "account"
        ? h.adminApi("POST", "/admin/v1/user-invitations", adminAccess, {
            id,
            email,
            display_name: displayName,
          })
        : h.adminApi("POST", "/admin/v1/enterprise-openings", adminAccess, {
            id,
            owner_email: email,
            owner_display_name: displayName,
            name: "Purpose-scoped enterprise",
            purpose: "Verify issuance",
          });
    const firstPurpose = first === "opened" ? "opened" : "account";
    const secondPurpose = firstPurpose === "account" ? "opened" : "account";
    expect((await issue(firstPurpose)).status).toBe(firstPurpose === "account" ? 201 : 202);
    if (first === "account-used") {
      const activated = await h.clientApi(
        "POST",
        "/api/v1/auth/user-invitations/accept",
        undefined,
        {
          email,
          display_name: displayName,
          password: "UserPassword123!",
          invitation_token: await latestMailToken(email),
        },
      );
      expect(activated.status).toBe(201);
    }
    expect(await issue(secondPurpose)).toMatchObject({
      status: 409,
      data: { error: { code: "invitation_conflict" } },
    });
    expect((await issue(firstPurpose)).status).toBe(firstPurpose === "account" ? 200 : 202);
  },
);

test.each(["before-write", "after-write"] as const)(
  "symptom: a suspension retry confirms Gateway fencing before acknowledgment (%s)",
  async (loss) => {
    const e = await createEnterprise(`suspension-${loss}@test.invalid`);
    const invite = await inviteMember(e, `suspension-member-${loss}@test.invalid`);
    const scope = await accept(invite);
    expect(
      (await h.clientApi("POST", allocations(e), e.owner.accessToken, grant(scope, 80))).status,
    ).toBe(201);
    const key = await issueKey(e.billing_account_id, invite.user.accessToken);
    expect((await inference(key, "before-suspension")).status).toBe(200);
    const suspend = () =>
      h.adminApi("PATCH", `/admin/v1/users/${invite.user.user.id}`, adminAccess, {
        status: "SUSPENDED",
      });
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method !== "PUT" || !url.endsWith(`/enterprise/members/${scope}`)) return forward();
      if (loss === "after-write") {
        const committed = await forward();
        expect(committed.status).toBe(200);
        await committed.body?.cancel();
      }
      throw new Error("Gateway connection lost");
    });
    try {
      for (let retry = 0; retry < 2; retry++) {
        expect(await suspend()).toMatchObject({
          status: 202,
          data: { status: "SUSPENDED", enterprise_sync_pending: true },
        });
      }
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect(await suspend()).toMatchObject({ status: 200, data: { status: "SUSPENDED" } });
    expect((await inference(key, "after-suspension")).status).toBe(401);
  },
);

test.each(["remove", "suspend"] as const)(
  "symptom: a previously applied grant cannot be replayed after target %s",
  async (change) => {
    const e = await createEnterprise(`grant-closed-${change}@test.invalid`);
    const invite = await inviteMember(e, `grant-closed-member-${change}@test.invalid`);
    const scope = await accept(invite);
    const request = grant(scope, 30);
    const submit = (body = request) =>
      h.clientApi("POST", allocations(e), e.owner.accessToken, body);
    let gatewayStatus: number | undefined;
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method !== "POST" || !url.endsWith("/enterprise/allocations")) return forward();
      const committed = await forward();
      gatewayStatus = committed.status;
      await committed.body?.cancel();
      throw new Error("Gateway connection lost");
    });
    try {
      expect(await submit()).toMatchObject({
        status: 202,
        data: { operation_id: request.operation_id, status: "PENDING_CONFIRMATION" },
      });
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect(gatewayStatus).toBe(200);
    const changed =
      change === "remove"
        ? await h.clientApi(
            "DELETE",
            `/api/v1/orgs/${e.organization_id}/members/${scope}`,
            e.owner.accessToken,
          )
        : await h.adminApi("PATCH", `/admin/v1/users/${invite.user.user.id}`, adminAccess, {
            status: "SUSPENDED",
          });
    expect(changed.status).toBe(200);
    expect(await submit()).toMatchObject({
      status: 201,
      data: { operation_id: request.operation_id, status: "APPLIED", replayed: true },
    });
    expect(await submit({ ...request, reason: "Different grant" })).toMatchObject({
      status: 409,
      data: { error: { code: "idempotency_conflict" } },
    });
    expect(await submit(grant(scope, 1))).toMatchObject({
      status: change === "remove" ? 404 : 409,
      data: { error: { code: change === "remove" ? "not_found" : "member_not_active" } },
    });
    const list = await h.clientApi<{ items: { id: string; amount_atoms: string }[] }>(
      "GET",
      allocations(e),
      e.owner.accessToken,
    );
    expect(list.data.items).toEqual([
      expect.objectContaining({ id: request.operation_id, amount_atoms: request.amount_atoms }),
    ]);
  },
);

test.each(["before-write", "after-write", "upstream-503"] as const)(
  "symptom: a lost grant reply (%s) cannot be reconciled with its operation ID",
  async (when) => {
    const enterprise = await createEnterprise(`grant-reply-${when}@test.invalid`);
    const member = await accept(
      await inviteMember(enterprise, `grant-recipient-${when}@test.invalid`),
    );
    const request = grant(member, 30);
    const endpoint = `/api/v1/billing-accounts/${enterprise.billing_account_id}/member-allocation-operations/${request.operation_id}`;
    const query = () => h.clientApi("GET", endpoint, enterprise.owner.accessToken);
    const submit = () =>
      h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, request);
    let upstreamReply = false;
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method !== "POST" || !url.endsWith("/enterprise/allocations")) return forward();
      if (when !== "before-write") {
        const applied = await forward();
        if (!applied.ok) return applied;
        await applied.arrayBuffer();
      }
      if (when === "upstream-503") {
        upstreamReply = true;
        return Response.json(
          { error: { code: "upstream_unavailable", message: "Proxy reply after commit" } },
          { status: 503 },
        );
      }
      throw new Error("Gateway connection lost");
    });
    try {
      expect(await submit()).toMatchObject({
        status: 202,
        data: { operation_id: request.operation_id, status: "PENDING_CONFIRMATION" },
      });
      expect((await query()).status).toBe(when === "before-write" ? 404 : 200);
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect(upstreamReply).toBe(when === "upstream-503");
    expect(await submit()).toMatchObject({
      status: 201,
      data: {
        operation_id: request.operation_id,
        replayed: when !== "before-write",
        status: "APPLIED",
      },
    });
    expect(await query()).toMatchObject({
      status: 200,
      data: { available_atoms: request.amount_atoms, status: "APPLIED" },
    });
    const list = await h.clientApi<{ items: unknown[] }>(
      "GET",
      allocations(enterprise),
      enterprise.owner.accessToken,
    );
    expect(list.data.items).toHaveLength(1);
  },
);

test.each(["PATCH", "DELETE"] as const)(
  "symptom: a delayed member %s can target a new membership after the same user rejoins",
  async (action) => {
    const enterprise = await createEnterprise(`rejoin-owner-${action}@test.invalid`);
    const invitation = await inviteMember(enterprise, `rejoin-member-${action}@test.invalid`);
    const path = `/api/v1/orgs/${enterprise.organization_id}/members/`;
    const first = await accept(invitation);
    const access = enterprise.owner.accessToken;
    expect((await h.clientApi("DELETE", path + first, access)).status).toBe(200);
    const second = await accept(await inviteExisting(enterprise, invitation.user));
    expect(second).not.toBe(first);
    const allocated = grant(second, 25);
    expect((await h.clientApi("POST", allocations(enterprise), access, allocated)).status).toBe(
      201,
    );
    const stale = await h.clientApi(
      action,
      path + first,
      access,
      action === "PATCH" ? { role: "VIEWER" } : undefined,
    );
    expect(stale.status).toBe(action === "PATCH" ? 404 : 200);
    const members = await h.clientApi<{ items: { member_id: string; role: string }[] }>(
      "GET",
      path.slice(0, -1),
      access,
    );
    expect(members.data.items.find((row) => row.member_id === second)).toMatchObject({
      role: "DEVELOPER",
    });
    const current = await h.clientApi<{ items: { id: string; available_atoms: string }[] }>(
      "GET",
      allocations(enterprise),
      invitation.user.accessToken,
    );
    expect(current.data.items).toEqual([
      expect.objectContaining({
        id: allocated.operation_id,
        available_atoms: allocated.amount_atoms,
      }),
    ]);
  },
);

test.each(["lower", "upper"] as const)(
  "symptom: a valid %s-case member UUID changes the result of allocation filtering or role updates",
  async (form) => {
    const e = await createEnterprise(`uuid-${form}@test.invalid`);
    const invite = await inviteMember(e, `uuid-member-${form}@test.invalid`);
    const member = await accept(invite);
    const body = grant(member, 20);
    expect((await h.clientApi("POST", allocations(e), e.owner.accessToken, body)).status).toBe(201);
    const id = form === "upper" ? member.toUpperCase() : member;
    const result = await h.clientApi(
      "GET",
      allocations(e) + "?member_id=" + id,
      invite.user.accessToken,
    );
    expect(result).toMatchObject({
      status: 200,
      data: { items: [expect.objectContaining({ id: body.operation_id })] },
    });
    const memberPath = `/api/v1/orgs/${e.organization_id}/members/${id}`;
    expect(
      await h.clientApi("PATCH", memberPath, e.owner.accessToken, { role: "VIEWER" }),
    ).toMatchObject({ status: 200, data: { member_id: member, role: "VIEWER" } });
  },
);

test.each(["concurrent", "lost-confirmation"] as const)(
  "symptom: enterprise invitation retry loses its original membership (%s)",
  async (scenario) => {
    const e = await createEnterprise(`invitation-replay-${scenario}@test.invalid`);
    const invite = await inviteMember(e, `invitation-replay-member-${scenario}@test.invalid`);
    const acceptOriginal = () =>
      h.clientApi<{ member_id: string; status: string }>(
        "POST",
        invite.path,
        invite.user.accessToken,
      );
    let first: Awaited<ReturnType<typeof acceptOriginal>>;
    let second: Awaited<ReturnType<typeof acceptOriginal>>;
    if (scenario === "concurrent") {
      [first, second] = await Promise.all([acceptOriginal(), acceptOriginal()]);
    } else {
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method !== "PUT" || !url.includes("/enterprise/members/")) return forward();
        const result = await forward();
        expect(result.status).toBe(200);
        await result.body?.cancel();
        throw new Error("Gateway connection lost");
      });
      try {
        first = await acceptOriginal();
        expect(first.status).toBe(202);
      } finally {
        h.setGatewayInterceptor(null);
      }
      second = await acceptOriginal();
    }
    expect(second).toMatchObject({
      status: 200,
      data: { member_id: first.data.member_id, status: "ACTIVE" },
    });
    expect(first.data.member_id).toBeTruthy();
    const path = `/api/v1/orgs/${e.organization_id}/members/`;
    expect(
      (await h.clientApi("DELETE", path + first.data.member_id, e.owner.accessToken)).status,
    ).toBe(200);
    const newScope = await accept(await inviteExisting(e, invite.user));
    expect(newScope).not.toBe(first.data.member_id);
    expect(await acceptOriginal()).toMatchObject({
      status: 200,
      data: { member_id: first.data.member_id, status: "REMOVED" },
    });
    const members = await h.clientApi<{ items: { member_id: string; user_id: string }[] }>(
      "GET",
      path.slice(0, -1),
      e.owner.accessToken,
    );
    expect(
      members.data.items.filter((m) => m.user_id === invite.user.user.id).map((m) => m.member_id),
    ).toEqual([newScope]);
  },
);

test.each(["PATCH", "DELETE"] as const)(
  "symptom: delayed %s still changes enterprise membership after the organisation is suspended",
  async (method) => {
    const e = await createEnterprise(`member-fence-${method}@test.invalid`);
    const invite = await inviteMember(e, `member-fence-target-${method}@test.invalid`);
    const scope = await accept(invite);
    const path = `/api/v1/orgs/${e.organization_id}/members`;
    await using blocker = createConsoleDatabase(h.conDbUrl, 1);
    const request = await blocker.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421001)`;
      const queued = h.clientApi(
        method,
        path + "/" + scope,
        e.owner.accessToken,
        method === "PATCH" ? { role: "VIEWER" } : undefined,
      );
      const deadline = performance.now() + 2000;
      let waiting = false;
      while (!waiting && performance.now() < deadline) {
        const [lock] = await tx`
          SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 0
            AND objid = 88421001 AND objsubid = 1 AND NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        `;
        waiting = Boolean(lock);
        if (!waiting) await Bun.sleep(5);
      }
      expect(waiting).toBe(true);
      await tx`
        UPDATE public.organizations SET inference_target_status = 'SUSPENDED',
          inference_revision = inference_revision + 1 WHERE id = ${e.organization_id}
      `;
      return { queued };
    });
    expect(await request.queued).toMatchObject({
      status: 403,
      data: { error: { code: "org_suspended" } },
    });
    const [target] = await h.consoleRuntime.db`
      SELECT role, enterprise_removal_pending FROM public.org_members WHERE scope_id = ${scope}
    `;
    expect(target).toMatchObject({ role: "DEVELOPER", enterprise_removal_pending: false });
  },
);

test.each(["demote", "remove", "suspend"] as const)(
  "property: concurrent %s requests keep at least one client-capable enterprise OWNER",
  async (action) => {
    const e = await createEnterprise(`owners-${action}@test.invalid`);
    const invite = await inviteMember(e, `second-owner-${action}@test.invalid`);
    const b = await accept(invite);
    const path = `/api/v1/orgs/${e.organization_id}/members`;
    const members = () =>
      h.clientApi<{
        items: { user_id: string; member_id: string; membership_active: boolean; role: string }[];
      }>("GET", path, e.owner.accessToken);
    const a = (await members()).data.items.find((member) => member.role === "OWNER")!;
    expect(
      (await h.clientApi("PATCH", path + "/" + b, e.owner.accessToken, { role: "OWNER" })).status,
    ).toBe(200);
    const actor = (member: string, other: string, access: string) => {
      if (action === "suspend")
        return h.adminApi("PATCH", "/admin/v1/users/" + other, adminAccess, {
          status: "SUSPENDED",
        });
      return action === "demote"
        ? h.clientApi("PATCH", path + "/" + member, access, { role: "DEVELOPER" })
        : h.clientApi("DELETE", path + "/" + member, access);
    };
    const attempts = await Promise.all([
      actor(b, invite.user.user.id, e.owner.accessToken),
      actor(a.member_id, a.user_id, invite.user.accessToken),
    ]);
    const index = attempts.findIndex((response) => response.status === 200);
    expect(attempts.filter((response) => response.status === 200)).toHaveLength(1);
    const survivor = await h.clientApi<{
      items: { member_id: string; membership_active: boolean; role: string }[];
    }>("GET", path, index === 0 ? e.owner.accessToken : invite.user.accessToken);
    expect(survivor.status).toBe(200);
    expect(
      survivor.data.items
        .filter((member) => member.role === "OWNER" && member.membership_active)
        .map((member) => member.member_id),
    ).toEqual([index === 0 ? a.member_id : b]);
  },
);

test.each([false, true].flatMap((parallel) => [2, 3, 4].map((count) => ({ parallel, count }))))(
  "symptom: one revocation ID can revoke multiple of $count grants (parallel $parallel)",
  async ({ parallel, count }) => {
    const enterprise = await createEnterprise(
      `revocation-property-${parallel}-${count}@test.invalid`,
    );
    const member = await accept(
      await inviteMember(enterprise, `revocation-target-${parallel}-${count}@test.invalid`),
    );
    const grants = Array.from({ length: count }, (_, index) => grant(member, 10 + index * 7));
    const apply = grants.map((body) =>
      h.clientApi("POST", allocations(enterprise), enterprise.owner.accessToken, body),
    );
    expect((await Promise.all(apply)).map((result) => result.status)).toEqual(
      grants.map(() => 201),
    );
    const operation = { operation_id: crypto.randomUUID(), reason: "Revocation property" };
    const revoke = (position: number) =>
      h.clientApi(
        "POST",
        `${allocations(enterprise)}/${grants[position]!.operation_id}/revoke`,
        enterprise.owner.accessToken,
        operation,
      );
    const order = grants.map((_, index) => index).reverse();
    const results = [];
    if (parallel) results.push(...(await Promise.all(order.map(revoke))));
    else for (const position of order) results.push(await revoke(position));
    const winners = results.flatMap(({ status }, index) => (status === 200 ? [order[index]!] : []));
    expect(winners).toHaveLength(1);
    const [winner] = winners;
    for (const result of results.filter(({ status }) => status !== 200)) {
      expect(result).toMatchObject({
        status: 409,
        data: { error: { code: "idempotency_conflict" } },
      });
    }
    expect(await revoke(winner!)).toMatchObject({ status: 200, data: { replayed: true } });
    const wallet = await h.gatewayInternalApi(
      "GET",
      `/internal/v1/console/billing-accounts/${enterprise.billing_account_id}/enterprise/balance`,
    );
    const expected = grants.reduce(
      (sum, entry, index) => (index === winner ? sum : sum + BigInt(entry.amount_atoms)),
      0n,
    );
    expect(wallet.data).toMatchObject({ member_available_atoms: String(expected) });
  },
);
