import { describe, expect, test } from "bun:test";
import { redactSuperAdminAuditPayload } from "../routes/client-enterprise.ts";
import { queryOrgMemberUsage } from "../routes/org-member-usage.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-00000000b101";
const USER_OWNER = "01960000-0000-7000-8000-00000000b201";
const USER_MEMBER = "01960000-0000-7000-8000-00000000b202";
const USER_ADMIN = "01960000-0000-7000-8000-00000000b203";
const KEY_ID = "01960000-0000-7000-8000-00000000b301";
const INVITE_ID = "01960000-0000-7000-8000-00000000b401";
const MAIL_ID = "01960000-0000-7000-8000-00000000b501";
const APP_ID = "01960000-0000-7000-8000-00000000b601";
const CODE_ID = "01960000-0000-7000-8000-00000000b701";
const MODEL_ID = "01960000-0000-7000-8000-00000000b801";
const OVR_IDS = [
  "01960000-0000-7000-8000-00000000b901",
  "01960000-0000-7000-8000-00000000b902",
  "01960000-0000-7000-8000-00000000b903",
] as const;
const GRANT_ID = "01960000-0000-7000-8000-00000000ba01";
const ALLOC_ID = "01960000-0000-7000-8000-00000000bb01";
const TS_MS = "2026-12-24T12:00:00.000Z";
const TS_US = "2026-12-24T12:00:00.123456Z";
const FUTURE_ISO = "2099-01-01T00:00:00.000Z";
const PAST_ISO = "2020-01-01T00:00:00.000Z";

type ReqApp = { request(p: string, i?: RequestInit): Response | Promise<Response> };

