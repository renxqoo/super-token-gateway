import { describe, expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import { defaultPersonalOrgName, generateOrganizationSlug } from "../org-provisioning.ts";
import { isPublicAdminRoute, PUBLIC_ADMIN_ROUTES } from "../security.ts";
import {
  assertMemberPatchRestrictions,
  type ExistingApiKeyRow,
} from "../routes/client-org-api-keys.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000000101";
const KEY_ID = "01960000-0000-7000-8000-000000000202";
const USER_OWNER = "01960000-0000-7000-8000-000000000301";
const USER_MEMBER = "01960000-0000-7000-8000-000000000302";
const USER_ADMIN = "01960000-0000-7000-8000-000000000303";

describe("v6 field-trial RBAC, security, and org policy regressions", () => {
  test("symptom P1-1: MEMBER can re-enable admin-disabled API key or widen/clear allowed_ip_cidrs", async () => {
    const baseExisting: ExistingApiKeyRow = {
      id: KEY_ID,
      created_by_user_id: USER_MEMBER,
      member_user_id: USER_MEMBER,
      name: "member-key",
      key_hash: "hash-1",
      enabled: false,
      disabled_by_admin: true,
      revoked_at: null,
      allowed_models: ["gpt-4o"],
      allowed_ip_cidrs: ["10.10.0.0/24"],
      tags: [],
      rpm_limit: 60,
      tpm_limit: null,
      max_concurrency: null,
      spend_limit_atoms: null,
      spend_limit_window: null,
      expires_at: null,
    };

    expect(() => assertMemberPatchRestrictions(baseExisting, { enabled: true })).toThrow(
      GatewayError,
    );
    expect(() =>
      assertMemberPatchRestrictions(
        { ...baseExisting, disabled_by_admin: false },
        { enabled: true },
      ),
    ).not.toThrow();

    expect(() => assertMemberPatchRestrictions(baseExisting, { allowed_ip_cidrs: [] })).toThrow(
      GatewayError,
    );
    expect(() =>
      assertMemberPatchRestrictions(baseExisting, { allowed_ip_cidrs: ["10.10.0.0/16"] }),
    ).toThrow(GatewayError);
    expect(() =>
      assertMemberPatchRestrictions(baseExisting, { allowed_ip_cidrs: ["10.10.1.5/32"] }),
    ).toThrow(GatewayError);
    expect(() =>
      assertMemberPatchRestrictions(baseExisting, { allowed_ip_cidrs: ["10.10.0.5/32"] }),
    ).not.toThrow();

    let keyEnabled = true;
    let keyDisabledByAdmin = false;
    let keyDisabledByPlatformAdmin = false;
    const auditPayloads: Record<string, unknown>[] = [];
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_ADMIN,
            email: "admin@example.com",
            audience: "admin",
          }),
        ];
      }
      if (q.includes("FROM public.api_keys WHERE id =") && q.includes("FOR UPDATE")) {
        return [
          {
            id: KEY_ID,
            organization_id: ORG_ID,
            key_hash: "hash-1",
            name: "member-key",
            enabled: keyEnabled,
            disabled_by_admin: keyDisabledByAdmin,
            disabled_by_platform_admin: keyDisabledByPlatformAdmin,
            revoked_at: null,
            allowed_models: null,
            allowed_ip_cidrs: ["10.10.0.0/24"],
            tags: [],
            rpm_limit: null,
            tpm_limit: null,
            max_concurrency: null,
            spend_limit_atoms: null,
            spend_limit_window: null,
            expires_at: null,
          },
        ];
      }
      if (q.startsWith("UPDATE public.api_keys k SET")) {
        expect(q).toContain("disabled_by_admin =");
        expect(q).toContain("disabled_by_platform_admin =");
        keyEnabled = Boolean(vals[0]);
        keyDisabledByAdmin = Boolean(vals[1]);
        keyDisabledByPlatformAdmin = Boolean(vals[2]);
        return [
          {
            id: KEY_ID,
            organization_id: ORG_ID,
            organization_name: null,
            organization_slug: null,
            organization_currency: "USD",
            created_by_user_id: USER_MEMBER,
            member_user_id: USER_MEMBER,
            name: "member-key",
            key_prefix: "sk_live_test12",
            allowed_models: null,
            allowed_ip_cidrs: ["10.10.0.0/24"],
            tags: [],
            rpm_limit: null,
            tpm_limit: null,
            max_concurrency: null,
            spend_limit_atoms: null,
            spend_limit_window: null,
            enabled: keyEnabled,
            disabled_by_admin: keyDisabledByAdmin,
            disabled_by_platform_admin: keyDisabledByPlatformAdmin,
            revoked_at: null,
            expires_at: null,
            last_used_at: null,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
        auditPayloads.push(vals[6] as Record<string, unknown>);
        return [];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const disableRes = await apps.adminApp.request(`/admin/v1/api-keys/${KEY_ID}`, {
      method: "PATCH",
      headers: {
        cookie: "stg_admin_session=tok",
        origin: TEST_ADMIN_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ enabled: false }),
    });
    expect(disableRes.status).toBe(200);
    const disabledBody = (await disableRes.json()) as {
      api_key: {
        enabled: boolean;
        disabled_by_admin: boolean;
        disabled_by_platform_admin: boolean;
      };
    };
    expect(disabledBody.api_key.enabled).toBe(false);
    expect(disabledBody.api_key.disabled_by_admin).toBe(true);
    expect(disabledBody.api_key.disabled_by_platform_admin).toBe(true);
    expect(auditPayloads[0]?.changes).toEqual({
      enabled: { before: true, after: false },
      disabled_by_admin: { before: false, after: true },
      disabled_by_platform_admin: { before: false, after: true },
    });

    const enableRes = await apps.adminApp.request(`/admin/v1/api-keys/${KEY_ID}`, {
      method: "PATCH",
      headers: {
        cookie: "stg_admin_session=tok",
        origin: TEST_ADMIN_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ enabled: true }),
    });
    expect(enableRes.status).toBe(200);
    const enabledBody = (await enableRes.json()) as {
      api_key: {
        enabled: boolean;
        disabled_by_admin: boolean;
        disabled_by_platform_admin: boolean;
      };
    };
    expect(enabledBody.api_key.enabled).toBe(true);
    expect(enabledBody.api_key.disabled_by_admin).toBe(false);
    expect(enabledBody.api_key.disabled_by_platform_admin).toBe(false);
    await apps.close();
  });

  test("symptom P2-2: client API defaults to Cache-Control: no-store without obsolete Pragma header", async () => {
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_OWNER,
            email: "owner@example.com",
            audience: "client",
          }),
        ];
      }
      if (q.includes("FROM public.platform_settings")) return [];
      return [];
    });
    const apps = createTestConsoleApps(db);

    for (const path of [
      "/api/v1/orgs",
      "/api/v1/invitations/pending",
      "/api/v1/enterprise-applications",
      "/api/v1/currencies",
      "/api/v1/auth/oauth/providers",
    ]) {
      const res = await apps.clientApp.request(path, {
        method: "GET",
        headers: { cookie: "stg_client_session=tok" },
      });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expect(res.headers.get("pragma"), path).toBeNull();
    }
    await apps.close();
  });

  test("symptom P2-9: personal workspace stores clean entity name without hardcoded locale suffix and generates clean slugs", () => {
    expect(defaultPersonalOrgName("陈明")).toBe("陈明");
    expect(defaultPersonalOrgName("Alice")).toBe("Alice");
    expect(defaultPersonalOrgName("   ")).toBe("Personal");
    expect(defaultPersonalOrgName("陈".repeat(150)).length).toBe(120);
    expect(defaultPersonalOrgName("A".repeat(150)).length).toBe(120);

    const cnPersonalSlug = generateOrganizationSlug(defaultPersonalOrgName("陈明"), "PERSONAL");
    expect(cnPersonalSlug).toMatch(/^personal-[0-9a-f]{8}$/);

    const cnTeamSlug = generateOrganizationSlug("陈明科技", "TEAM");
    expect(cnTeamSlug).toMatch(/^org-[0-9a-f]{8}$/);

    const legacyPossessiveCnSlug = generateOrganizationSlug("陈明's Workspace");
    expect(legacyPossessiveCnSlug).not.toMatch(/^s-workspace-/);
    expect(legacyPossessiveCnSlug).toMatch(/^workspace-[0-9a-f]{8}$/);

    const enSlug = generateOrganizationSlug("Alice's Workspace", "PERSONAL");
    expect(enSlug).toMatch(/^alice-workspace-[0-9a-f]{8}$/);

    const curlySlug = generateOrganizationSlug("Bob’s Lab");
    expect(curlySlug).toMatch(/^bob-lab-[0-9a-f]{8}$/);
  });

  test("PATCH /auth/me returns structured domain error codes for empty payload and missing current_password", async () => {
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_OWNER,
            email: "owner@example.com",
            audience: "client",
          }),
        ];
      }
      if (q.includes("SELECT id, password_hash")) {
        return [{ id: USER_OWNER, password_hash: "$argon2id$existing-hash" }];
      }
      return [];
    });
    const apps = createTestConsoleApps(db);

    const emptyRes = await apps.clientApp.request("/api/v1/auth/me", {
      method: "PATCH",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(emptyRes.status).toBe(400);
    expect(((await emptyRes.json()) as { error: { code: string } }).error.code).toBe(
      "empty_profile_update",
    );

    const missingCurrentRes = await apps.clientApp.request("/api/v1/auth/me", {
      method: "PATCH",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ new_password: "NewPassword123!" }),
    });
    expect(missingCurrentRes.status).toBe(400);
    expect(((await missingCurrentRes.json()) as { error: { code: string } }).error.code).toBe(
      "current_password_required",
    );

    expect(PUBLIC_ADMIN_ROUTES.size).toBe(3);
    expect(isPublicAdminRoute("post", "/admin/v1/auth/login")).toBe(true);
    expect(isPublicAdminRoute("GET", "/admin/v1/quickstart/status")).toBe(true);
    expect(isPublicAdminRoute("POST", "/admin/v1/quickstart/bootstrap")).toBe(true);
    expect(isPublicAdminRoute("GET", "/admin/v1/users")).toBe(false);
    await apps.close();
  });

  test("symptom P2-11: MEMBER can still create API keys when TEAM org sets allow_member_key_creation=false", async () => {
    let allowMemberKeyCreation = false;
    let orgKind: "TEAM" | "PERSONAL" = "TEAM";
    let actorRole: "OWNER" | "MEMBER" = "MEMBER";
    const auditPayloads: Record<string, unknown>[] = [];
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: actorRole === "OWNER" ? USER_OWNER : USER_MEMBER,
            email: actorRole === "OWNER" ? "owner@example.com" : "member@example.com",
            audience: "client",
          }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: actorRole, suspended: false }];
      }
      if (q.includes("SELECT allow_member_key_creation FROM public.organizations")) {
        return [{ allow_member_key_creation: allowMemberKeyCreation }];
      }
      if (q.includes("FROM public.organizations WHERE id =") && q.includes("FOR UPDATE")) {
        return [
          {
            id: ORG_ID,
            kind: orgKind,
            name: "Acme",
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: true,
          },
        ];
      }
      if (q.startsWith("UPDATE public.organizations o SET")) {
        allowMemberKeyCreation = Boolean(vals[0]);
        return [
          {
            id: ORG_ID,
            name: "Acme",
            slug: "acme-12345678",
            kind: orgKind,
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REF12345678",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: allowMemberKeyCreation,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.includes("FROM public.organizations o WHERE o.id =")) {
        return [
          {
            id: ORG_ID,
            name: "Acme",
            slug: "acme-12345678",
            kind: orgKind,
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REF12345678",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: true,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
        auditPayloads.push(vals[6] as Record<string, unknown>);
        return [];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const memberRes = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/api-keys`, {
      method: "POST",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "blocked-key" }),
    });
    expect(memberRes.status).toBe(403);
    const errBody = (await memberRes.json()) as { error: { code: string } };
    expect(errBody.error.code).toBe("member_key_creation_disabled");

    actorRole = "OWNER";
    const patchTeam = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}`, {
      method: "PATCH",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ allow_member_key_creation: false }),
    });
    expect(patchTeam.status).toBe(200);
    const patchedTeamBody = (await patchTeam.json()) as {
      organization: { allow_member_key_creation: boolean };
    };
    expect(patchedTeamBody.organization.allow_member_key_creation).toBe(false);
    expect(auditPayloads[0]?.changes).toEqual({
      allow_member_key_creation: { before: true, after: false },
    });

    orgKind = "PERSONAL";
    const patchPersonal = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}`, {
      method: "PATCH",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ allow_member_key_creation: false }),
    });
    expect(patchPersonal.status).toBe(200);
    const patchedPersonalBody = (await patchPersonal.json()) as {
      organization: { allow_member_key_creation: boolean };
    };
    expect(patchedPersonalBody.organization.allow_member_key_creation).toBe(true);
    await apps.close();
  });

  test("symptom P3-3: unauthenticated admin unknown route returns 404 instead of 401 and /metrics exposes data to non-loopback callers", async () => {
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_ADMIN,
            email: "admin@example.com",
            audience: "admin",
          }),
        ];
      }
      if (q.includes("AS has_super_admin")) {
        return [
          {
            has_super_admin: true,
            has_active_super_admin: true,
            has_channel: true,
            has_model: true,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const unauthUnknown = await apps.adminApp.request("/admin/v1/providers", { method: "GET" });
    expect(unauthUnknown.status).toBe(401);
    expect(((await unauthUnknown.json()) as { error: { code: string } }).error.code).toBe(
      "unauthorized",
    );

    const authUnknown = await apps.adminApp.request("/admin/v1/providers", {
      method: "GET",
      headers: { cookie: "stg_admin_session=valid" },
    });
    expect(authUnknown.status).toBe(404);

    const quickstartPublic = await apps.adminApp.request("/admin/v1/quickstart/status", {
      method: "GET",
    });
    expect(quickstartPublic.status).toBe(200);

    const metricsLoopback = await apps.adminApp.fetch(new Request("http://localhost/metrics"), {
      peerIp: "127.0.0.1",
    });
    expect(metricsLoopback.status).toBe(200);

    const metricsRemoteUnauth = await apps.adminApp.fetch(new Request("http://localhost/metrics"), {
      peerIp: "203.0.113.45",
    });
    expect(metricsRemoteUnauth.status).toBe(401);

    const metricsRemoteAuth = await apps.adminApp.fetch(
      new Request("http://localhost/metrics", {
        headers: { cookie: "stg_admin_session=valid" },
      }),
      { peerIp: "203.0.113.45" },
    );
    expect(metricsRemoteAuth.status).toBe(200);
    await apps.close();
  });
});
