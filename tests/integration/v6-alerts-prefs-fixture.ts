import { createRedisQuotaGuard, type QuotaGuard } from "@gateway/billing";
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
import { seedModelPriceVersions, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-alerts-prefs-monitor-pepper";
export const ALERT_SIGNING_SECRET = "v6-test-alert-hmac-secret";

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

export interface RecordedWebhook {
  rawBody: string;
  signature: string | null;
  parsed: Record<string, unknown>;
}

export interface AlertsPrefsMonitorFixture {
  db: SQL;
  quotaGuard: QuotaGuard;
  gateway: GatewayInstance;
  gatewayOrigin: string;
  strictClientOrigin: string;
  devClientOrigin: string;
  adminOrigin: string;
  adminCookie: string;
  ownerCookie: string;
  ownerEmail: string;
  ownerPassword: string;
  orgId: string;
  orgApiKeyId: string;
  orgRawKey: string;
  chAHits: () => number;
  chBHits: () => number;
  resetChannelHits: () => void;
  webhookUrl: string;
  setWebhookStatus: (status: number) => void;
  receivedWebhooks: RecordedWebhook[];
  stop: () => Promise<void>;
}

export async function createAlertsPrefsMonitorFixture(): Promise<AlertsPrefsMonitorFixture> {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-alerts-",
    pgUser: "stg_alerts",
    dbName: "stg_alerts",
  });
  const db = infra.db;
  const redisPrefix = "stg_v6_alerts";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: "gw-alerts-1",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let chAHitCount = 0;
  let chBHitCount = 0;
  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/ch-a/")) chAHitCount += 1;
      else if (url.pathname.startsWith("/ch-b/")) chBHitCount += 1;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return Response.json({
        id: `chatcmpl-pref-${chAHitCount + chBHitCount}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "pref-dual",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      });
    },
  });

  let webhookStatus = 200;
  const receivedWebhooks: RecordedWebhook[] = [];
  const webhookServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const rawBody = await req.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      receivedWebhooks.push({
        rawBody,
        signature: req.headers.get("x-stg-alert-signature"),
        parsed,
      });
      return new Response(webhookStatus >= 200 && webhookStatus < 300 ? "ok" : "err", {
        status: webhookStatus,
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

  const reservePort = async () => {
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = holder.port!;
    await holder.stop(true);
    return port;
  };
  const [strictClientPort, devClientPort, adminPort] = await Promise.all([
    reservePort(),
    reservePort(),
    reservePort(),
  ]);
  const strictClientOrigin = `http://127.0.0.1:${strictClientPort}`;
  const devClientOrigin = `http://127.0.0.1:${devClientPort}`;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;

  const strictConsole: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALERT_SIGNING_SECRET,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      CLIENT_ORIGIN: strictClientOrigin,
      ADMIN_ORIGIN: adminOrigin,
      GATEWAY_BASE_URL: gatewayOrigin,
    }),
  });
  await strictConsole.start();

  const devConsole: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALERT_SIGNING_SECRET,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      ALLOW_PRIVATE_ALERT_WEBHOOKS: "1",
      CLIENT_ORIGIN: devClientOrigin,
      ADMIN_ORIGIN: adminOrigin,
      GATEWAY_BASE_URL: gatewayOrigin,
    }),
  });
  await devConsole.start();

  const strictClientServer = Bun.serve({
    hostname: "127.0.0.1",
    port: strictClientPort,
    fetch: strictConsole.clientApp.fetch,
  });
  const devClientServer = Bun.serve({
    hostname: "127.0.0.1",
    port: devClientPort,
    fetch: devConsole.clientApp.fetch,
  });
  const adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: strictConsole.adminApp.fetch,
  });

  const bootRes = await sendHttp(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "ops-admin@example.com",
    admin_password: "OpsAdminPassword123!",
    admin_name: "Ops Admin",
    channel_name: "ch-a",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamServer.port}/ch-a`,
    api_key: "sk-ch-a",
    models: [
      {
        public_id: "pref-dual",
        upstream_model_id: "pref-dual",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "1", output: "2" },
      },
    ],
    create_demo_api_key: false,
  });
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const bootData = (await bootRes.json()) as { channel: { id: string } };
  const chAId = bootData.channel.id;

  const chBRes = await expectJson<{ channel: { id: string } }>(
    await sendHttp(adminOrigin, "POST", "/admin/v1/channels", adminCookie, {
      name: "ch-b",
      provider_preset: "openai",
      base_url: `http://127.0.0.1:${upstreamServer.port}/ch-b`,
      priority: 20,
      weight: 100,
      cost_multiplier_bps: 15_000,
      routing_policy: { zdr: true },
    }),
    201,
  );
  const chBId = chBRes.channel.id;
  await expectJson(
    await sendHttp(adminOrigin, "POST", `/admin/v1/channels/${chBId}/keys`, adminCookie, {
      label: "ch-b-key",
      secret: "sk-ch-b",
    }),
    201,
  );

  const [dualModel] = await db<{ id: string }[]>`
    SELECT id FROM public.models WHERE public_id = 'pref-dual'
  `;
  await expectJson(
    await sendHttp(adminOrigin, "POST", "/admin/v1/routes", adminCookie, {
      model_id: dualModel!.id,
      channel_id: chBId,
      upstream_model_id: "pref-dual",
      priority: 20,
    }),
    201,
  );

  const nonZdrModel = await expectJson<{ model: { id: string } }>(
    await sendHttp(adminOrigin, "POST", "/admin/v1/models", adminCookie, {
      public_id: "pref-non-zdr-only",
      display_name: "Non ZDR Only",
      provider_family: "openai",
      capabilities: ["chat"],
      allowed_operations: ["chat"],
    }),
    201,
  );
  await seedModelPriceVersions(db, {
    modelId: nonZdrModel.model.id,
    supplierRatesUsd: { input: "1", output: "2" },
    customerRatesUsd: { input: "1", output: "2" },
  });
  await expectJson(
    await sendHttp(adminOrigin, "POST", "/admin/v1/routes", adminCookie, {
      model_id: nonZdrModel.model.id,
      channel_id: chAId,
      upstream_model_id: "pref-non-zdr-only",
      priority: 10,
    }),
    201,
  );

  const ownerEmail = "v8-owner@example.com";
  const ownerPassword = "InitialPassword123!";
  const regRes = await sendHttp(strictClientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: ownerEmail,
    password: ownerPassword,
    name: "V8 Owner",
    settlement_currency: "CNY",
  });
  const ownerCookie = extractCookie(regRes, "stg_client_session");
  const regData = await expectJson<{ organization: { id: string } }>(regRes, 201);
  const orgId = regData.organization.id;

  await expectJson(
    await sendHttp(adminOrigin, "POST", `/admin/v1/orgs/${orgId}/wallet/adjust`, adminCookie, {
      cash_delta_atoms: "10000000000",
      reason: "V8 initial CNY 10.00 balance",
      idempotency_key: "v8-init-balance-10cny",
    }),
    200,
  );

  const keyRes = await expectJson<{ api_key: { id: string }; secret_key: string }>(
    await sendHttp(strictClientOrigin, "POST", `/api/v1/orgs/${orgId}/api-keys`, ownerCookie, {
      name: "V74 Key",
      rpm_limit: 5000,
      max_concurrency: 200,
    }),
    201,
  );
  await gateway.deps.snapshotStore.reload();

  return {
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    strictClientOrigin,
    devClientOrigin,
    adminOrigin,
    adminCookie,
    ownerCookie,
    ownerEmail,
    ownerPassword,
    orgId,
    orgApiKeyId: keyRes.api_key.id,
    orgRawKey: keyRes.secret_key,
    chAHits: () => chAHitCount,
    chBHits: () => chBHitCount,
    resetChannelHits: () => {
      chAHitCount = 0;
      chBHitCount = 0;
    },
    webhookUrl: `http://127.0.0.1:${webhookServer.port}/hook`,
    setWebhookStatus: (status: number) => {
      webhookStatus = status;
    },
    receivedWebhooks,
    async stop() {
      await Promise.allSettled([
        strictClientServer.stop(true),
        devClientServer.stop(true),
        adminServer.stop(true),
        gatewayServer.stop(true),
        upstreamServer.stop(true),
        webhookServer.stop(true),
      ]);
      await strictConsole.close().catch(() => undefined);
      await devConsole.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
      await quotaGuard.close().catch(() => undefined);
      await infra.stop().catch(() => undefined);
    },
  };
}