async function callApi<T = Record<string, unknown>>(
  app: ReqApp,
  spec: string,
  expectedStatus: number,
  body?: unknown,
): Promise<T> {
  const [method, path] = spec.split(" ") as [string, string];
  const isAdmin = path.startsWith("/admin/");
  const headers: Record<string, string> = {
    cookie: isAdmin ? "stg_admin_session=tok" : "stg_client_session=tok",
    ...(method !== "GET" ? { origin: isAdmin ? TEST_ADMIN_ORIGIN : TEST_CLIENT_ORIGIN } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {}),
  };
  const res = await app.request(path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  expect(res.status, spec).toBe(expectedStatus);
  return (await res.json()) as T;
}

async function expectErrCode(
  app: ReqApp,
  spec: string,
  expectedStatus: number,
  expectedCode: string,
  body?: unknown,
): Promise<void> {
  const res = await callApi<{ error: { code: string } }>(app, spec, expectedStatus, body);
  expect(res.error.code, spec).toBe(expectedCode);
}

function commonAuth(q: string, vals: unknown[], email?: string): unknown[] | null {
  if (q.includes("FROM public.sessions s")) {
    const audience = vals.includes("admin") ? "admin" : "client";
    return [
      makeSessionRow({
        userId: audience === "admin" ? USER_ADMIN : USER_OWNER,
        email: email ?? (audience === "admin" ? "admin@example.com" : "owner@example.com"),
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
  return null;
}

function baseOrg(o: Record<string, unknown> = {}) {
  return {
    id: ORG_ID,
    name: "Acme",
    slug: "acme",
    kind: "TEAM",
    settlement_currency: "USD",
    customer_group_id: null,
    referral_code: "REF1",
    referred_by_org_id: null,
    min_balance_atoms: "0",
    max_concurrency: 50,
    allowed_ip_cidrs: [] as string[],
    enforce_ip_allowlist_on_console: false,
    allow_member_key_creation: true,
    rpm_limit: null,
    tpm_limit: null,
    is_internal: false,
    disabled: false,
    created_at: TS_MS,
    ...o,
  };
}

function baseKey(o: Record<string, unknown> = {}) {
  return {
    id: KEY_ID,
    organization_id: ORG_ID,
    organization_name: "Acme",
    organization_slug: "acme",
    organization_currency: "USD",
    organization_kind: "TEAM",
    organization_is_internal: false,
    created_by_user_id: USER_OWNER,
    member_user_id: USER_OWNER,
    key_hash: "hash-k1",
    name: "spend-key",
    key_prefix: "sk_live_spnd01",
    allowed_models: null,
    allowed_ip_cidrs: [] as string[],
    tags: [] as string[],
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
    created_at: TS_MS,
    ...o,
  };
}

describe("Module 5B-2: preferences, invitations, audit redaction, mail retry, org/key hardening, and pagination", () => {
  test("symptom 5B2-1: PUT /api/v1/orgs/:orgId/preferences clobbers omitted routing fields and playground_presets", async () => {
    const basePrefs = {
      default_provider_sort: "latency" as const,
      allowed_providers: ["openai"],
      ignored_providers: ["legacy"],
      fallback_models: ["gpt-4o-mini"],
      zdr_only: false,
      playground_presets: { default: { temperature: 0.3 } } as Record<string, unknown>,
    };
    let stored = { organization_id: ORG_ID, ...basePrefs, updated_at: TS_MS };
    const db = createMockSql((q, vals) => {
      const auth = commonAuth(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.org_routing_preferences") && q.includes("FOR UPDATE"))
        return [stored];
      if (q.startsWith("INSERT INTO public.org_routing_preferences")) {
        stored = {
          organization_id: String(vals[0]),
          default_provider_sort: vals[1] as typeof stored.default_provider_sort,
          allowed_providers: vals[2] as string[],
          ignored_providers: vals[3] as string[],
          fallback_models: vals[4] as string[],
          zdr_only: Boolean(vals[5]),
          playground_presets: vals[6] as Record<string, unknown>,
          updated_at: TS_MS,
        };
        return [stored];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const put = (b: Record<string, unknown>) =>
      callApi<{ preferences: typeof stored }>(
        apps.clientApp,
        `PUT /api/v1/orgs/${ORG_ID}/preferences`,
        200,
        b,
      );

    expect((await put({ zdr_only: true })).preferences).toMatchObject({
      ...basePrefs,
      zdr_only: true,
    });
    expect((await put({ allowed_providers: ["anthropic"] })).preferences).toMatchObject({
      ...basePrefs,
      allowed_providers: ["anthropic"],
      zdr_only: true,
    });
    expect(
      (await put({ playground_presets: { saved: { top_p: 0.9 } } })).preferences,
    ).toMatchObject({
      ...basePrefs,
      allowed_providers: ["anthropic"],
      zdr_only: true,
      playground_presets: { saved: { top_p: 0.9 } },
    });
    await apps.close();
  });

  test("symptom 5B2-2: invitations ignore smtpConfiguredFallback, allow disabled org preview/accept, silently consume already-member invites, and leave pending mail_jobs active on revoke/resend", async () => {
    let orgDisabled = false;
    let existingMemberRow: { user_id: string; suspended: boolean } | null = null;
    let inviteAcceptedUpdates = 0;
    let memberInserts = 0;
    const mailEvents: string[] = [];
    const inviteRow = {
      id: INVITE_ID,
      organization_id: ORG_ID,
      invited_by_user_id: USER_OWNER,
      email: "invitee@example.com",
      role: "MEMBER",
      expires_at: FUTURE_ISO,
      accepted_at: null,
      created_at: TS_MS,
      expired: false,
    };

    const db = createMockSql((q, vals) => {
      const auth = commonAuth(q, vals, "invitee@example.com");
      if (auth) return auth;
      if (q.includes("FROM public.platform_settings WHERE key = 'smtp_enabled'")) return [];
      if (q.includes("FROM public.organizations WHERE id ="))
        return [{ kind: "TEAM", name: "Acme", disabled: orgDisabled }];
      if (q.includes("SELECT user_id, suspended FROM public.org_members"))
        return existingMemberRow ? [existingMemberRow] : [];
      if (q.includes("FROM public.org_invitations i JOIN public.organizations o")) {
        return [
          {
            organization_name: "Acme",
            organization_slug: "acme",
            organization_disabled: orgDisabled,
            role: "MEMBER",
            email: "invitee@example.com",
            expires_at: FUTURE_ISO,
            accepted_at: null,
            expired: false,
          },
        ];
      }
      if (
        q.startsWith("INSERT INTO public.org_invitations") ||
        q.startsWith("UPDATE public.org_invitations SET token_hash =") ||
        (q.includes("FROM public.org_invitations") && q.includes("FOR UPDATE"))
      ) {
        return [inviteRow];
      }
      if (q.startsWith("UPDATE public.org_invitations SET accepted_at = now()")) {
        inviteAcceptedUpdates += 1;
      } else if (q.startsWith("INSERT INTO public.org_members")) {
        memberInserts += 1;
      } else if (
        q.startsWith("UPDATE public.mail_jobs SET status = 'FAILED', last_error = 'superseded'")
      ) {
        expect(q).toContain("payload - 'invite_token' - 'invite_url'");
        expect(q).toContain("payload->>'invitation_id'");
        mailEvents.push(`supersede:${String(vals[1])}`);
      } else if (q.startsWith("INSERT INTO public.mail_jobs")) {
        mailEvents.push("enqueue");
      }
      return [];
    });

    const apps = createTestConsoleApps(db, { extraEnv: { SMTP_HOST: "smtp.internal.example" } });
    const created = await callApi<{ token: string; mail_delivery: string }>(
      apps.clientApp,
      `POST /api/v1/orgs/${ORG_ID}/invitations`,
      201,
      { email: "invitee@example.com", role: "MEMBER" },
    );
    expect(created.mail_delivery).toBe("queued");

    orgDisabled = true;
    await expectErrCode(
      apps.clientApp,
      `GET /api/v1/invitations/preview?token=${encodeURIComponent(created.token)}`,
      403,
      "forbidden",
    );
    await expectErrCode(apps.clientApp, "POST /api/v1/invitations/accept", 403, "forbidden", {
      token: created.token,
    });

    orgDisabled = false;
    for (const suspended of [false, true]) {
      existingMemberRow = { user_id: USER_OWNER, suspended };
      const spec = suspended
        ? `POST /api/v1/invitations/${INVITE_ID}/accept`
        : "POST /api/v1/invitations/accept";
      await expectErrCode(
        apps.clientApp,
        spec,
        409,
        "already_member",
        suspended ? undefined : { token: created.token },
      );
    }
    expect(inviteAcceptedUpdates).toBe(0);
    expect(memberInserts).toBe(0);

    const checkMailAction = async (app: ReqApp, spec: string, expected: string[]) => {
      mailEvents.length = 0;
      await callApi(app, spec, 200);
      expect(mailEvents, spec).toEqual(expected);
    };
    await checkMailAction(
      apps.clientApp,
      `POST /api/v1/orgs/${ORG_ID}/invitations/${INVITE_ID}/resend`,
      [`supersede:${INVITE_ID}`, "enqueue"],
    );
    await checkMailAction(
      apps.clientApp,
      `DELETE /api/v1/orgs/${ORG_ID}/invitations/${INVITE_ID}`,
      [`supersede:${INVITE_ID}`],
    );
    await checkMailAction(
      apps.adminApp,
      `DELETE /admin/v1/orgs/${ORG_ID}/invitations/${INVITE_ID}`,
      [`supersede:${INVITE_ID}`],
    );
    await apps.close();
  });

  test("symptom 5B2-3: client org audit logs use fragile denylist & shallow redaction, and mail-jobs retry re-queues scrubbed/expired/superseded token emails", async () => {
    expect(
      redactSuperAdminAuditPayload({
        updated_fields: ["name"],
        reason: "top-secret-root",
        changes: {
          name: { before: "A", after: "B" },
          review_note: { before: null, after: "internal-fraud-note" },
          nested: [{ admin_note: "hidden", ok: true }],
        },
      }),
    ).toEqual({
      updated_fields: ["name"],
      changes: { name: { before: "A", after: "B" }, nested: [{ ok: true }] },
    });

    let auditSql = "";
    let mailRow = {
      id: MAIL_ID,
      status: "FAILED",
      template: "PASSWORD_RESET",
      payload: { expires_at: FUTURE_ISO } as Record<string, unknown>,
      last_error: "smtp_failed" as string | null,
    };

    const db = createMockSql((q, vals) => {
      const auth = commonAuth(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.admin_audit_logs l")) {
        auditSql = q;
        return [
          {
            id: "01960000-0000-7000-8000-00000000c101",
            actor_user_id: null,
            actor_email: "system@internal.local",
            actor_name: "System",
            actor_role: null,
            organization_id: ORG_ID,
            action: "organization.update",
            target_type: "organization",
            target_id: ORG_ID,
            payload: {
              changes: { name: { before: "Old", after: "New" }, internal_note: "secret-note" },
              review_note: "hidden-review",
            },
            ip: "10.0.0.5",
            created_at: TS_MS,
            cursor_ts: TS_US,
          },
        ];
      }
      if (q.includes("FROM public.mail_jobs WHERE id =") && q.includes("FOR UPDATE"))
        return [mailRow];
      if (q.startsWith("UPDATE public.mail_jobs SET status = 'PENDING'")) {
        return [
          {
            ...mailRow,
            recipient_email: "u@example.com",
            subject: "Subject",
            status: "PENDING",
            attempts: 0,
            next_attempt_at: TS_MS,
            last_error: null,
            created_at: TS_MS,
            sent_at: null,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const auditBody = await callApi<{ items: unknown[] }>(
      apps.clientApp,
      `GET /api/v1/orgs/${ORG_ID}/audit-logs`,
      200,
    );
    expect(auditSql).toContain("l.action IN (");
    expect(auditSql).toContain("l.action NOT LIKE 'org_member.admin_%'");
    expect(auditSql).toContain("l.action NOT LIKE 'org_invitation.admin_%'");
    expect(auditSql).toContain("l.action NOT LIKE 'api_key.admin_%'");
    expect(auditSql).not.toContain("usage_monitor_finding.%");
    expect(auditBody.items[0]).toMatchObject({
      actor_user_id: null,
      actor_email: null,
      actor_name: "Platform Administrator",
      ip: null,
      payload: { changes: { name: { before: "Old", after: "New" } } },
    });

    const c = (
      template: string,
      payload: Record<string, unknown>,
      httpStatus: number,
      code?: string,
      lastError: string | null = null,
    ) => ({ template, payload, httpStatus, code, lastError });
    const cases = [
      c("PASSWORD_RESET", { expires_at: FUTURE_ISO }, 409, "invalid_reset_token", "err"),
      c("ACCOUNT_ACTIVATION", { reset_token: "t", used_at: TS_MS }, 409, "invalid_reset_token"),
      c("PASSWORD_RESET", { reset_token: "t", expires_at: PAST_ISO }, 409, "reset_token_expired"),
      c("EMAIL_VERIFY", { verify_token: "t", expires_at: PAST_ISO }, 409, "verify_token_expired"),
      c(
        "ORG_INVITE",
        { invite_token: "t", superseded: true },
        409,
        "invitation_not_found",
        "superseded",
      ),
      c("ORG_INVITE", { invite_token: "t", expires_at: FUTURE_ISO }, 200, undefined, "timeout"),
      c("ALERT", { event: "alert.low_balance" }, 200, undefined, "timeout"),
    ];
    for (const { template, payload, httpStatus, code, lastError } of cases) {
      mailRow = { id: MAIL_ID, status: "FAILED", template, payload, last_error: lastError };
      const body = await callApi<{ error?: { code: string } }>(
        apps.adminApp,
        `POST /admin/v1/mail-jobs/${MAIL_ID}/retry`,
        httpStatus,
      );
      if (code) expect(body.error?.code, template).toBe(code);
    }
    await apps.close();
  });

  test("symptom 5B2-4: disabled applicant approved, mismatched org error codes, PERSONAL allow_member_key_creation silently ignored, dangling spend_limit_window, and allocation audit orgId", async () => {
    let orgUpdateCount = 0;
    let orgAuditCount = 0;
    const keyPatchSqls: { sql: string; vals: unknown[] }[] = [];
    const auditLogs: { orgId: unknown; action: unknown }[] = [];

    const db = createMockSql((q, vals) => {
      const auth = commonAuth(q, vals);
      if (auth) return auth;
      if (
        q.includes("FROM public.enterprise_applications WHERE id =") &&
        q.includes("FOR UPDATE")
      ) {
        return [
          {
            id: APP_ID,
            applicant_user_id: USER_MEMBER,
            company_name: "Disabled Corp",
            slug: "disabled-corp",
            settlement_currency: "USD",
            legal_name: "Disabled LLC",
            tax_id: null,
            billing_email: null,
            status: "PENDING",
          },
        ];
      }
      if (q.includes("SELECT id, disabled FROM public.users WHERE id ="))
        return [{ id: USER_MEMBER, disabled: true }];
      if (q.startsWith("INSERT INTO public.users")) return [];
      if (q.includes("SELECT id, disabled FROM public.organizations WHERE referral_code ="))
        return [{ id: "01960000-0000-7000-8000-00000000d999", disabled: true }];
      if (q.includes("FROM public.platform_settings") && q.includes("enterprise_onboarding_mode"))
        return [{ value: "AUTO" }];
      if (q.includes("FROM public.organizations WHERE id =") && q.includes("FOR UPDATE"))
        return [baseOrg({ kind: "PERSONAL", name: "Personal Space" })];
      if (q.startsWith("UPDATE public.organizations")) {
        orgUpdateCount += 1;
        return [];
      }
      if (q.includes("FROM public.api_keys WHERE id =") && q.includes("FOR UPDATE"))
        return [baseKey({ spend_limit_atoms: "50000", spend_limit_window: "DAILY" })];
      if (q.startsWith("UPDATE public.api_keys")) {
        keyPatchSqls.push({ sql: q, vals });
        return [baseKey()];
      }
      if (q.includes("SELECT kind FROM public.organizations WHERE id =")) return [{ kind: "TEAM" }];
      if (q.includes("FROM public.wallets WHERE organization_id = ANY"))
        return [
          {
            organization_id: ORG_ID,
            currency: "USD",
            cash_atoms: "100000",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      if (q.includes("SELECT user_id FROM public.org_members WHERE organization_id ="))
        return [{ user_id: USER_MEMBER }];
      if (q.includes("coalesce(max(allocation_version), 0)")) return [{ max_ver: "0" }];
      if (q.startsWith("INSERT INTO public.enterprise_member_allocations"))
        return [
          {
            id: ALLOC_ID,
            organization_id: ORG_ID,
            user_id: USER_MEMBER,
            currency: "USD",
            allocated_atoms: "1000",
            spent_atoms: "0",
            expires_at: null,
            expires_at_ms: "0",
            revoked_at: null,
            revoked_by_user_id: null,
            reason: "monthly",
            allocation_version: "1",
            created_at: TS_MS,
          },
        ];
      if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
        if (vals[3] === "organization.update") orgAuditCount += 1;
        auditLogs.push({ orgId: vals[2], action: vals[3] });
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    await expectErrCode(
      apps.adminApp,
      `POST /admin/v1/enterprise-applications/${APP_ID}/approve`,
      409,
      "user_disabled",
      {},
    );
    await expectErrCode(apps.adminApp, "POST /admin/v1/orgs", 409, "email_already_registered", {
      name: "Dup Email Org",
      kind: "TEAM",
      settlement_currency: "USD",
      owner_email: "taken@example.com",
      owner_password: "StrongPassword123!",
    });
    await expectErrCode(apps.clientApp, "POST /api/v1/orgs", 400, "invalid_referral_code", {
      name: "Referred Org",
      settlement_currency: "USD",
      referral_code: "DISABLEDREF",
    });

    for (const [app, spec] of [
      [apps.clientApp, `PATCH /api/v1/orgs/${ORG_ID}`],
      [apps.adminApp, `PATCH /admin/v1/orgs/${ORG_ID}`],
    ] as const) {
      await expectErrCode(app, spec, 400, "validation_error", { allow_member_key_creation: false });
    }
    expect(orgUpdateCount).toBe(0);
    expect(orgAuditCount).toBe(0);

    await callApi(apps.clientApp, `PATCH /api/v1/orgs/${ORG_ID}/api-keys/${KEY_ID}`, 200, {
      spend_limit_atoms: null,
    });
    expect(keyPatchSqls[0]?.sql).toContain("spend_limit_window = $2");
    expect(keyPatchSqls[0]?.vals.slice(0, 2)).toEqual([null, null]);

    const adminClear = await callApi<{ api_key: Record<string, unknown> }>(
      apps.adminApp,
      `PATCH /admin/v1/api-keys/${KEY_ID}`,
      200,
      { spend_limit_atoms: null },
    );
    expect(adminClear.api_key).toMatchObject({
      organization_name: "Acme",
      organization_slug: "acme",
      organization_kind: "TEAM",
      organization_is_internal: false,
      spend_limit_atoms: null,
      spend_limit_window: null,
    });
    expect(keyPatchSqls[1]?.sql).toContain("spend_limit_window = $2");

    await callApi(apps.clientApp, `POST /api/v1/orgs/${ORG_ID}/allocations`, 201, {
      user_id: USER_MEMBER,
      allocated_atoms: "1000",
      reason: "m",
    });
    expect(auditLogs.find((a) => a.action === "member_allocation.upsert")?.orgId).toBe(ORG_ID);
    await apps.close();
  });

  test("symptom 5B2-5: org list duplicates balance subqueries, api-key spend bucket ignores null atoms, member usage scans all members, and overrides/claims lists are unbounded", async () => {
    let clientOrgSql = "";
    let adminOrgSql = "";
    let balanceHydrationCalls = 0;
    let apiKeyListSql = "";
    let memberUsageSql = "";
    let overridesSql = "";
    let claimsSql = "";

    const db = createMockSql((q, vals) => {
      const auth = commonAuth(q, vals);
      if (auth) return auth;
      if (q.includes("FROM public.organizations o JOIN public.org_members m")) {
        clientOrgSql = q;
        return [
          baseOrg({
            member_role: "OWNER",
            member_suspended: false,
            alloc_id: null,
            alloc_currency: null,
            alloc_allocated_atoms: null,
            alloc_spent_atoms: null,
            alloc_expires_at: null,
          }),
        ];
      }
      if (
        q.includes("FROM public.organizations o JOIN public.wallets w") &&
        q.includes("member_count")
      ) {
        adminOrgSql = q;
        return [
          baseOrg({
            owner_user_id: USER_OWNER,
            owner_email: "o@e.com",
            owner_name: "O",
            cursor_created_at: TS_US,
            cash_atoms: "100",
            balance_version: "5",
            frozen_debt: false,
            member_count: "2",
            active_allocation_count: "1",
            total_allocated_atoms: "50",
          }),
        ];
      }
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) {
        balanceHydrationCalls += 1;
        return [
          {
            organization_id: ORG_ID,
            currency: "USD",
            cash_atoms: "1000",
            balance_version: "7",
            frozen_debt: false,
            hydrated_as_of_ms: String(Date.now()),
            grant_atoms: "250",
            sub_atoms: "50",
            next_expiry_ms: "0",
          },
        ];
      }
      if (q.includes("FROM public.api_keys k") && q.includes("usage_agg")) {
        apiKeyListSql = q;
        return [
          baseKey({
            spend_limit_atoms: null,
            spend_limit_window: "DAILY",
            current_spend_atoms: "900",
            total_spend_atoms: "900",
            current_spend_window_key: "2026-12-24",
            cursor_created_at: TS_US,
          }),
        ];
      }
      if (q.includes("WITH usage_agg AS") && q.includes("rejected_agg AS")) {
        memberUsageSql = q;
        return [];
      }
      if (q.includes("SELECT settlement_currency FROM public.organizations"))
        return [{ settlement_currency: "USD" }];
      if (q.includes("FROM public.rate_limit_overrides r")) {
        overridesSql = q;
        return OVR_IDS.map((id) => ({
          id,
          scope_type: "ORG",
          scope_id: ORG_ID,
          organization_id: ORG_ID,
          api_key_id: null,
          model_id: MODEL_ID,
          model_public_id: "gpt-4o",
          organization_name: "Acme",
          api_key_name: null,
          api_key_prefix: null,
          rpm_limit: 100,
          tpm_limit: null,
          max_concurrency: null,
          created_at: TS_MS,
          updated_at: TS_MS,
          cursor_updated_at: TS_US,
        }));
      }
      if (q.includes("SELECT id FROM public.redeem_codes WHERE id =")) return [{ id: CODE_ID }];
      if (q.includes("FROM public.redeem_code_claims rc")) {
        claimsSql = q;
        return OVR_IDS.map((organization_id) => ({
          code_id: CODE_ID,
          organization_id,
          organization_name: "Org",
          organization_slug: "org",
          wallet_grant_id: GRANT_ID,
          currency: "USD",
          grant_atoms: "1000",
          remaining_atoms: "1000",
          claimed_at: TS_MS,
          cursor_claimed_at: TS_US,
        }));
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const clientOrgs = await callApi<{ items: { wallet_available_atoms: string }[] }>(
      apps.clientApp,
      "GET /api/v1/orgs",
      200,
    );
    expect(clientOrgs.items[0]?.wallet_available_atoms).toBe("1300");
    expect(clientOrgSql).not.toContain("FROM public.wallet_grants");

    const adminOrgs = await callApi<{ items: Record<string, unknown>[] }>(
      apps.adminApp,
      "GET /admin/v1/orgs",
      200,
    );
    expect(adminOrgs.items[0]).toMatchObject({
      cash_atoms: "1000",
      grant_atoms: "250",
      subscription_atoms: "50",
      available_atoms: "1300",
    });
    expect(adminOrgSql).not.toContain("FROM public.wallet_grants");
    expect(balanceHydrationCalls).toBe(2);

    const keysBody = await callApi<{ items: Record<string, unknown>[] }>(
      apps.clientApp,
      `GET /api/v1/orgs/${ORG_ID}/api-keys`,
      200,
    );
    expect(apiKeyListSql).toContain("AND p.spend_limit_atoms IS NOT NULL");
    expect(apiKeyListSql).toContain("WHEN p.spend_limit_atoms IS NULL THEN NULL");
    expect(keysBody.items[0]).toMatchObject({
      spend_limit_atoms: null,
      spend_limit_window: null,
      current_spend_window_key: null,
    });

    await queryOrgMemberUsage(db, {
      organizationId: ORG_ID,
      fromIso: "2026-12-01T00:00:00.000Z",
      toIso: "2026-12-24T00:00:00.000Z",
      filterUserId: USER_MEMBER,
      includeBudgetSummary: false,
    });
    const between = (start: string, end: string) =>
      memberUsageSql.slice(memberUsageSql.indexOf(start), memberUsageSql.indexOf(end));
    expect(between("WITH usage_agg AS", "rejected_agg AS")).toContain("member_user_id = ?::uuid");
    expect(between("rejected_agg AS", "key_agg AS")).toContain("k.member_user_id = ?::uuid");
    expect(between("key_agg AS", "SELECT m.user_id")).toContain("member_user_id = ?::uuid");

    const ovBody = await callApi<{ items: Record<string, unknown>[]; next_cursor: unknown }>(
      apps.adminApp,
      "GET /admin/v1/rate-limit-overrides?limit=2",
      200,
    );
    expect(overridesSql).toContain("LIMIT");
    expect(ovBody.items).toHaveLength(2);
    expect(ovBody.items[0]?.cursor_updated_at).toBeUndefined();
    expect(ovBody.next_cursor).toEqual({ before_updated_at: TS_US, before_id: OVR_IDS[1] });
    await callApi(apps.adminApp, "GET /admin/v1/rate-limit-overrides?limit=201", 400);

    const clBody = await callApi<{ items: Record<string, unknown>[]; next_cursor: unknown }>(
      apps.adminApp,
      `GET /admin/v1/redeem-codes/${CODE_ID}/claims?limit=2`,
      200,
    );
    expect(claimsSql).toContain("LIMIT");
    expect(clBody.items).toHaveLength(2);
    expect(clBody.items[0]?.cursor_claimed_at).toBeUndefined();
    expect(clBody.next_cursor).toEqual({
      before_claimed_at: TS_US,
      before_organization_id: OVR_IDS[1],
    });
    await callApi(apps.adminApp, `GET /admin/v1/redeem-codes/${CODE_ID}/claims?limit=201`, 400);
    await apps.close();
  });
});
