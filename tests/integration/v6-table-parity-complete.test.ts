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
import { runAlertsAndMailJob, type MailMessage } from "../../apps/worker/src/index.ts";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-table-parity-pepper";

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
  teamOrgId: string;
  modelPublicId: string;
  stop: () => Promise<void>;
}

let f!: Fixture;

beforeAll(async () => {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-table-parity-",
    pgUser: "stg_tbl_parity",
    dbName: "stg_tbl_parity",
  });
  const db = infra.db;
  const redisPrefix = "stg_v6_tbl_parity";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: "gw-tbl-parity-1",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let hits = 0;
  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      hits += 1;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return Response.json({
        id: `chatcmpl-tbl-${hits}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "tbl-chat",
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

  const modelPublicId = "tbl-chat";
  const bootRes = await sendHttp(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "tbl-admin@example.com",
    admin_password: "TblAdminPassword123!",
    admin_name: "Tbl Admin",
    channel_name: "tbl-upstream",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamServer.port}`,
    api_key: "sk-tbl-upstream",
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
  await expectJson(
    await sendHttp(adminOrigin, "PATCH", "/admin/v1/settings", adminCookie, {
      enterprise_onboarding_mode: "AUTO",
    }),
    200,
  );
  await gateway.deps.snapshotStore.reload();

  const regOwner = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "tbl-owner@example.com",
    password: "OwnerPassword123!",
    name: "Tbl Owner",
    settlement_currency: "USD",
  });
  const ownerCookie = extractCookie(regOwner, "stg_client_session");
  const ownerData = await expectJson<{ user: { id: string } }>(regOwner, 201);

  const teamRes = await sendHttp(clientOrigin, "POST", "/api/v1/orgs", ownerCookie, {
    name: "Table Parity Corp",
    settlement_currency: "USD",
  });
  const teamOrgId = (await expectJson<{ organization: { id: string } }>(teamRes, 201)).organization
    .id;

  await expectJson(
    await sendHttp(adminOrigin, "POST", `/admin/v1/orgs/${teamOrgId}/wallet/adjust`, adminCookie, {
      cash_delta_atoms: "50000000000",
      reason: "Initial USD 50",
      idempotency_key: "tbl-init-50usd",
    }),
    200,
  );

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
    teamOrgId,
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

