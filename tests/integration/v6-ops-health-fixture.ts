import { expect } from "bun:test";
import {
  activateOrResetSubscription,
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  grantCredit,
  settleChargeBatch,
  type QuotaGuard,
} from "@gateway/billing";
import { createDbPool, fastUuidV7 } from "@gateway/db";
import { parseEncryptionKeyring } from "@gateway/runtime";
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
import { expectJson, extractCookie, sendReq } from "./v6-console-test-harness.ts";
import { seedModelPriceVersions, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

export const ENCRYPTION_KEYS_RAW =
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const KEY_PEPPER = "v6-t72-ops-pepper";
export const REDIS_PREFIX = "stg_t72";
export const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);

export type ReqMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export function reqWithMethod(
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

const DISCOVER_MODELS = Array.from({ length: 15 }, (_, i) => ({
  id: i < 3 ? `existing-model-${i + 1}` : `new-model-${i - 2}`,
  owned_by: "mock-vendor",
  context_window: 128_000,
  max_output_tokens: 8_192,
}));

export async function createOpsHealthFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-t72-",
    pgUser: "v6_t72_pg",
    dbName: "stg_v6_t72",
  });
  const db: SQL = infra.db;
  const workerDb: SQL = createDbPool(infra.databaseUrl, "worker");
  const quotaGuard: QuotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: REDIS_PREFIX,
    defaultGwId: "gw-t72",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const channelHits = new Map<string, number>();
  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const auth = req.headers.get("authorization") ?? "";
      if (url.pathname.endsWith("/user/balance")) {
        if (auth !== "Bearer sk-deepseek-valid") {
          return Response.json({ error: { message: "Unauthorized" } }, { status: 401 });
        }
        return Response.json({
          is_available: true,
          balance_infos: [
            {
              currency: "CNY",
              total_balance: "88.50",
              granted_balance: "8.50",
              topped_up_balance: "80.00",
            },
          ],
        });
      }
      if (url.pathname.endsWith("/v1/models")) {
        if (auth === "Bearer sk-bad-key") {
          return Response.json({ error: { message: "Invalid API key" } }, { status: 401 });
        }
        return Response.json({ object: "list", data: DISCOVER_MODELS });
      }
      if (url.pathname.endsWith("/chat/completions")) {
        const tag = url.pathname.startsWith("/ch-a/")
          ? "ch-a"
          : url.pathname.startsWith("/ch-b/")
            ? "ch-b"
            : "other";
        channelHits.set(tag, (channelHits.get(tag) ?? 0) + 1);
        const body = (await req.json().catch(() => ({}))) as { model?: string };
        return Response.json({
          id: `chatcmpl-${tag}-${crypto.randomUUID().slice(0, 8)}`,
          object: "chat.completion",
          created: 1700000000,
          model: body.model ?? "deepseek/deepseek-v3",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `ok from ${tag}` },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  const upstreamOrigin = `http://127.0.0.1:${upstreamServer.port}`;

  const gateway: GatewayInstance = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: REDIS_PREFIX,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
      SNAPSHOT_REFRESH_MS: "60000",
      INFERENCE_LOG_MODE: "full",
      ADAPTIVE_LOW_FLUSH_MS: "1",
      ADAPTIVE_HIGH_FLUSH_MS: "2",
    }),
  });
  await gateway.start();
  const gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  const gatewayOrigin = `http://127.0.0.1:${gatewayServer.port}`;

  const holders = [
    Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
    Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
    Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
  ];
  const cPort = holders[0]!.port!;
  const aPort = holders[1]!.port!;
  const sPort = holders[2]!.port!;
  await Promise.all(holders.map((h) => h.stop(true)));
  const clientOrigin = `http://127.0.0.1:${cPort}`;
  const adminOrigin = `http://127.0.0.1:${aPort}`;
  const strictAdminOrigin = `http://127.0.0.1:${sPort}`;

  const consoleApps: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: REDIS_PREFIX,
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
    port: cPort,
    fetch: consoleApps.clientApp.fetch,
  });
  const adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: aPort,
    fetch: consoleApps.adminApp.fetch,
  });

  const strictConsoleApps: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: REDIS_PREFIX,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "0",
      CLIENT_ORIGIN: clientOrigin,
      ADMIN_ORIGIN: strictAdminOrigin,
      GATEWAY_BASE_URL: gatewayOrigin,
    }),
  });
  await strictConsoleApps.start();
  const strictAdminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: sPort,
    fetch: strictConsoleApps.adminApp.fetch,
  });

  const bootRes = await sendReq(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "ops-admin@example.com",
    admin_password: "OpsAdminPassword123!",
    admin_name: "Ops Admin",
    channel_name: "ch-a",
    provider_preset: "openai",
    base_url: `${upstreamOrigin}/ch-a`,
    api_key: "sk-valid-ch-a",
    models: [
      {
        public_id: "deepseek/deepseek-v3",
        upstream_model_id: "deepseek-v3",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "2", output: "4" },
      },
    ],
    create_demo_api_key: false,
  });
  const boot = await expectJson<{
    channel: { id: string };
    channel_key: { id: string };
    models: { id: string }[];
  }>(bootRes, 201);
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const channelAId = boot.channel.id;
  const channelAKeyId = boot.channel_key.id;
  const chatModelId = boot.models[0]!.id;

  const adminReq = (method: ReqMethod, path: string, body?: unknown) =>
    reqWithMethod(adminOrigin, method, path, adminCookie, body);

  const strictLoginRes = await sendReq(
    strictAdminOrigin,
    "POST",
    "/admin/v1/auth/login",
    undefined,
    {
      email: "ops-admin@example.com",
      password: "OpsAdminPassword123!",
    },
  );
  expect(strictLoginRes.status).toBe(200);
  const strictAdminCookie = extractCookie(strictLoginRes, "stg_admin_session");

  await expectJson(
    await adminReq("PATCH", `/admin/v1/channels/${channelAId}`, {
      priority: 200,
      routing_policy: { zdr: true, region: "us-east", tags: ["primary"] },
    }),
    200,
  );

  const chB = await expectJson<{ channel: { id: string } }>(
    await adminReq("POST", "/admin/v1/channels", {
      name: "ch-b",
      provider_preset: "openai",
      base_url: `${upstreamOrigin}/ch-b`,
      priority: 100,
      weight: 100,
      routing_policy: { zdr: false, region: "eu-west", tags: ["backup"] },
    }),
    201,
  );
  const channelBId = chB.channel.id;
  await expectJson(
    await adminReq("POST", `/admin/v1/channels/${channelBId}/keys`, {
      label: "ch-b-key",
      secret: "sk-valid-ch-b",
    }),
    201,
  );
  await expectJson(
    await adminReq("POST", "/admin/v1/routes", {
      model_id: chatModelId,
      channel_id: channelBId,
      upstream_model_id: "deepseek-v3",
      operations: ["chat"],
      priority: 100,
      weight: 100,
      fallback_subsidy_policy: {
        enabled: true,
        max_subsidy_per_request_atoms: "100000000",
        max_subsidy_per_hour_atoms: "500000000",
      },
    }),
    201,
  );

  const dsCh = await expectJson<{ channel: { id: string } }>(
    await adminReq("POST", "/admin/v1/channels", {
      name: "deepseek-cn",
      provider_preset: "deepseek",
      base_url: upstreamOrigin,
      soft_budget_currency: "CNY",
    }),
    201,
  );
  const deepseekChId = dsCh.channel.id;
  await expectJson(
    await adminReq("POST", `/admin/v1/channels/${deepseekChId}/keys`, {
      label: "ds-key",
      secret: "sk-deepseek-valid",
    }),
    201,
  );

  const vidModel = await expectJson<{ model: { id: string } }>(
    await adminReq("POST", "/admin/v1/models", {
      public_id: "sora-2",
      display_name: "Sora 2",
      provider_family: "openai",
      capabilities: ["videos"],
      allowed_operations: ["videos"],
    }),
    201,
  );
  const videoModelId = vidModel.model.id;
  await seedModelPriceVersions(db, {
    modelId: videoModelId,
    supplierRatesUsd: { input: "1", output: "2" },
    customerRatesUsd: { input: "2", output: "4" },
  });

  const regA = await sendReq(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "dev-a@example.com",
    password: "DevPassword123!",
    name: "Dev A",
    settlement_currency: "USD",
  });
  expect(regA.status).toBe(201);
  const clientCookieA = extractCookie(regA, "stg_client_session");
  const orgsA = await expectJson<{ items: { id: string }[] }>(
    await sendReq(clientOrigin, "GET", "/api/v1/orgs", clientCookieA),
    200,
  );
  const orgAId = orgsA.items[0]!.id;
  await db`UPDATE public.organizations SET name = '=SUM(A1:A2)' WHERE id = ${orgAId}::uuid`;
  await creditTopup(db, quotaGuard, {
    organizationId: orgAId,
    cashAtoms: 50_000_000_000n,
    idempotencyKey: `topup-${orgAId}`,
  });
  const keyA = await expectJson<{ api_key: { id: string }; secret_key: string }>(
    await sendReq(clientOrigin, "POST", `/api/v1/orgs/${orgAId}/api-keys`, clientCookieA, {
      name: "prod-key-a",
    }),
    201,
  );

  const regB = await sendReq(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "dev-b@example.com",
    password: "DevPassword123!",
    name: "Dev B",
    settlement_currency: "USD",
  });
  expect(regB.status).toBe(201);
  const clientCookieB = extractCookie(regB, "stg_client_session");
  const orgsB = await expectJson<{ items: { id: string }[] }>(
    await sendReq(clientOrigin, "GET", "/api/v1/orgs", clientCookieB),
    200,
  );
  const orgBId = orgsB.items[0]!.id;

  await gateway.deps.snapshotStore.reload();

  return {
    db,
    workerDb,
    quotaGuard,
    gateway,
    consoleApps,
    upstreamOrigin,
    gatewayOrigin,
    clientOrigin,
    adminOrigin,
    strictAdminOrigin,
    adminCookie,
    strictAdminCookie,
    clientCookieA,
    clientCookieB,
    orgAId,
    orgBId,
    orgAKeyId: keyA.api_key.id,
    orgARawKey: keyA.secret_key,
    channelAId,
    channelAKeyId,
    channelBId,
    deepseekChId,
    videoModelId,
    channelHits,
    adminReq,
    async seedManualReviewVideoTask(tag: string) {
      const orgId = fastUuidV7();
      const planId = fastUuidV7();
      await db`
        INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code)
        VALUES (${orgId}::uuid, ${`v46-${tag}`}, ${`V46 ${tag}`}, 'USD', ${`REFV46${tag.toUpperCase()}`})
      `;
      await db`INSERT INTO public.wallets (organization_id, currency) VALUES (${orgId}::uuid, 'USD')`;
      await db`
        INSERT INTO public.plans (id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms, reset_interval)
        VALUES (${planId}::uuid, ${`plan-v46-${tag}`}, 'V46 Plan', 'USD', 'MONTHLY', 1000, 'USD', 500000000, 'MONTHLY')
      `;
      await activateOrResetSubscription(db, quotaGuard, {
        organizationId: orgId,
        planId,
        allowanceAtoms: 500_000_000n,
        periodStart: new Date(Date.now() - 3_600_000).toISOString(),
        periodEnd: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        nextAllowanceResetAt: new Date(Date.now() + 86_400_000 * 30).toISOString(),
        idempotencyKey: `sub-v46-${tag}`,
      });
      await grantCredit(db, quotaGuard, {
        organizationId: orgId,
        source: "ADMIN_GRANT",
        amountAtoms: 300_000_000n,
        idempotencyKey: `grant-v46-${tag}`,
      });
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: 400_000_000n,
        idempotencyKey: `cash-v46-${tag}`,
      });
      const reqId = fastUuidV7();
      const settled = await settleChargeBatch(db, [
        {
          requestId: reqId,
          organizationId: orgId,
          modelId: videoModelId,
          channelId: channelAId,
          channelKeyId: channelAKeyId,
          operation: "videos",
          status: "SETTLED",
          customerCurrency: "USD",
          customerCostAtoms: 1_200_000_000n,
          supplierCostUsdAtoms: 800_000_000n,
        },
      ]);
      const snap = settled.orgSnapshots.get(orgId);
      if (snap) await quotaGuard.syncBalance(snap);
      const chargeId = settled.items[0]!.chargeId!;
      const taskId = fastUuidV7();
      await db`
        INSERT INTO public.async_tasks (
          id, request_id, charge_id, organization_id, channel_id, channel_key_id,
          model_public_id, operation, upstream_task_id, status, failure_category,
          refund_eligibility, completed_at
        )
        VALUES (
          ${taskId}::uuid, ${reqId}::uuid, ${chargeId}::uuid, ${orgId}::uuid,
          ${channelAId}::uuid, ${channelAKeyId}::uuid, 'sora-2', 'videos',
          ${`up-vid-${tag}`}, 'FAILED', 'UNKNOWN', 'MANUAL_REVIEW', now()
        )
      `;
      return { orgId, chargeId, taskId };
    },
    async assertConserved() {
      const report = await auditBillingConservation(db, quotaGuard);
      expect(report.violations).toEqual([]);
      expect(report.ok).toBe(true);
    },
    async stop() {
      await Promise.allSettled([
        clientServer.stop(true),
        adminServer.stop(true),
        strictAdminServer.stop(true),
        gatewayServer.stop(true),
        upstreamServer.stop(true),
      ]);
      await consoleApps.close().catch(() => undefined);
      await strictConsoleApps.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
      await quotaGuard.close().catch(() => undefined);
      await workerDb.close({ timeout: 2 }).catch(() => undefined);
      await infra.stop().catch(() => undefined);
    },
  };
}
