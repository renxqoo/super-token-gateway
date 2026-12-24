import { describe, expect, test } from "bun:test";
import { oauthCallbackQuerySchema } from "@gateway/contracts";
import { enqueuePasswordResetInTx } from "../routes/client-password-reset.ts";
import { createAuthRateLimiter, hashSessionToken } from "../security.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
  TEST_KEY_PEPPER,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000005101";
const KEY_ID = "01960000-0000-7000-8000-000000005201";
const USER_OWNER = "01960000-0000-7000-8000-000000005301";
const USER_MEMBER = "01960000-0000-7000-8000-000000005302";
const USER_ADMIN = "01960000-0000-7000-8000-000000005303";
const INVITE_ID = "01960000-0000-7000-8000-000000005401";
const TASK_ID = "01960000-0000-7000-8000-000000005501";
const REQ_1 = "01960000-0000-7000-8000-000000005601";
const REQ_2 = "01960000-0000-7000-8000-000000005602";
const REQ_3 = "01960000-0000-7000-8000-000000005603";
const MAIL_ID = "01960000-0000-7000-8000-000000005801";

function mockApiKeyRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: KEY_ID,
    organization_id: ORG_ID,
    created_by_user_id: USER_OWNER,
    member_user_id: USER_OWNER,
    name: "test-key",
    key_prefix: "sk_live_test01",
    key_hash: "hash-key-1",
    allowed_models: null,
    allowed_ip_cidrs: [],
    tags: [],
    rpm_limit: null,
    tpm_limit: null,
    max_concurrency: null,
    spend_limit_atoms: null,
    spend_limit_window: null,
    enabled: true,
    disabled_by_admin: false,
    disabled_by_platform_admin: false,
    revoked_at: null,
    expires_at: null,
    last_used_at: null,
    created_at: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