describe("v6 complete 45-table UI & API parity", () => {
  test("PASSWORD_RESET enqueues mail_jobs, worker delivers & scrubs token, confirm resets password & revokes sessions", async () => {
    const regReset = await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/register", undefined, {
      email: "reset-user@example.com",
      password: "OldPassword123!",
      name: "Reset User",
    });
    const oldCookie = extractCookie(regReset, "stg_client_session");
    await expectJson(regReset, 201);

    const unknownRes = await sendHttp(
      f.clientOrigin,
      "POST",
      "/api/v1/auth/password-reset/request",
      undefined,
      { email: "nonexistent@example.com" },
    );
    expect(unknownRes.status).toBe(202);

    const knownRes = await sendHttp(
      f.clientOrigin,
      "POST",
      "/api/v1/auth/password-reset/request",
      undefined,
      { email: "reset-user@example.com" },
    );
    expect(knownRes.status).toBe(202);

    const adminMails = await expectJson<{
      items: { template: string; recipient_email: string; payload: Record<string, unknown> }[];
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        "/admin/v1/mail-jobs?template=PASSWORD_RESET",
        f.adminCookie,
      ),
      200,
    );
    const resetMailAdmin = adminMails.items.find(
      (item) => item.recipient_email === "reset-user@example.com",
    );
    expect(resetMailAdmin).toBeDefined();
    expect(resetMailAdmin!.payload.reset_token).toBe("[redacted]");
    expect(resetMailAdmin!.payload.reset_url).toBe("[redacted]");
    expect(resetMailAdmin!.payload.token_hash).toBe("[redacted]");

    const sentMessages: MailMessage[] = [];
    const jobRes = await runAlertsAndMailJob(f.db, {
      mailSender: async (msg) => {
        sentMessages.push(msg);
      },
    });
    expect(jobRes.mailJobsSent).toBeGreaterThanOrEqual(1);
    const delivered = sentMessages.find((m) => m.to === "reset-user@example.com");
    expect(delivered).toBeDefined();
    const rawToken = String(delivered!.payload.reset_token ?? "");
    expect(rawToken.length).toBeGreaterThanOrEqual(32);

    const [scrubbedRow] = await f.db<{ payload: Record<string, unknown> | string }[]>`
      SELECT payload FROM public.mail_jobs
      WHERE template = 'PASSWORD_RESET' AND recipient_email = 'reset-user@example.com'
      ORDER BY created_at DESC LIMIT 1
    `;
    const scrubbedPayload =
      typeof scrubbedRow?.payload === "string"
        ? (JSON.parse(scrubbedRow.payload) as Record<string, unknown>)
        : (scrubbedRow?.payload ?? {});
    expect(scrubbedPayload.reset_token).toBeUndefined();
    expect(scrubbedPayload.reset_url).toBeUndefined();

    const confirmRes = await sendHttp(
      f.clientOrigin,
      "POST",
      "/api/v1/auth/password-reset/confirm",
      undefined,
      { token: rawToken, new_password: "NewStrongPassword456!" },
    );
    expect((await expectJson<{ reset: boolean }>(confirmRes, 200)).reset).toBe(true);

    const replayRes = await sendHttp(
      f.clientOrigin,
      "POST",
      "/api/v1/auth/password-reset/confirm",
      undefined,
      { token: rawToken, new_password: "AnotherPassword789!" },
    );
    expect(replayRes.status).toBe(400);

    const oldSessionMe = await sendHttp(f.clientOrigin, "GET", "/api/v1/auth/me", oldCookie);
    expect(oldSessionMe.status).toBe(401);

    const oldPwdLogin = await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/login", undefined, {
      email: "reset-user@example.com",
      password: "OldPassword123!",
    });
    expect(oldPwdLogin.status).toBe(401);

    const newPwdLogin = await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/login", undefined, {
      email: "reset-user@example.com",
      password: "NewStrongPassword456!",
    });
    expect(newPwdLogin.status).toBe(200);
  });

  test("OAuth unlink blocks removing last login method for passwordless user and allows unlink when backup exists", async () => {
    const regUser = await sendHttp(f.clientOrigin, "POST", "/api/v1/auth/register", undefined, {
      email: "oauth-unlink@example.com",
      password: "InitialPassword123!",
      name: "OAuth User",
    });
    const cookie = extractCookie(regUser, "stg_client_session");
    const userId = (await expectJson<{ user: { id: string } }>(regUser, 201)).user.id;

    const [gh] = await f.db<{ id: string }[]>`
      INSERT INTO public.oauth_accounts (user_id, provider, provider_account_id, email)
      VALUES (${userId}::uuid, 'github', 'gh-acct-1', 'oauth-unlink@example.com')
      RETURNING id
    `;
    const [gg] = await f.db<{ id: string }[]>`
      INSERT INTO public.oauth_accounts (user_id, provider, provider_account_id, email)
      VALUES (${userId}::uuid, 'google', 'gg-acct-1', 'oauth-unlink@example.com')
      RETURNING id
    `;
    await f.db`UPDATE public.users SET password_hash = NULL WHERE id = ${userId}::uuid`;

    const meBefore = await expectJson<{ has_password: boolean; oauth_accounts: { id: string }[] }>(
      await sendHttp(f.clientOrigin, "GET", "/api/v1/auth/me", cookie),
      200,
    );
    expect(meBefore.has_password).toBe(false);
    expect(meBefore.oauth_accounts).toHaveLength(2);

    const firstUnlink = await sendHttp(
      f.clientOrigin,
      "DELETE",
      `/api/v1/auth/oauth/${gh!.id}`,
      cookie,
    );
    expect((await expectJson<{ unlinked: boolean }>(firstUnlink, 200)).unlinked).toBe(true);

    const lastUnlink = await sendHttp(
      f.clientOrigin,
      "DELETE",
      `/api/v1/auth/oauth/${gg!.id}`,
      cookie,
    );
    const blocked = await expectJson<{ error: { code: string } }>(lastUnlink, 409);
    expect(blocked.error.code).toBe("cannot_unlink_last_login_method");
  });

  test("api_key_spend_buckets current_spend_atoms is surfaced in both Client & Admin API key listings", async () => {
    const keyRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${f.teamOrgId}/api-keys`,
      f.ownerCookie,
      {
        name: "spend-tracked-key",
        spend_limit_atoms: "10000000000",
        spend_limit_window: "DAILY",
      },
    );
    const created = await expectJson<{ api_key: { id: string }; secret_key: string }>(keyRes, 201);

    const gwRes = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${created.secret_key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: f.modelPublicId,
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    expect(gwRes.status).toBe(200);

    await waitFor(async () => {
      const [row] = await f.db<{ spent_atoms: string }[]>`
        SELECT spent_atoms::text
        FROM public.api_key_spend_buckets
        WHERE api_key_id = ${created.api_key.id}::uuid
        LIMIT 1
      `;
      return row && BigInt(row.spent_atoms) > 0n ? row.spent_atoms : null;
    }, 5_000);

    const clientList = await expectJson<{
      items: {
        id: string;
        current_spend_atoms?: string;
        current_spend_window_key?: string | null;
      }[];
    }>(
      await sendHttp(f.clientOrigin, "GET", `/api/v1/orgs/${f.teamOrgId}/api-keys`, f.ownerCookie),
      200,
    );
    const clientKey = clientList.items.find((k) => k.id === created.api_key.id);
    expect(BigInt(clientKey?.current_spend_atoms ?? "0")).toBeGreaterThan(0n);
    expect(clientKey?.current_spend_window_key).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const adminList = await expectJson<{
      items: {
        id: string;
        current_spend_atoms?: string;
        current_spend_window_key?: string | null;
      }[];
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/api-keys?organization_id=${f.teamOrgId}`,
        f.adminCookie,
      ),
      200,
    );
    const adminKey = adminList.items.find((k) => k.id === created.api_key.id);
    expect(adminKey?.current_spend_atoms).toBe(clientKey?.current_spend_atoms);
    expect(adminKey?.current_spend_window_key).toBe(clientKey?.current_spend_window_key);
  });

  test("redeem_code_claims, usage_charges_archived_months, admin org invitations & org alerts APIs work end-to-end", async () => {
    const codeCreated = await expectJson<{
      code: string;
      redeem_code: { id: string };
    }>(
      await sendHttp(f.adminOrigin, "POST", "/admin/v1/redeem-codes", f.adminCookie, {
        currency: "USD",
        grant_atoms: "5000000000",
        max_uses: 5,
      }),
      201,
    );

    const claimedRes = await sendHttp(
      f.clientOrigin,
      "POST",
      `/api/v1/orgs/${f.teamOrgId}/redeem`,
      f.ownerCookie,
      { code: codeCreated.code },
    );
    expect(claimedRes.status).toBe(200);

    const claims = await expectJson<{
      items: { organization_id: string; organization_name: string; grant_atoms: string }[];
    }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/redeem-codes/${codeCreated.redeem_code.id}/claims`,
        f.adminCookie,
      ),
      200,
    );
    expect(claims.items).toHaveLength(1);
    expect(claims.items[0]!.organization_id).toBe(f.teamOrgId);
    expect(claims.items[0]!.organization_name).toBe("Table Parity Corp");
    expect(claims.items[0]!.grant_atoms).toBe("5000000000");

    const digest = "a".repeat(64);
    await f.db`
      INSERT INTO public.usage_charges_archived_months (
        month_start, currency, month_end, charge_rows,
        total_customer_cost_atoms, total_sub_deducted_atoms,
        total_grant_deducted_atoms, total_cash_deducted_atoms,
        total_refunded_atoms, total_supplier_cost_usd_atoms, manifest_sha256
      )
      VALUES (
        '2025-01-01'::date, 'USD', '2025-02-01T00:00:00Z'::timestamptz, 42,
        1000000000, 0, 200000000, 800000000, 0, 500000000, ${digest}
      )
    `;
    const archives = await expectJson<{
      items: {
        month_start: string;
        currency: string;
        charge_rows: string;
        manifest_sha256: string;
      }[];
    }>(
      await sendHttp(f.adminOrigin, "GET", "/admin/v1/archives/usage-charges", f.adminCookie),
      200,
    );
    const jan = archives.items.find((row) => row.month_start === "2025-01-01");
    expect(jan).toBeDefined();
    expect(jan!.charge_rows).toBe("42");
    expect(jan!.manifest_sha256).toBe(digest);
    await f.db`DELETE FROM public.usage_charges_archived_months WHERE month_start = '2025-01-01'::date`;

    const inv = await expectJson<{ invitation: { id: string } }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${f.teamOrgId}/invitations`,
        f.ownerCookie,
        { email: "pending-admin-view@example.com", role: "MEMBER" },
      ),
      201,
    );
    const adminInvs = await expectJson<{ items: { id: string; email: string }[] }>(
      await sendHttp(
        f.adminOrigin,
        "GET",
        `/admin/v1/orgs/${f.teamOrgId}/invitations`,
        f.adminCookie,
      ),
      200,
    );
    expect(adminInvs.items.some((item) => item.id === inv.invitation.id)).toBe(true);

    const adminRevoke = await sendHttp(
      f.adminOrigin,
      "DELETE",
      `/admin/v1/orgs/${f.teamOrgId}/invitations/${inv.invitation.id}`,
      f.adminCookie,
    );
    expect((await expectJson<{ revoked: boolean }>(adminRevoke, 200)).revoked).toBe(true);

    await expectJson(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.teamOrgId}/alerts`, f.ownerCookie, {
        kind: "LOW_BALANCE",
        threshold_atoms: "1000000000",
        notify_email: "ops@example.com",
        cooldown_seconds: 3600,
      }),
      201,
    );
    const adminAlerts = await expectJson<{
      rules: { kind: string; notify_email: string | null }[];
      deliveries: unknown[];
    }>(
      await sendHttp(f.adminOrigin, "GET", `/admin/v1/orgs/${f.teamOrgId}/alerts`, f.adminCookie),
      200,
    );
    expect(adminAlerts.rules).toHaveLength(1);
    expect(adminAlerts.rules[0]!.kind).toBe("LOW_BALANCE");
    expect(adminAlerts.deliveries).toBeArray();

    const conservation = await auditBillingConservation(f.db);
    expect(conservation.violations).toEqual([]);
  });
});
