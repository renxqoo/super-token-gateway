import { createRedisQuotaGuard, settleChargeBatch, type QuotaGuard } from "@gateway/billing";
import type { PaymentAdapter } from "@gateway/payments";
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
const KEY_PEPPER = "v6-v10-operational-pepper";

export type ReqMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export function sendHttp(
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

function makeDummyAdapter(provider: "stripe" | "epay"): PaymentAdapter {
  return {
    provider,
    ackResponse: { status: 200, contentType: "text/plain", body: "ok" },
    async createCheckout(input) {
      return {
        externalId: `${provider}_${input.orderId}`,
        checkoutUrl: `https://checkout.example.com/${provider}/${input.orderId}`,
      };
    },
    async verifyWebhook() {
      throw new Error("unused");
    },
    async refund() {
      throw new Error("unused");
    },
  };
}

export interface V10Fixture {
  db: SQL;
  quotaGuard: QuotaGuard;
  gateway: GatewayInstance;
  gatewayOrigin: string;
  clientOrigin: string;
  adminOrigin: string;
  adminCookie: string;
  channelId: string;
  channelKeyId: string;
  modelId: string;
  modelPublicId: string;
  routeId: string;
  upstreamCancelEvents: { taskId: string; dbStatusAtCancel: string; dbUserCancelled: boolean }[];
  settleOne: (
    item: Parameters<typeof settleChargeBatch>[1][number],
  ) => Promise<Awaited<ReturnType<typeof settleChargeBatch>>["items"][number]>;
  registerClient: (
    email: string,
    name: string,
    referralCode?: string,
  ) => Promise<{
    cookie: string;
    user: { id: string; email: string; email_verified: boolean };
    organization: { id: string; name: string; slug: string; referral_code: string };
  }>;
  stop: () => Promise<void>;
}

export async function startV10Fixture(): Promise<V10Fixture> {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-v10-ops-",
    pgUser: "stg_v10_ops",
    dbName: "stg_v10_ops",
  });
  const db = infra.db;
  const redisPrefix = "stg_v6_v10_ops";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: "gw-v10-1",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const upstreamCancelEvents: V10Fixture["upstreamCancelEvents"] = [];
  let chatHits = 0;
  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname.endsWith("/cancel")) {
        const taskId = url.pathname.split("/").slice(-2, -1)[0] ?? "";
        const [row] = await db<{ status: string; user_cancelled: boolean }[]>`
          SELECT status, user_cancelled
          FROM public.async_tasks
          WHERE upstream_task_id = ${taskId}
          LIMIT 1
        `;
        upstreamCancelEvents.push({
          taskId,
          dbStatusAtCancel: row?.status ?? "MISSING",
          dbUserCancelled: Boolean(row?.user_cancelled),
        });
        return Response.json({ id: taskId, status: "cancelled" });
      }
      chatHits += 1;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return Response.json({
        id: `chatcmpl-v10-${chatHits}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "v10-chat",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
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
    paymentAdapters: {
      stripe: makeDummyAdapter("stripe"),
      epay: makeDummyAdapter("epay"),
    },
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

  const modelPublicId = "v10-chat";
  const bootRes = await sendHttp(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "v10-admin@example.com",
    admin_password: "V10AdminPassword123!",
    admin_name: "V10 Admin",
    channel_name: "v10-upstream",
    provider_preset: "deepseek",
    base_url: `http://127.0.0.1:${upstreamServer.port}`,
    api_key: "sk-v10-upstream",
    models: [
      {
        public_id: modelPublicId,
        upstream_model_id: modelPublicId,
        display_name: "V10 Chat",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "2", output: "4" },
      },
    ],
    create_demo_api_key: false,
    default_settlement_currency: "USD",
  });
  const booted = await expectJson<{
    channel: { id: string };
    channel_key: { id: string };
    models: { id: string }[];
    routes: { id: string }[];
  }>(bootRes, 201);

  const loginRes = await sendHttp(adminOrigin, "POST", "/admin/v1/auth/login", undefined, {
    email: "v10-admin@example.com",
    password: "V10AdminPassword123!",
  });
  await expectJson(loginRes, 200);
  const adminCookie = extractCookie(loginRes, "stg_admin_session");
  await expectJson(
    await sendHttp(adminOrigin, "PATCH", "/admin/v1/settings", adminCookie, {
      enterprise_onboarding_mode: "AUTO",
    }),
    200,
  );
  await gateway.deps.snapshotStore.reload();

  return {
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    clientOrigin,
    adminOrigin,
    adminCookie,
    channelId: booted.channel.id,
    channelKeyId: booted.channel_key.id,
    modelId: booted.models[0]!.id,
    modelPublicId,
    routeId: booted.routes[0]!.id,
    upstreamCancelEvents,
    async settleOne(item) {
      const res = await settleChargeBatch(db, [item]);
      for (const snap of res.orgSnapshots.values()) {
        await quotaGuard.syncBalance(snap);
      }
      return res.items[0]!;
    },
    async registerClient(email, name, referralCode) {
      const res = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
        email,
        password: "Password123!",
        name,
        settlement_currency: "USD",
        ...(referralCode ? { referral_code: referralCode } : {}),
      });
      const data = await expectJson<{
        user: { id: string; email: string; email_verified: boolean };
        organization: { id: string; name: string; slug: string; referral_code: string };
      }>(res, 201);
      return { cookie: extractCookie(res, "stg_client_session"), ...data };
    },
    async stop() {
      await Promise.allSettled([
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
}
