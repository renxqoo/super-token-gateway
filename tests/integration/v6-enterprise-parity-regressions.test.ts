import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { auditBillingConservation, createRedisQuotaGuard, type QuotaGuard } from "@gateway/billing";
import type { SQL } from "bun";
import {
  createConsoleApps,
  loadConsoleConfig,
  type ConsoleAppsInstance,
} from "../../apps/console-api/src/index.ts";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-enterprise-parity-pepper";

type ReqMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function sendHttp(
  origin: string,
  method: ReqMethod,
  path: string,
  cookie?: string,
  body?: unknown,
) {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method !== "GET" ? { origin, "sec-fetch-site": "same-origin" } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

interface Fixture {
  db: SQL;
  quotaGuard: QuotaGuard;
  gateway: GatewayInstance;
  gatewayOrigin: string;
  clientOrigin: string;
  adminOrigin: string;
  adminCookie: string;
  ownerCookie: string;
  ownerUserId: string;
  personalOrgId: string;
  memberOneCookie: string;
  memberOneId: string;
  memberTwoCookie: string;
  memberTwoId: string;
  modelPublicId: string;
  stop: () => Promise<void>;
}

let f!: Fixture;

beforeAll(async () => {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-ent-parity-",
    pgUser: "stg_ent_parity",
    dbName: "stg_ent_parity",
  });
  const db = infra.db;
  const redisPrefix = "stg_v6_ent_parity";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: "gw-ent-parity-1",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let upstreamHits = 0;
  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      upstreamHits += 1;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return Response.json({
        id: `chatcmpl-ent-${upstreamHits}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "parity-chat",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 50,
          total_tokens: 150,
        },
      });
    },
  });

  const gateway = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
      ADAPTIVE_LOW_FLUSH_MS: "1",
      ADAPTIVE_HIGH_FLUSH_MS: "2",
    }),
  });
  await gateway.start();
  const gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  const gatewayOrigin = `http://127.0.0.1:${gatewayServer.port}`;

  const clientHolder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const adminHolder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const clientPort = clientHolder.port!;
  const adminPort = adminHolder.port!;
  await Promise.all([clientHolder.stop(true), adminHolder.stop(true)]);
  const clientOrigin = `http://127.0.0.1:${clientPort}`;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;

  const consoleApps: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      CLIENT_ORIGIN: clientOrigin,
      ADMIN_ORIGIN: adminOrigin,
      GATEWAY_BASE_URL: gatewayOrigin,
    }),
  });
  await consoleApps.start();
  const clientServer = Bun.serve({
    hostname: "127.0.0.1",
    port: clientPort,
    fetch: consoleApps.clientApp.fetch,
  });
  const adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: consoleApps.adminApp.fetch,
  });

  const modelPublicId = "parity-chat";
  const bootRes = await sendHttp(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "parity-admin@example.com",
    admin_password: "ParityAdminPassword123!",
    admin_name: "Parity Admin",
    channel_name: "parity-upstream",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamServer.port}`,
    api_key: "sk-parity-upstream",
    models: [
      {
        public_id: modelPublicId,
        upstream_model_id: modelPublicId,
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "10", output: "20" },
      },
    ],
    create_demo_api_key: false,
  });
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  await expectJson(bootRes, 201);
  await gateway.deps.snapshotStore.reload();

  const regOwner = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "parity-owner@example.com",
    password: "OwnerPassword123!",
    name: "Parity Owner",
    settlement_currency: "USD",
  });
  const ownerCookie = extractCookie(regOwner, "stg_client_session");
  const ownerData = await expectJson<{
    user: { id: string };
    organization: { id: string; kind: string };
  }>(regOwner, 201);

  const regM1 = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "parity-m1@example.com",
    password: "MemberPassword123!",
    name: "Parity Member 1",
  });
  const memberOneCookie = extractCookie(regM1, "stg_client_session");
  const m1Data = await expectJson<{ user: { id: string } }>(regM1, 201);

  const regM2 = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "parity-m2@example.com",
    password: "MemberPassword123!",
    name: "Parity Member 2",
  });
  const memberTwoCookie = extractCookie(regM2, "stg_client_session");
  const m2Data = await expectJson<{ user: { id: string } }>(regM2, 201);

  f = {
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    clientOrigin,
    adminOrigin,
    adminCookie,
    ownerCookie,
    ownerUserId: ownerData.user.id,
    personalOrgId: ownerData.organization.id,
    memberOneCookie,
    memberOneId: m1Data.user.id,
    memberTwoCookie,
    memberTwoId: m2Data.user.id,
    modelPublicId,
    stop: async () => {
      await Promise.all([
        clientServer.stop(true),
        adminServer.stop(true),
        gatewayServer.stop(true),
        upstreamServer.stop(true),
      ]);
      await consoleApps.close();
      await gateway.close();
      await quotaGuard.close();
      await infra.stop();
    },
  };
}, 60_000);

afterAll(async () => {
  await f?.stop();
}, 30_000);

describe("v6 enterprise parity & security regressions", () => {
  let teamOrgId = "";

  test("PERSONAL org rejects member allocations and invitations with 400 personal_org_single_owner", async () => {
    const allocRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${f.personalOrgId}/allocations`,
      f.ownerCookie,
      {
        user_id: f.ownerUserId,
        allocated_atoms: "1000000000",
      },
    );
    const allocBody = await expectJson<{ error: { code: string } }>(allocRes, 400);
    expect(allocBody.error.code).toBe("personal_org_single_owner");

    const invRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${f.personalOrgId}/invitations`,
      f.ownerCookie,
      {
        email: "parity-m1@example.com",
        role: "MEMBER",
      },
    );
    const invBody = await expectJson<{ error: { code: string } }>(invRes, 400);
    expect(invBody.error.code).toBe("personal_org_single_owner");
  });

  test("Admin creates TEAM org with customer_group_id, edits it, and inspects org list & detail", async () => {
    const createRes = await sendHttp(f.adminOrigin, "POST", "/admin/v1/orgs", f.adminCookie, {
      owner_email: "parity-owner@example.com",
      name: "Acme Enterprise Corp",
      settlement_currency: "USD",
      customer_group_id: "vip-gold",
    });
    const created = await expectJson<{
      organization: { id: string; kind: string; customer_group_id: string | null };
    }>(createRes, 201);
    expect(created.organization.kind).toBe("TEAM");
    expect(created.organization.customer_group_id).toBe("vip-gold");
    teamOrgId = created.organization.id;

    const patchRes = await sendHttp(
      f.adminOrigin,
      "PATCH",
      `/admin/v1/orgs/${teamOrgId}`,
      f.adminCookie,
      { customer_group_id: "vip-platinum" },
    );
    const patched = await expectJson<{ organization: { customer_group_id: string | null } }>(
      patchRes,
      200,
    );
    expect(patched.organization.customer_group_id).toBe("vip-platinum");

    const listRes = await sendHttp(f.adminOrigin, "GET", "/admin/v1/orgs", f.adminCookie);
    const listed = await expectJson<{
      items: {
        id: string;
        customer_group_id: string | null;
        member_count: number;
        active_allocation_count: number;
      }[];
    }>(listRes, 200);
    const target = listed.items.find((item) => item.id === teamOrgId);
    expect(target).toBeDefined();
    expect(target!.customer_group_id).toBe("vip-platinum");
    expect(target!.member_count).toBe(1);
    expect(target!.active_allocation_count).toBe(0);

    const detailRes = await sendHttp(
      f.adminOrigin,
      "GET",
      `/admin/v1/orgs/${teamOrgId}/detail`,
      f.adminCookie,
    );
    const detail = await expectJson<{
      organization: { id: string; customer_group_id: string | null };
      member_counts: { total: number; suspended: number };
      budget_summary: { total_allocated_atoms: string; overallocated: boolean };
    }>(detailRes, 200);
    expect(detail.organization.customer_group_id).toBe("vip-platinum");
    expect(detail.member_counts).toEqual({ total: 1, suspended: 0 });
    expect(detail.budget_summary.overallocated).toBe(false);
  });

  test("Invitation lifecycle enqueues redacted mail_jobs, dedups, resends, accepts, batch-invites & revokes", async () => {
    const createInv = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/invitations`,
      f.ownerCookie,
      { email: "parity-m1@example.com", role: "MEMBER" },
    );
    const inv1 = await expectJson<{ invitation: { id: string }; token: string }>(createInv, 201);

    const mailRes = await sendHttp(
      f.adminOrigin,
      "GET",
      "/admin/v1/mail-jobs?template=ORG_INVITE",
      f.adminCookie,
    );
    const mailList = await expectJson<{
      items: {
        id: string;
        recipient_email: string;
        status: string;
        payload: Record<string, unknown>;
      }[];
    }>(mailRes, 200);
    const m1Mail = mailList.items.find((job) => job.recipient_email === "parity-m1@example.com");
    expect(m1Mail).toBeDefined();
    expect(m1Mail!.status).toBe("PENDING");
    expect(m1Mail!.payload.invite_token).toBe("[redacted]");

    const retryRes = await sendHttp(
      f.adminOrigin,
      "POST",
      `/admin/v1/mail-jobs/${m1Mail!.id}/retry`,
      f.adminCookie,
    );
    const retried = await expectJson<{ mail_job: { status: string } }>(retryRes, 200);
    expect(retried.mail_job.status).toBe("PENDING");

    const dupPendingRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/invitations`,
      f.ownerCookie,
      { email: "parity-m1@example.com", role: "MEMBER" },
    );
    const dupPendingBody = await expectJson<{ error: { code: string } }>(dupPendingRes, 409);
    expect(dupPendingBody.error.code).toBe("invitation_already_pending");

    const resendRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/invitations/${inv1.invitation.id}/resend`,
      f.ownerCookie,
    );
    const resent = await expectJson<{ token: string }>(resendRes, 200);
    expect(resent.token).not.toBe(inv1.token);

    const acceptRes = await sendHttp(
      f.clientOrigin,
      "POST",
      "/api/v1/invitations/accept",
      f.memberOneCookie,
      { token: resent.token },
    );
    const accepted = await expectJson<{ accepted: boolean; organization_id: string }>(
      acceptRes,
      200,
    );
    expect(accepted.accepted).toBe(true);
    expect(accepted.organization_id).toBe(teamOrgId);

    const alreadyMemberRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/invitations`,
      f.ownerCookie,
      { email: "parity-m1@example.com", role: "MEMBER" },
    );
    const alreadyMemberBody = await expectJson<{ error: { code: string } }>(alreadyMemberRes, 409);
    expect(alreadyMemberBody.error.code).toBe("already_member");

    const batchRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/invitations/batch`,
      f.ownerCookie,
      {
        items: [
          { email: "parity-m1@example.com", role: "MEMBER" },
          { email: "parity-m2@example.com", role: "MEMBER" },
          { email: "parity-m2@example.com", role: "MEMBER" },
        ],
      },
    );
    const batch = await expectJson<{
      created: { invitation: { id: string; email: string } }[];
      skipped: { email: string; reason: string }[];
    }>(batchRes, 201);
    expect(batch.created).toHaveLength(1);
    expect(batch.created[0]!.invitation.email).toBe("parity-m2@example.com");
    expect(batch.skipped).toEqual(
      expect.arrayContaining([
        { email: "parity-m1@example.com", reason: "already_member" },
        { email: "parity-m2@example.com", reason: "duplicate_in_batch" },
      ]),
    );

    const revokeRes = await sendHttp(
      f.clientOrigin,
      "DELETE",
      `/api/v1/orgs/${teamOrgId}/invitations/${batch.created[0]!.invitation.id}`,
      f.ownerCookie,
    );
    const revoked = await expectJson<{ revoked: boolean }>(revokeRes, 200);
    expect(revoked.revoked).toBe(true);
  });

  test("MEMBER RBAC isolates org-wide API keys and blocks org financial/export endpoints", async () => {
    const ownerKeyRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/api-keys`,
      f.ownerCookie,
      { name: "owner-org-wide-key" },
    );
    const ownerKey = await expectJson<{ api_key: { id: string } }>(ownerKeyRes, 201);

    const memberKeyRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/api-keys`,
      f.memberOneCookie,
      { name: "m1-personal-key" },
    );
    const memberKey = await expectJson<{ api_key: { id: string; member_user_id: string | null } }>(
      memberKeyRes,
      201,
    );
    expect(memberKey.api_key.member_user_id).toBe(f.memberOneId);

    const m1KeysList = await expectJson<{ items: { id: string }[] }>(
      await sendHttp(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${teamOrgId}/api-keys`,
        f.memberOneCookie,
      ),
      200,
    );
    expect(m1KeysList.items.map((k) => k.id)).toEqual([memberKey.api_key.id]);
    expect(m1KeysList.items.some((k) => k.id === ownerKey.api_key.id)).toBe(false);

    const fromIso = encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString());
    const toIso = encodeURIComponent(new Date().toISOString());
    for (const path of [
      `/api/v1/orgs/${teamOrgId}/orders`,
      `/api/v1/orgs/${teamOrgId}/invoices`,
      `/api/v1/orgs/${teamOrgId}/invoices/export.csv`,
      `/api/v1/orgs/${teamOrgId}/transactions`,
      `/api/v1/orgs/${teamOrgId}/usage/export.csv?from=${fromIso}&to=${toIso}`,
    ]) {
      const mRes = await sendHttp(f.clientOrigin, "GET", path, f.memberOneCookie);
      expect(mRes.status).toBe(403);
    }

    for (const path of [
      `/api/v1/orgs/${teamOrgId}/orders`,
      `/api/v1/orgs/${teamOrgId}/invoices`,
      `/api/v1/orgs/${teamOrgId}/transactions`,
    ]) {
      const oRes = await sendHttp(f.clientOrigin, "GET", path, f.ownerCookie);
      expect(oRes.status).toBe(200);
    }
  });

  test("Suspend blocks Console & Gateway (403 member_suspended), unsuspend restores, usage reports, removal revokes quota", async () => {
    await expectJson(
      await sendHttp(
        f.adminOrigin,
        "POST",
        `/admin/v1/orgs/${teamOrgId}/wallet/adjust`,
        f.adminCookie,
        {
          cash_delta_atoms: "100000000000",
          reason: "Parity initial deposit",
          idempotency_key: "parity-init-100usd",
        },
      ),
      200,
    );

    await expectJson(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${teamOrgId}/allocations`,
        f.ownerCookie,
        {
          user_id: f.memberOneId,
          allocated_atoms: "10000000000",
        },
      ),
      201,
    );

    const m1KeyRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${teamOrgId}/api-keys`,
      f.memberOneCookie,
      { name: "m1-inference-key" },
    );
    const m1RawKey = (await expectJson<{ secret_key: string }>(m1KeyRes, 201)).secret_key;

    const infer = () =>
      fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${m1RawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: f.modelPublicId,
          messages: [{ role: "user", content: "hi" }],
        }),
      });

    const firstOk = await infer();
    expect(firstOk.status).toBe(200);

    const suspendRes = await sendHttp(
      f.clientOrigin,
      "PATCH",
      `/api/v1/orgs/${teamOrgId}/members/${f.memberOneId}`,
      f.ownerCookie,
      { suspended: true },
    );
    const suspended = await expectJson<{ member: { suspended: boolean } }>(suspendRes, 200);
    expect(suspended.member.suspended).toBe(true);

    const blockedConsole = await sendHttp(
      f.clientOrigin,
      "GET",
      `/api/v1/orgs/${teamOrgId}/api-keys`,
      f.memberOneCookie,
    );
    const blockedConsoleBody = await expectJson<{ error: { code: string } }>(blockedConsole, 403);
    expect(blockedConsoleBody.error.code).toBe("member_suspended");

    const m1Orgs = await expectJson<{ items: { id: string }[] }>(
      await sendHttp(f.clientOrigin, "GET", "/api/v1/orgs", f.memberOneCookie),
      200,
    );
    expect(m1Orgs.items.some((o) => o.id === teamOrgId)).toBe(false);

    const blockedGw = await waitFor(async () => {
      const res = await infer();
      if (res.status === 403) {
        return (await res.json()) as { error: { code: string } };
      }
      return null;
    }, 5_000);
    expect(blockedGw.error.code).toBe("member_suspended");

    const unsuspendRes = await sendHttp(
      f.adminOrigin,
      "PATCH",
      `/admin/v1/orgs/${teamOrgId}/members/${f.memberOneId}`,
      f.adminCookie,
      { suspended: false },
    );
    expect(
      (await expectJson<{ member: { suspended: boolean } }>(unsuspendRes, 200)).member.suspended,
    ).toBe(false);

    const restoredGw = await waitFor(async () => {
      const res = await infer();
      return res.status === 200 ? res.status : null;
    }, 5_000);
    expect(restoredGw).toBe(200);

    await waitFor(async () => {
      const [row] = await f.db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt
        FROM public.usage_charges
        WHERE organization_id = ${teamOrgId}::uuid AND member_user_id = ${f.memberOneId}::uuid
      `;
      return Number(row?.cnt ?? "0") >= 2 ? true : null;
    }, 5_000);

    const clientUsage = await expectJson<{
      items: { user_id: string | null; request_count: string; net_cost_atoms: string }[];
    }>(
      await sendHttp(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${teamOrgId}/usage/by-member`,
        f.ownerCookie,
      ),
      200,
    );
    const m1ClientRow = clientUsage.items.find((item) => item.user_id === f.memberOneId);
    expect(m1ClientRow).toBeDefined();
    expect(Number(m1ClientRow!.request_count)).toBeGreaterThanOrEqual(2);
    expect(BigInt(m1ClientRow!.net_cost_atoms)).toBeGreaterThan(0n);

    const adminUsage = await expectJson<{
      items: { user_id: string | null; request_count: string }[];
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/orgs/${teamOrgId}/usage/by-member`,
        f.adminCookie,
      ),
      200,
    );
    expect(adminUsage.items.find((item) => item.user_id === f.memberOneId)?.request_count).toBe(
      m1ClientRow!.request_count,
    );

    const adminMembers = await expectJson<{
      items: { user_id: string; allocation_id: string | null; allocated_atoms: string | null }[];
    }>(
      await sendHttp(f.adminOrigin, "GET", `/admin/v1/orgs/${teamOrgId}/members`, f.adminCookie),
      200,
    );
    const m1AdminRow = adminMembers.items.find((item) => item.user_id === f.memberOneId);
    expect(m1AdminRow?.allocation_id).not.toBeNull();
    expect(m1AdminRow?.allocated_atoms).toBe("10000000000");

    const adminAllocs = await expectJson<{
      budget_summary: { total_allocated_atoms: string; overallocated: boolean };
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/orgs/${teamOrgId}/allocations`,
        f.adminCookie,
      ),
      200,
    );
    expect(adminAllocs.budget_summary.total_allocated_atoms).toBe("10000000000");
    expect(adminAllocs.budget_summary.overallocated).toBe(false);

    const adminInvoicesRes = await sendHttp(
      f.adminOrigin,
      "GET",
      `/admin/v1/invoices?organization_id=${teamOrgId}`,
      f.adminCookie,
    );
    expect((await expectJson<{ items: unknown[] }>(adminInvoicesRes, 200)).items).toBeArray();

    const removeRes = await sendHttp(
      f.clientOrigin,
      "DELETE",
      `/api/v1/orgs/${teamOrgId}/members/${f.memberOneId}`,
      f.ownerCookie,
    );
    expect(removeRes.status).toBe(200);

    const [allocRow] = await f.db<{ revoked_at: string | null }[]>`
      SELECT revoked_at::text
      FROM public.enterprise_member_allocations
      WHERE organization_id = ${teamOrgId}::uuid AND user_id = ${f.memberOneId}::uuid
      ORDER BY created_at DESC
      LIMIT 1
    `;
    expect(allocRow?.revoked_at).not.toBeNull();

    const postRemoveMemberState = await f.quotaGuard.inspectMemberAllocation(
      teamOrgId,
      f.memberOneId,
    );
    expect(postRemoveMemberState?.revoked).toBe(true);

    const postRemoveReserve = await f.quotaGuard.reserve({
      requestId: "req-after-member-removed",
      organizationId: teamOrgId,
      memberUserId: f.memberOneId,
      maxEstAtoms: 1_000_000n,
      minBalanceAtoms: 0n,
      orgMaxConcurrency: 100,
      nowMs: Date.now(),
    });
    expect(postRemoveReserve.status).toBe("REJECT");
    if (postRemoveReserve.status === "REJECT") {
      expect(postRemoveReserve.reason).toBe("MEMBER_ALLOCATION_EXCEEDED");
    }

    const conservation = await auditBillingConservation(f.db);
    expect(conservation.violations).toEqual([]);
  });
});