function clientJsonInit(method: string, body?: unknown, authenticated = true): RequestInit {
  const headers: Record<string, string> = {};
  if (authenticated) headers.cookie = "stg_client_session=tok";
  if (method !== "GET") headers.origin = TEST_CLIENT_ORIGIN;
  if (body !== undefined) headers["content-type"] = "application/json";
  return { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
}

function adminJsonInit(method: string, body?: unknown): RequestInit {
  const headers: Record<string, string> = { cookie: "stg_admin_session=tok" };
  if (method !== "GET") headers.origin = TEST_ADMIN_ORIGIN;
  if (body !== undefined) headers["content-type"] = "application/json";
  return { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
}

describe("v6 deep-review security and correctness regressions", () => {
  test("symptom 1: unverified email user can enumerate and accept org invitations by ID", async () => {
    let emailVerified = false;
    let invitationQueries = 0;
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_MEMBER,
            email: "victim@example.com",
            emailVerified,
            audience: "client",
          }),
        ];
      }
      if (q.includes("FROM public.org_invitations")) {
        invitationQueries += 1;
        if (q.includes("inviter.email")) {
          return [
            {
              id: INVITE_ID,
              organization_id: ORG_ID,
              organization_name: "Target Corp",
              organization_slug: "target-corp",
              invited_by_user_id: USER_OWNER,
              invited_by_email: "owner@target.com",
              invited_by_name: "Owner",
              email: "victim@example.com",
              role: "ADMIN",
              expires_at: "2026-12-31T00:00:00.000Z",
              accepted_at: null,
              created_at: "2026-12-24T00:00:00.000Z",
            },
          ];
        }
        return [
          {
            id: INVITE_ID,
            organization_id: ORG_ID,
            invited_by_user_id: USER_OWNER,
            email: "victim@example.com",
            role: "ADMIN",
            expires_at: "2026-12-31T00:00:00.000Z",
            accepted_at: null,
            created_at: "2026-12-24T00:00:00.000Z",
            expired: false,
          },
        ];
      }
      if (q.includes("SELECT kind FROM public.organizations")) return [{ kind: "TEAM" }];
      return [];
    });

    const apps = createTestConsoleApps(db);

    const pendingUnverified = await apps.clientApp.request(
      "/api/v1/invitations/pending",
      clientJsonInit("GET"),
    );
    expect(pendingUnverified.status).toBe(200);
    expect(await pendingUnverified.json()).toEqual({
      items: [],
      email_verification_required: true,
    });
    expect(invitationQueries).toBe(0);

    const acceptIdUnverified = await apps.clientApp.request(
      `/api/v1/invitations/${INVITE_ID}/accept`,
      clientJsonInit("POST"),
    );
    expect(acceptIdUnverified.status).toBe(403);
    expect(((await acceptIdUnverified.json()) as { error: { code: string } }).error.code).toBe(
      "email_verification_required",
    );
    expect(invitationQueries).toBe(0);

    const acceptTokenUnverified = await apps.clientApp.request(
      "/api/v1/invitations/accept",
      clientJsonInit("POST", { token: "a".repeat(32) }),
    );
    expect(acceptTokenUnverified.status).toBe(200);
    expect(await acceptTokenUnverified.json()).toEqual({
      accepted: true,
      organization_id: ORG_ID,
      role: "ADMIN",
    });

    emailVerified = true;
    const pendingVerified = await apps.clientApp.request(
      "/api/v1/invitations/pending",
      clientJsonInit("GET"),
    );
    expect(pendingVerified.status).toBe(200);
    expect(
      ((await pendingVerified.json()) as { items: { organization_name: string }[] }).items[0]
        ?.organization_name,
    ).toBe("Target Corp");

    const acceptIdVerified = await apps.clientApp.request(
      `/api/v1/invitations/${INVITE_ID}/accept`,
      clientJsonInit("POST"),
    );
    expect(acceptIdVerified.status).toBe(200);
    await apps.close();
  });

  test("symptom 2: Google OAuth extra query params fail strict validation and provider error params skip nonce cleanup", async () => {
    const parsed = oauthCallbackQuerySchema.safeParse({
      code: "4/0A-google-code",
      state: "0123456789abcdef0123",
      scope: "email profile openid",
      authuser: "0",
      prompt: "consent",
      hd: "acme.com",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({ code: "4/0A-google-code", state: "0123456789abcdef0123" });
    }

    const db = createMockSql(() => []);
    const apps = createTestConsoleApps(db, {
      extraEnv: {
        OAUTH_GOOGLE_CLIENT_ID: "google-client",
        OAUTH_GOOGLE_CLIENT_SECRET: "google-secret",
      },
    });
    const stateToken = "0123456789abcdef01234567";
    await apps.deps.oauthStateStore.set(
      stateToken,
      {
        provider: "google",
        codeVerifier: "verifier",
        cookieNonceHash: "nonce-hash",
        googleNonce: "g-nonce",
        returnTo: "/dashboard",
        referralCode: null,
        redirectUri: `${TEST_CLIENT_ORIGIN}/api/v1/auth/oauth/google/callback`,
      },
      60,
    );

    const deniedRes = await apps.clientApp.request(
      `/api/v1/auth/oauth/google/callback?error=access_denied&error_description=User+cancelled&state=${stateToken}`,
      { method: "GET" },
    );
    expect(deniedRes.status).toBe(400);
    expect(((await deniedRes.json()) as { error: { code: string } }).error.code).toBe(
      "oauth_access_denied",
    );
    expect(deniedRes.headers.get("set-cookie")).toContain("stg_oauth_nonce=");
    expect(deniedRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await apps.deps.oauthStateStore.consume(stateToken)).toBeNull();

    const providerErrRes = await apps.clientApp.request(
      "/api/v1/auth/oauth/google/callback?error=server_error",
      { method: "GET" },
    );
    expect(providerErrRes.status).toBe(400);
    expect(((await providerErrRes.json()) as { error: { code: string } }).error.code).toBe(
      "oauth_provider_error",
    );
    expect(providerErrRes.headers.get("set-cookie")).toContain("Max-Age=0");
    await apps.close();
  });

  test("symptom 3: demoted MEMBER retains visibility/mutation over org-wide keys via created_by_user_id and user disable revokes shared TEAM keys", async () => {
    const observedQueries: string[] = [];
    let keyMemberUserId: string | null = null;
    let keyCreatedByUserId: string | null = USER_MEMBER;
    const db = createMockSql((q) => {
      observedQueries.push(q);
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_MEMBER, email: "member@example.com", audience: "client" }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: "MEMBER", suspended: false }];
      }
      if (q.includes("FROM public.api_keys WHERE id =") && q.includes("FOR UPDATE")) {
        return [
          mockApiKeyRecord({
            created_by_user_id: keyCreatedByUserId,
            member_user_id: keyMemberUserId,
            name: "shared-org-key",
          }),
        ];
      }
      if (q.startsWith("UPDATE public.api_keys SET")) {
        return [
          mockApiKeyRecord({
            created_by_user_id: keyCreatedByUserId,
            member_user_id: keyMemberUserId,
            name: "renamed-member-key",
          }),
        ];
      }
      if (q.includes("FROM public.organizations WHERE id =")) {
        return [{ max_concurrency: 10, rpm_limit: null, tpm_limit: null }];
      }
      if (q.includes("FROM public.async_tasks WHERE id =") && q.includes("FOR UPDATE")) {
        return [
          {
            id: TASK_ID,
            status: "PROCESSING",
            api_key_id: KEY_ID,
            channel_id: null,
            channel_key_id: null,
            upstream_task_id: null,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    expect(
      (await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/api-keys`, clientJsonInit("GET")))
        .status,
    ).toBe(200);
    expect(observedQueries.find((q) => q.includes("FROM public.api_keys k"))).toContain(
      "AND k.member_user_id = $2::uuid",
    );

    expect(
      (
        await apps.clientApp.request(
          `/api/v1/orgs/${ORG_ID}/api-keys/${KEY_ID}`,
          clientJsonInit("PATCH", { name: "hijack" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await apps.clientApp.request(
          `/api/v1/orgs/${ORG_ID}/api-keys/${KEY_ID}`,
          clientJsonInit("DELETE"),
        )
      ).status,
    ).toBe(403);

    keyMemberUserId = USER_MEMBER;
    keyCreatedByUserId = USER_OWNER;
    expect(
      (
        await apps.clientApp.request(
          `/api/v1/orgs/${ORG_ID}/api-keys/${KEY_ID}`,
          clientJsonInit("PATCH", { name: "renamed-member-key" }),
        )
      ).status,
    ).toBe(200);

    for (const [method, path] of [
      ["GET", `/api/v1/orgs/${ORG_ID}/async-tasks`],
      ["POST", `/api/v1/orgs/${ORG_ID}/async-tasks/task_${TASK_ID}/cancel`],
      ["GET", `/api/v1/orgs/${ORG_ID}/request-logs`],
      ["GET", `/api/v1/orgs/${ORG_ID}/usage/summary`],
      ["GET", `/api/v1/orgs/${ORG_ID}/rate-limit-overrides`],
    ] as const) {
      await apps.clientApp.request(path, clientJsonInit(method));
    }
    for (const q of observedQueries) {
      expect(q).not.toContain("created_by_user_id =");
    }
    await apps.close();

    const adminQueries: string[] = [];
    const adminDb = createMockSql((q) => {
      adminQueries.push(q);
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_ADMIN, email: "ops@example.com", audience: "admin" }),
        ];
      }
      if (q.includes("FROM public.users WHERE id =") && q.includes("FOR UPDATE")) {
        return [{ id: USER_MEMBER, name: "Member", role: "USER", disabled: false }];
      }
      if (q.startsWith("UPDATE public.users SET")) {
        return [
          {
            id: USER_MEMBER,
            email: "member@example.com",
            email_verified: true,
            name: "Member",
            avatar_url: null,
            role: "USER",
            disabled: true,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.startsWith("UPDATE public.api_keys SET enabled = false")) {
        return [{ key_hash: "member-key-hash" }];
      }
      return [];
    });
    const adminApps = createTestConsoleApps(adminDb);
    const disableUserRes = await adminApps.adminApp.request(
      `/admin/v1/users/${USER_MEMBER}`,
      adminJsonInit("PATCH", { disabled: true }),
    );
    expect(disableUserRes.status).toBe(200);
    const revokeSql = adminQueries.find((q) =>
      q.startsWith("UPDATE public.api_keys SET enabled = false"),
    );
    expect(revokeSql).toContain("WHERE member_user_id =");
    expect(revokeSql).not.toContain("created_by_user_id");
    await adminApps.close();
  });

  test("symptom 4: org OWNER/ADMIN can re-enable an API key suspended by a platform SUPER_ADMIN", async () => {
    let actorRole: "OWNER" | "ADMIN" | "MEMBER" = "OWNER";
    let disabledByPlatformAdmin = true;
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_OWNER, email: "owner@example.com", audience: "client" }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: actorRole, suspended: false }];
      }
      if (q.includes("FROM public.api_keys WHERE id =") && q.includes("FOR UPDATE")) {
        return [
          mockApiKeyRecord({
            enabled: false,
            disabled_by_admin: true,
            disabled_by_platform_admin: disabledByPlatformAdmin,
          }),
        ];
      }
      if (q.startsWith("UPDATE public.api_keys SET")) {
        return [mockApiKeyRecord({ enabled: true })];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    for (const role of ["OWNER", "ADMIN", "MEMBER"] as const) {
      actorRole = role;
      const res = await apps.clientApp.request(
        `/api/v1/orgs/${ORG_ID}/api-keys/${KEY_ID}`,
        clientJsonInit("PATCH", { enabled: true }),
      );
      expect(res.status, role).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code, role).toBe(
        "api_key_disabled_by_platform_admin",
      );
    }

    disabledByPlatformAdmin = false;
    actorRole = "OWNER";
    expect(
      (
        await apps.clientApp.request(
          `/api/v1/orgs/${ORG_ID}/api-keys/${KEY_ID}`,
          clientJsonInit("PATCH", { enabled: true }),
        )
      ).status,
    ).toBe(200);
    await apps.close();
  });

  test("symptom 5: customer org audit logs leak SUPER_ADMIN identity/IP/notes and include platform-internal actions", async () => {
    let auditQuerySql = "";
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_OWNER, email: "owner@example.com", audience: "client" }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: "OWNER", suspended: false }];
      }
      if (q.includes("FROM public.admin_audit_logs l")) {
        auditQuerySql = q;
        return [
          {
            id: "01960000-0000-7000-8000-000000005901",
            actor_user_id: USER_ADMIN,
            actor_email: "root-ops@platform.internal",
            actor_name: "Root Ops",
            actor_role: "SUPER_ADMIN",
            organization_id: ORG_ID,
            action: "api_key.update",
            target_type: "api_key",
            target_id: KEY_ID,
            payload: {
              updated_fields: ["enabled"],
              reason: "Internal fraud ticket #991",
              review_note: "Secret ops note",
              actor_email: "root-ops@platform.internal",
            },
            ip: "10.0.0.42",
            created_at: "2026-12-24T01:00:00.000Z",
          },
          {
            id: "01960000-0000-7000-8000-000000005902",
            actor_user_id: USER_OWNER,
            actor_email: "owner@example.com",
            actor_name: "Org Owner",
            actor_role: "USER",
            organization_id: ORG_ID,
            action: "api_key.create",
            target_type: "api_key",
            target_id: KEY_ID,
            payload: { name: "prod-key", reason: "Customer note" },
            ip: "198.51.100.12",
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const res = await apps.clientApp.request(
      `/api/v1/orgs/${ORG_ID}/audit-logs`,
      clientJsonInit("GET"),
    );
    expect(res.status).toBe(200);
    for (const pattern of [
      "usage_monitor_finding.%",
      "enterprise_application.%",
      "organization.admin_create",
      "platform_admin.%",
      "channel.%",
      "price_version.%",
      "fx_rate.%",
      "platform_settings.%",
    ]) {
      expect(auditQuerySql).toContain(pattern);
    }

    const body = (await res.json()) as {
      items: {
        actor_user_id: string | null;
        actor_email: string | null;
        actor_name: string | null;
        actor_role?: string;
        ip: string | null;
        payload: Record<string, unknown>;
      }[];
    };
    expect(body.items[0]).toMatchObject({
      actor_user_id: null,
      actor_email: null,
      actor_name: "Platform Administrator",
      ip: null,
      payload: { updated_fields: ["enabled"] },
    });
    expect(body.items[0]?.actor_role).toBeUndefined();
    expect(body.items[1]).toMatchObject({
      actor_user_id: USER_OWNER,
      actor_email: "owner@example.com",
      actor_name: "Org Owner",
      ip: "198.51.100.12",
      payload: { name: "prod-key", reason: "Customer note" },
    });
    await apps.close();
  });

  test("symptom 6: auth/reset/verify endpoints lack rate limiting, hash before validating token, and overload mail_jobs templates", async () => {
    const insertSqls: { sql: string; vals: unknown[] }[] = [];
    const lookupSqls: string[] = [];
    const validToken = "v".repeat(32);
    const validTokenHash = hashSessionToken(validToken, TEST_KEY_PEPPER);
    const limiter = createAuthRateLimiter({
      ipMaxAttempts: 3,
      ipWindowSec: 300,
      maxConsecutiveFailures: 2,
      lockoutWindowSec: 300,
    });
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        const audience = vals.includes("admin") ? "admin" : "client";
        return [
          makeSessionRow({
            userId: audience === "admin" ? USER_ADMIN : USER_MEMBER,
            email: "newuser@example.com",
            emailVerified: false,
            audience,
          }),
        ];
      }
      if (q.includes("SELECT id, email, email_verified FROM public.users")) {
        return [{ id: USER_MEMBER, email: "newuser@example.com", email_verified: false }];
      }
      if (q.includes("SELECT id, disabled FROM public.users WHERE id =")) {
        return [{ id: USER_MEMBER, disabled: false }];
      }
      if (q.startsWith("INSERT INTO public.mail_jobs")) {
        insertSqls.push({ sql: q, vals });
        return [];
      }
      if (q.includes("FROM public.mail_jobs") && q.includes("FOR UPDATE")) {
        lookupSqls.push(q);
        if (vals[0] === validTokenHash) {
          return [
            {
              id: MAIL_ID,
              recipient_email: "newuser@example.com",
              payload: {
                user_id: USER_MEMBER,
                expires_at: "2099-01-01T00:00:00.000Z",
                used_at: null,
              },
            },
          ];
        }
        return [];
      }
      return [];
    });

    const apps = createTestConsoleApps(db, { authRateLimiter: limiter });
    expect(
      (await apps.clientApp.request("/api/v1/auth/verify-email/request", clientJsonInit("POST")))
        .status,
    ).toBe(202);
    expect(insertSqls[0]?.sql).toContain("'EMAIL_VERIFY'");

    await enqueuePasswordResetInTx(db, apps.deps, {
      userId: USER_MEMBER,
      email: "newuser@example.com",
      actorUserId: USER_ADMIN,
      action: "user.admin_activation_invite",
      purpose: "ACCOUNT_ACTIVATION",
      organizationName: "Acme",
      ip: "127.0.0.1",
    });
    expect(insertSqls[1]?.vals[2]).toBe("ACCOUNT_ACTIVATION");

    for (const tpl of [
      "ORG_INVITE",
      "ALERT",
      "PASSWORD_RESET",
      "EMAIL_VERIFY",
      "ACCOUNT_ACTIVATION",
    ]) {
      expect(
        (await apps.adminApp.request(`/admin/v1/mail-jobs?template=${tpl}`, adminJsonInit("GET")))
          .status,
        tpl,
      ).toBe(200);
    }
    expect(
      (await apps.adminApp.request("/admin/v1/mail-jobs?template=UNKNOWN", adminJsonInit("GET")))
        .status,
    ).toBe(400);

    const ipEnv = { peerIp: "198.51.100.21" };
    expect(
      (
        await apps.clientApp.fetch(
          new Request(
            "http://localhost/api/v1/auth/verify-email/confirm",
            clientJsonInit("POST", { token: validToken }, false),
          ),
          ipEnv,
        )
      ).status,
    ).toBe(200);
    expect(lookupSqls[0]).toContain("template = 'EMAIL_VERIFY'");
    expect(lookupSqls[0]).toContain("template = 'ALERT'");

    expect(
      (
        await apps.clientApp.fetch(
          new Request(
            "http://localhost/api/v1/auth/password-reset/confirm",
            clientJsonInit(
              "POST",
              { token: "x".repeat(32), new_password: "NewPassword123!" },
              false,
            ),
          ),
          ipEnv,
        )
      ).status,
    ).toBe(400);
    expect(lookupSqls[1]).toContain("template IN ('PASSWORD_RESET', 'ACCOUNT_ACTIVATION')");

    expect(
      (
        await apps.clientApp.fetch(
          new Request(
            "http://localhost/api/v1/auth/password-reset/request",
            clientJsonInit("POST", { email: "rate@example.com" }, false),
          ),
          ipEnv,
        )
      ).status,
    ).toBe(202);

    const rateLimitedRegister = await apps.clientApp.fetch(
      new Request(
        "http://localhost/api/v1/auth/register",
        clientJsonInit(
          "POST",
          { email: "blocked@example.com", password: "ValidPassword123!", name: "Blocked" },
          false,
        ),
      ),
      ipEnv,
    );
    expect(rateLimitedRegister.status).toBe(429);
    expect(Number(rateLimitedRegister.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    await apps.close();
  });

  test("symptom 7: GET /transactions triggers N+1 legacy usage_charges queries and concurrent duplicate admin/register insert returns generic 409 conflict", async () => {
    const mins = [29_968_000, 29_968_002, 29_968_005];
    const starts = mins.map((m) => new Date(m * 60_000).toISOString());
    let usageBatchQueryCount = 0;

    const txRows = mins.map((m, idx) => ({
      id: `01960000-0000-7000-8000-00000000570${idx + 1}`,
      organization_id: ORG_ID,
      idempotency_key: `ub:${m}:0`,
      kind: "USAGE_BATCH",
      currency: "USD",
      sub_delta_atoms: "0",
      grant_delta_atoms: "0",
      cash_delta_atoms: `-${(idx + 1) * 100}`,
      grant_breakdown: [],
      subscription_id: null,
      reference_type: "usage_batch",
      reference_id: [REQ_1, REQ_2, REQ_3][idx]!,
      batch_count: 1,
      batch_request_ids: [],
      balance_version: String(idx + 1),
      created_at: `2026-12-24T00:0${idx + 1}:00.000Z`,
    }));

    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        const audience = vals.includes("admin") ? "admin" : "client";
        return [
          makeSessionRow({
            userId: audience === "admin" ? USER_ADMIN : USER_OWNER,
            email: "owner@example.com",
            audience,
          }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: "OWNER", suspended: false }];
      }
      if (q.includes("FROM public.wallet_transactions")) return txRows;
      if (q.includes("FROM unnest(") && q.includes("JOIN public.usage_charges uc")) {
        usageBatchQueryCount += 1;
        expect(vals[0]).toEqual(starts);
        return [
          { window_start: starts[0], total_count: 2, request_ids: [REQ_1, REQ_2] },
          { window_start: starts[1], total_count: 3, request_ids: [REQ_2] },
          { window_start: starts[2], total_count: 1, request_ids: [REQ_3] },
        ];
      }
      if (q.startsWith("INSERT INTO public.users")) {
        const dupErr = new Error("duplicate key") as Error & { code: string };
        dupErr.code = "23505";
        throw dupErr;
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const txRes = await apps.clientApp.request(
      `/api/v1/orgs/${ORG_ID}/transactions`,
      clientJsonInit("GET"),
    );
    expect(txRes.status).toBe(200);
    expect(usageBatchQueryCount).toBe(1);
    const txBody = (await txRes.json()) as {
      items: { batch_count: number; batch_request_ids: string[] }[];
    };
    expect(txBody.items.map((x) => x.batch_count)).toEqual([2, 3, 1]);
    expect(txBody.items[0]?.batch_request_ids).toEqual([REQ_1, REQ_2]);

    const adminDup = await apps.adminApp.request(
      "/admin/v1/platform-admins",
      adminJsonInit("POST", {
        email: "race@example.com",
        password: "StrongPassword123!",
        name: "Race Admin",
      }),
    );
    expect(adminDup.status).toBe(409);
    expect(((await adminDup.json()) as { error: { code: string } }).error.code).toBe(
      "email_already_registered",
    );

    const clientDup = await apps.clientApp.request(
      "/api/v1/auth/register",
      clientJsonInit(
        "POST",
        { email: "race-client@example.com", password: "StrongPassword123!", name: "Race Client" },
        false,
      ),
    );
    expect(clientDup.status).toBe(409);
    expect(((await clientDup.json()) as { error: { code: string } }).error.code).toBe(
      "email_already_registered",
    );
    await apps.close();
  });
});
