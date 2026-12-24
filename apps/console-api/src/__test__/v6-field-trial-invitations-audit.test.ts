import { describe, expect, test } from "bun:test";
import { maskEmailForPreview } from "../routes/client-org-invitations.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000000101";
const USER_OWNER = "01960000-0000-7000-8000-000000000301";
const USER_MEMBER = "01960000-0000-7000-8000-000000000302";
const USER_ADMIN = "01960000-0000-7000-8000-000000000303";
const INVITE_ID = "01960000-0000-7000-8000-000000000401";

describe("v6 field-trial invitations, audit diff, and member redaction regressions", () => {
  test("symptom P3-5: invitations lack invite_url/mail_delivery metadata, pending list, preview, and UUID accept endpoints", async () => {
    expect(maskEmailForPreview("alice@acme.com")).toBe("al***@acme.com");
    expect(maskEmailForPreview("ab@acme.com")).toBe("a***@acme.com");

    let smtpEnabled = false;
    let inviteStatus: "pending" | "accepted" | "expired" = "pending";
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_OWNER,
            email: "invitee@example.com",
            audience: "client",
          }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: false }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role: "OWNER", suspended: false }];
      }
      if (q.includes("SELECT value FROM public.platform_settings WHERE key = 'smtp_enabled'")) {
        return [{ value: smtpEnabled }];
      }
      if (q.includes("SELECT kind, name FROM public.organizations")) {
        return [{ kind: "TEAM", name: "Acme AI" }];
      }
      if (q.includes("SELECT kind FROM public.organizations")) {
        return [{ kind: "TEAM" }];
      }
      if (q.startsWith("INSERT INTO public.org_invitations")) {
        return [
          {
            id: INVITE_ID,
            organization_id: ORG_ID,
            invited_by_user_id: USER_OWNER,
            email: "invitee@example.com",
            role: "MEMBER",
            expires_at: "2026-12-31T00:00:00.000Z",
            accepted_at: null,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (
        q.includes("FROM public.org_invitations i JOIN public.organizations o") &&
        q.includes("inviter.email")
      ) {
        return [
          {
            id: INVITE_ID,
            organization_id: ORG_ID,
            organization_name: "Acme AI",
            organization_slug: "acme-ai",
            invited_by_user_id: USER_OWNER,
            invited_by_email: "boss@acme.com",
            invited_by_name: "Boss",
            email: "invitee@example.com",
            role: "MEMBER",
            expires_at: "2026-12-31T00:00:00.000Z",
            accepted_at: null,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (
        q.includes("FROM public.org_invitations i JOIN public.organizations o") &&
        q.includes("i.token_hash =")
      ) {
        return [
          {
            organization_name: "Acme AI",
            organization_slug: "acme-ai",
            role: "MEMBER",
            email: "invitee@example.com",
            expires_at: "2026-12-31T00:00:00.000Z",
            accepted_at: inviteStatus === "accepted" ? "2026-12-24T01:00:00.000Z" : null,
            expired: inviteStatus === "expired",
          },
        ];
      }
      if (q.includes("FROM public.org_invitations WHERE id =") && q.includes("FOR UPDATE")) {
        return [
          {
            id: INVITE_ID,
            organization_id: ORG_ID,
            invited_by_user_id: USER_OWNER,
            email: "invitee@example.com",
            role: "MEMBER",
            expires_at: "2026-12-31T00:00:00.000Z",
            accepted_at: null,
            created_at: "2026-12-24T00:00:00.000Z",
            expired: false,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const createRes = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/invitations`, {
      method: "POST",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "invitee@example.com", role: "MEMBER" }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      token: string;
      invite_url: string;
      mail_delivery: string;
      mail_sent: boolean;
    };
    expect(createdBody.invite_url).toBe(
      `${TEST_CLIENT_ORIGIN}/join?token=${encodeURIComponent(createdBody.token)}`,
    );
    expect(createdBody.mail_delivery).toBe("smtp_not_configured");
    expect(createdBody.mail_sent).toBe(false);

    smtpEnabled = true;
    const batchRes = await apps.clientApp.request(`/api/v1/orgs/${ORG_ID}/invitations/batch`, {
      method: "POST",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ items: [{ email: "invitee@example.com", role: "MEMBER" }] }),
    });
    expect(batchRes.status).toBe(201);
    const batchBody = (await batchRes.json()) as {
      created: { token: string; invite_url: string }[];
      mail_delivery: string;
    };
    expect(batchBody.mail_delivery).toBe("queued");
    expect(batchBody.created[0]?.invite_url).toBe(
      `${TEST_CLIENT_ORIGIN}/join?token=${encodeURIComponent(batchBody.created[0]!.token)}`,
    );

    const pendingRes = await apps.clientApp.request("/api/v1/invitations/pending", {
      method: "GET",
      headers: { cookie: "stg_client_session=tok" },
    });
    expect(pendingRes.status).toBe(200);
    const pendingBody = (await pendingRes.json()) as {
      items: { organization_name: string; invited_by_email: string }[];
    };
    expect(pendingBody.items[0]?.organization_name).toBe("Acme AI");
    expect(pendingBody.items[0]?.invited_by_email).toBe("boss@acme.com");

    const previewRes = await apps.clientApp.request(
      `/api/v1/invitations/preview?token=${encodeURIComponent(createdBody.token)}`,
      { method: "GET" },
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      organization_name: string;
      email_masked: string;
      status: string;
    };
    expect(previewBody.organization_name).toBe("Acme AI");
    expect(previewBody.email_masked).toBe("in***@example.com");
    expect(previewBody.status).toBe("pending");

    inviteStatus = "expired";
    const expiredPreview = await apps.clientApp.request(
      `/api/v1/invitations/preview?token=${encodeURIComponent(createdBody.token)}`,
      { method: "GET" },
    );
    expect(((await expiredPreview.json()) as { status: string }).status).toBe("expired");

    const acceptByIdRes = await apps.clientApp.request(`/api/v1/invitations/${INVITE_ID}/accept`, {
      method: "POST",
      headers: {
        cookie: "stg_client_session=tok",
        origin: TEST_CLIENT_ORIGIN,
      },
    });
    expect(acceptByIdRes.status).toBe(200);
    expect(await acceptByIdRes.json()).toEqual({
      accepted: true,
      organization_id: ORG_ID,
      role: "MEMBER",
    });
    await apps.close();
  });

  test("symptom P3-6: admin audit logs omit actor/org identity enrichment and org PATCH omits before/after diff", async () => {
    const auditPayloads: Record<string, unknown>[] = [];
    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_ADMIN,
            email: "ops@example.com",
            audience: "admin",
          }),
        ];
      }
      if (q.includes("FROM public.organizations WHERE id =")) {
        return [
          {
            id: ORG_ID,
            kind: "TEAM",
            name: "Old Org",
            settlement_currency: "USD",
            customer_group_id: null,
            min_balance_atoms: "0",
            max_concurrency: 20,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: true,
            rpm_limit: 60,
            tpm_limit: null,
            disabled: false,
          },
        ];
      }
      if (q.startsWith("UPDATE public.organizations SET")) {
        return [
          {
            id: ORG_ID,
            name: "New Org",
            slug: "old-org",
            kind: "TEAM",
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REF12345678",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: [],
            enforce_ip_allowlist_on_console: false,
            allow_member_key_creation: false,
            rpm_limit: 60,
            tpm_limit: null,
            disabled: false,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
        auditPayloads.push(vals[6] as Record<string, unknown>);
        return [];
      }
      if (q.includes("FROM public.admin_audit_logs l")) {
        expect(q).toContain("LEFT JOIN public.users u");
        expect(q).toContain("LEFT JOIN public.organizations o");
        return [
          {
            id: "01960000-0000-7000-8000-000000000901",
            actor_user_id: USER_ADMIN,
            actor_email: "ops@example.com",
            actor_name: "Ops Admin",
            actor_role: "SUPER_ADMIN",
            organization_id: ORG_ID,
            organization_name: "New Org",
            organization_slug: "old-org",
            action: "organization.update",
            target_type: "organization",
            target_id: ORG_ID,
            payload: auditPayloads[0] ?? {},
            ip: "127.0.0.1",
            created_at: "2026-12-24T00:00:00.000Z",
            cursor_created_at: "2026-12-24T00:00:00.000000Z",
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const patchRes = await apps.adminApp.request(`/admin/v1/orgs/${ORG_ID}`, {
      method: "PATCH",
      headers: {
        cookie: "stg_admin_session=tok",
        origin: TEST_ADMIN_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "New Org",
        max_concurrency: 50,
        allow_member_key_creation: false,
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(auditPayloads[0]?.changes).toEqual({
      name: { before: "Old Org", after: "New Org" },
      max_concurrency: { before: 20, after: 50 },
      allow_member_key_creation: { before: true, after: false },
    });

    const logsRes = await apps.adminApp.request("/admin/v1/audit-logs", {
      method: "GET",
      headers: { cookie: "stg_admin_session=tok" },
    });
    expect(logsRes.status).toBe(200);
    const logsBody = (await logsRes.json()) as {
      items: {
        actor_email: string;
        actor_name: string;
        actor_role: string;
        organization_name: string;
        organization_slug: string;
      }[];
    };
    expect(logsBody.items[0]?.actor_email).toBe("ops@example.com");
    expect(logsBody.items[0]?.actor_role).toBe("SUPER_ADMIN");
    expect(logsBody.items[0]?.organization_name).toBe("New Org");
    expect(logsBody.items[0]?.organization_slug).toBe("old-org");
    await apps.close();
  });

  test("symptom P3-8: TEAM org leaks allowed_ip_cidrs and referral_code to MEMBER on GET /orgs and GET /orgs/:orgId", async () => {
    let role: "MEMBER" | "OWNER" = "MEMBER";
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_MEMBER,
            email: "member@example.com",
            audience: "client",
          }),
        ];
      }
      if (q.includes("SELECT o.allowed_ip_cidrs, o.enforce_ip_allowlist_on_console")) {
        return [{ allowed_ip_cidrs: ["127.0.0.1/32"], enforce_ip_allowlist_on_console: true }];
      }
      if (q.includes("SELECT role, suspended FROM public.org_members")) {
        return [{ role, suspended: false }];
      }
      if (q.includes("JOIN public.org_members m ON m.organization_id = o.id")) {
        return [
          {
            id: ORG_ID,
            name: "Secret Team",
            slug: "secret-team",
            kind: "TEAM",
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REFSECRET99",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: ["127.0.0.1/32"],
            enforce_ip_allowlist_on_console: true,
            allow_member_key_creation: true,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            created_at: "2026-12-24T00:00:00.000Z",
            member_role: role,
            member_suspended: false,
            wallet_available_atoms: null,
            alloc_id: "01960000-0000-7000-8000-000000000801",
            alloc_currency: "USD",
            alloc_allocated_atoms: "1000",
            alloc_spent_atoms: "1250",
            alloc_expires_at: null,
          },
        ];
      }
      if (q.includes("LEFT JOIN public.organizations ref ON ref.id = o.referred_by_org_id")) {
        return [
          {
            id: ORG_ID,
            name: "Secret Team",
            slug: "secret-team",
            kind: "TEAM",
            settlement_currency: "USD",
            customer_group_id: null,
            referral_code: "REFSECRET99",
            referred_by_org_id: null,
            referred_by_org_name: null,
            referred_by_org_slug: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allowed_ip_cidrs: ["127.0.0.1/32"],
            enforce_ip_allowlist_on_console: true,
            allow_member_key_creation: true,
            rpm_limit: null,
            tpm_limit: null,
            is_internal: false,
            disabled: false,
            created_at: "2026-12-24T00:00:00.000Z",
          },
        ];
      }
      if (q.includes("AS locked")) return [{ locked: false }];
      return [];
    });

    const apps = createTestConsoleApps(db);

    const listMember = await apps.clientApp.fetch(
      new Request("http://localhost/api/v1/orgs", {
        headers: { cookie: "stg_client_session=tok" },
      }),
      { peerIp: "127.0.0.1" },
    );
    expect(listMember.status).toBe(200);
    const listBody = (await listMember.json()) as {
      items: {
        allowed_ip_cidrs: string[];
        referral_code: string | null;
        ip_allowlist_enabled: boolean;
        current_ip_allowed: boolean;
        my_allocation: { remaining_atoms: string; overspent_atoms: string } | null;
      }[];
    };
    expect(listBody.items[0]?.allowed_ip_cidrs).toEqual([]);
    expect(listBody.items[0]?.referral_code).toBeNull();
    expect(listBody.items[0]?.ip_allowlist_enabled).toBe(true);
    expect(listBody.items[0]?.current_ip_allowed).toBe(true);
    expect(listBody.items[0]?.my_allocation?.remaining_atoms).toBe("0");
    expect(listBody.items[0]?.my_allocation?.overspent_atoms).toBe("250");

    const detailMember = await apps.clientApp.fetch(
      new Request(`http://localhost/api/v1/orgs/${ORG_ID}`, {
        headers: { cookie: "stg_client_session=tok" },
      }),
      { peerIp: "127.0.0.1" },
    );
    expect(detailMember.status).toBe(200);
    const detailBody = (await detailMember.json()) as {
      organization: { allowed_ip_cidrs: string[]; referral_code: string | null };
      ip_allowlist_enabled: boolean;
      current_ip_allowed: boolean;
    };
    expect(detailBody.organization.allowed_ip_cidrs).toEqual([]);
    expect(detailBody.organization.referral_code).toBeNull();
    expect(detailBody.ip_allowlist_enabled).toBe(true);
    expect(detailBody.current_ip_allowed).toBe(true);

    role = "OWNER";
    const detailOwner = await apps.clientApp.fetch(
      new Request(`http://localhost/api/v1/orgs/${ORG_ID}`, {
        headers: { cookie: "stg_client_session=tok" },
      }),
      { peerIp: "127.0.0.1" },
    );
    const ownerBody = (await detailOwner.json()) as {
      organization: { allowed_ip_cidrs: string[]; referral_code: string | null };
    };
    expect(ownerBody.organization.allowed_ip_cidrs).toEqual(["127.0.0.1/32"]);
    expect(ownerBody.organization.referral_code).toBe("REFSECRET99");
    await apps.close();
  });
});
