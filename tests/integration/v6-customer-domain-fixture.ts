import { expect } from "bun:test";
import { auditBillingConservation, createRedisQuotaGuard, type QuotaGuard } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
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
import { findFreePort, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

export const V14_ENC_KEYS = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const V14_KEY_PEPPER = "v6-customer-domain-v14-pepper";

export type ReqMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export function sendHttp(
  origin: string,
  method: ReqMethod,
  path: string,
  cookie?: string | null,
  body?: unknown,
  headers?: Record<string, string>,
) {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method !== "GET" ? { origin, "sec-fetch-site": "same-origin" } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export async function expectErrCode(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  const body = (await res.json()) as { error?: { code?: string } };
  expect(body.error?.code).toBe(code);
  return body;
}

export interface V14Harness {
  db: SQL;
  databaseUrl: string;
  redisUrl: string;
  quotaGuard: QuotaGuard;
  gateway: GatewayInstance;
  gatewayOrigin: string;
  clientOrigin: string;
  adminOrigin: string;
  adminCookie: string;
  adminUserId: string;
  adminOrgId: string;
  channelId: string;
  fixedModelPublicId: string;
  fixedModelId: string;
  registerUser: (
    email: string,
    name: string,
    currency?: "USD" | "CNY" | "POINTS",
    password?: string,
  ) => Promise<{
    userId: string;
    orgId: string;
    cookie: string;
    organization: {
      id: string;
      kind: string;
      is_internal?: boolean;
      settlement_currency: string;
    };
  }>;
  createKey: (
    orgId: string,
    cookie: string,
    name: string,
    extra?: Record<string, unknown>,
  ) => Promise<{ id: string; secretKey: string; memberUserId: string | null }>;
  callFixedChat: (secretKey: string) => Promise<Response>;
  assertCleanConservation: () => Promise<void>;
  stop: () => Promise<void>;
}

async function seedFixedMultiCurrencyModel(
  db: SQL,
  adminOrigin: string,
  adminCookie: string,
  channelId: string,
  publicId: string,
  atomsPerRequest: bigint,
): Promise<string> {
  const modelRes = await expectJson<{ model: { id: string } }>(
    await sendHttp(adminOrigin, "POST", "/admin/v1/models", adminCookie, {
      public_id: publicId,
      display_name: "V14 Fixed 100k Model",
      provider_family: "openai",
      capabilities: ["chat"],
      allowed_operations: ["chat"],
    }),
    201,
  );
  const modelId = modelRes.model.id;
  await expectJson(
    await sendHttp(adminOrigin, "POST", "/admin/v1/routes", adminCookie, {
      model_id: modelId,
      channel_id: channelId,
      upstream_model_id: publicId,
    }),
    201,
  );

  const rates = { requests: { numerator: atomsPerRequest.toString(), denominator: "1" } };
  const ceilings = { requests: "1" };
  for (const currency of ["USD", "CNY", "POINTS"] as const) {
    const digest = new Bun.CryptoHasher("sha256")
      .update(`${modelId}:CUSTOMER:${currency}:${JSON.stringify(rates)}`)
      .digest("hex");
    await db`
      INSERT INTO public.price_versions (
        id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
        version, effective_from, source, source_digest
      )
      VALUES (
        ${fastUuidV7()}::uuid, ${modelId}::uuid, '*', 'CUSTOMER', ${currency},
        'REQUEST_COMPLETION', ${db.json(rates)}, ${db.json(ceilings)}, ${db.json({})},
        1, now() - INTERVAL '1 hour', 'MANUAL', ${digest}
      )
    `;
  }
  const supRates = { requests: { numerator: "40000", denominator: "1" } };
  const supDigest = new Bun.CryptoHasher("sha256")
    .update(`${modelId}:SUPPLIER:USD:${JSON.stringify(supRates)}`)
    .digest("hex");
  await db`
    INSERT INTO public.price_versions (
      id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
      version, effective_from, source, source_digest
    )
    VALUES (
      ${fastUuidV7()}::uuid, ${modelId}::uuid, '*', 'SUPPLIER', 'USD',
      'REQUEST_COMPLETION', ${db.json(supRates)}, ${db.json(ceilings)}, ${db.json({})},
      1, now() - INTERVAL '1 hour', 'MANUAL', ${supDigest}
    )
  `;
  return modelId;
}

export async function startV14Harness(tag: string): Promise<V14Harness> {
  const infra = await startIsolatedPgRedis({
    prefix: `/tmp/stg-v14-${tag}-`,
    pgUser: `stg_v14_${tag}`,
    dbName: `stg_v14_${tag}`,
  });
  const db = infra.db;
  const redisPrefix = `stg_v14_${tag}`;
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: `gw-v14-${tag}`,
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
        id: `chatcmpl-v14-${hits}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "v14-fixed-100k",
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
      ENCRYPTION_KEYS: V14_ENC_KEYS,
      KEY_PEPPER: V14_KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
      ADAPTIVE_LOW_FLUSH_MS: "1",
      ADAPTIVE_HIGH_FLUSH_MS: "2",
    }),
  });
  await gateway.start();
  const gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  const gatewayOrigin = `http://127.0.0.1:${gatewayServer.port}`;

  const [clientPort, adminPort] = await Promise.all([findFreePort(), findFreePort()]);
  const clientOrigin = `http://127.0.0.1:${clientPort}`;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;

  const consoleApps: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: V14_ENC_KEYS,
      KEY_PEPPER: V14_KEY_PEPPER,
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

  const bootRes = await sendHttp(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", null, {
    admin_email: "admin0@example.com",
    admin_password: "Admin0Password123!",
    admin_name: "Admin Zero",
    channel_name: "v14-upstream",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamServer.port}`,
    api_key: "sk-v14-upstream",
    models: [
      {
        public_id: "v14-boot-model",
        upstream_model_id: "v14-boot-model",
        display_name: "V14 Boot Model",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "2", output: "4" },
      },
    ],
    create_demo_api_key: false,
    default_settlement_currency: "USD",
  });
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const booted = await expectJson<{
    admin_user: { id: string };
    organization_id: string;
    channel: { id: string };
  }>(bootRes, 201);

  const fixedModelPublicId = "v14-fixed-100k";
  const fixedModelId = await seedFixedMultiCurrencyModel(
    db,
    adminOrigin,
    adminCookie,
    booted.channel.id,
    fixedModelPublicId,
    100_000n,
  );
  await gateway.deps.snapshotStore.reload();

  return {
    db,
    databaseUrl: infra.databaseUrl,
    redisUrl: infra.redisUrl,
    quotaGuard,
    gateway,
    gatewayOrigin,
    clientOrigin,
    adminOrigin,
    adminCookie,
    adminUserId: booted.admin_user.id,
    adminOrgId: booted.organization_id,
    channelId: booted.channel.id,
    fixedModelPublicId,
    fixedModelId,
    async registerUser(email, name, currency = "USD", password = "UserPassword123!") {
      const res = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", null, {
        email,
        password,
        name,
        settlement_currency: currency,
      });
      const cookie = extractCookie(res, "stg_client_session");
      const data = await expectJson<{
        user: { id: string };
        organization: {
          id: string;
          kind: string;
          is_internal?: boolean;
          settlement_currency: string;
        };
      }>(res, 201);
      return {
        userId: data.user.id,
        orgId: data.organization.id,
        cookie,
        organization: data.organization,
      };
    },
    async createKey(orgId, cookie, name, extra = {}) {
      const res = await sendHttp(clientOrigin, "POST", `/api/v1/orgs/${orgId}/api-keys`, cookie, {
        name,
        ...extra,
      });
      const data = await expectJson<{
        api_key: { id: string; member_user_id: string | null };
        secret_key: string;
      }>(res, 201);
      return {
        id: data.api_key.id,
        secretKey: data.secret_key,
        memberUserId: data.api_key.member_user_id,
      };
    },
    callFixedChat(secretKey) {
      return fetch(`${gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${secretKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: fixedModelPublicId,
          messages: [{ role: "user", content: "ping" }],
        }),
      });
    },
    async assertCleanConservation() {
      await gateway.deps.settlementBatcher.drain();
      const audit = await auditBillingConservation(db, quotaGuard);
      expect(audit.violations).toEqual([]);
      expect(audit.ok).toBe(true);
    },
    async stop() {
      await Promise.allSettled([
        clientServer.stop(true),
        adminServer.stop(true),
        gatewayServer.stop(true),
        upstreamServer.stop(true),
      ]);
      await consoleApps.close();
      await gateway.close().catch(() => undefined);
      await quotaGuard.close();
      await infra.stop();
    },
  };
}
