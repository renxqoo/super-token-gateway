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
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-console-pricing-pepper";

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export function rat(numerator: string, denominator = "1") {
  return { numerator, denominator };
}

export function extractCookie(response: Response, cookieName: string): string {
  for (const raw of response.headers.getSetCookie()) {
    const first = raw.split(";", 1)[0]?.trim() ?? "";
    if (first.startsWith(`${cookieName}=`)) return first;
  }
  throw new Error(`Missing Set-Cookie ${cookieName}`);
}

export function sendReq(
  origin: string,
  method: HttpMethod,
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

export async function expectJson<T>(res: Response, status: number): Promise<T> {
  if (res.status !== status) {
    const text = await res.text();
    throw new Error(`Expected status ${status}, got ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

export interface ConsoleGatewayHarness {
  db: SQL;
  quotaGuard: QuotaGuard;
  gateway: GatewayInstance;
  gatewayOrigin: string;
  upstreamOrigin: string;
  clientOrigin: string;
  adminOrigin: string;
  adminCookie: string;
  channelId: string;
  adminReq: (method: HttpMethod, path: string, body?: unknown) => Promise<Response>;
  clientReq: (
    method: HttpMethod,
    path: string,
    cookie?: string,
    body?: unknown,
  ) => Promise<Response>;
  stop: () => Promise<void>;
}

export async function startConsoleGatewayHarness(opts: {
  prefix: string;
  pgUser: string;
  dbName: string;
  redisPrefix: string;
}): Promise<ConsoleGatewayHarness> {
  const infra = await startIsolatedPgRedis({
    prefix: opts.prefix,
    pgUser: opts.pgUser,
    dbName: opts.dbName,
  });
  const db = infra.db;
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: opts.redisPrefix,
    defaultGwId: `gw-${opts.redisPrefix}`,
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      if (url.pathname.endsWith("/chat/completions")) {
        return Response.json({
          id: "chatcmpl-cp-1",
          object: "chat.completion",
          created: 1700000000,
          model: body.model ?? "deepseek-v27",
          choices: [
            { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
          usage: {
            prompt_tokens: 150_000,
            completion_tokens: 25_000,
            total_tokens: 175_000,
            prompt_tokens_details: { cached_tokens: 50_000 },
          },
        });
      }
      if (url.pathname === "/openrouter-catalog") {
        return Response.json({
          data: [
            {
              id: "omni-media-v6",
              pricing: {
                prompt: "0.0000004",
                completion: "0.0000004",
                input_cache_read: "0",
              },
              context_length: 128_000,
            },
          ],
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const gateway = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: opts.redisPrefix,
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
      REDIS_KEY_PREFIX: opts.redisPrefix,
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

  const bootRes = await sendReq(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "pricing-admin@example.com",
    admin_password: "PricingAdminPassword123!",
    admin_name: "Pricing Admin",
    channel_name: "cp-upstream",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamServer.port}`,
    api_key: "sk-cp-upstream",
    models: [
      {
        public_id: "boot-model",
        upstream_model_id: "boot-model",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "1.5", output: "3" },
      },
    ],
    create_demo_api_key: false,
  });
  if (bootRes.status !== 201) {
    throw new Error(`Bootstrap failed (${bootRes.status}): ${await bootRes.text()}`);
  }
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const channelId = ((await bootRes.json()) as { channel: { id: string } }).channel.id;

  return {
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    upstreamOrigin: `http://127.0.0.1:${upstreamServer.port}`,
    clientOrigin,
    adminOrigin,
    adminCookie,
    channelId,
    adminReq: (method, path, body) => sendReq(adminOrigin, method, path, adminCookie, body),
    clientReq: (method, path, cookie, body) => sendReq(clientOrigin, method, path, cookie, body),
    async stop() {
      await Promise.allSettled([
        clientServer.stop(true),
        adminServer.stop(true),
        gatewayServer.stop(true),
        upstreamServer.stop(true),
      ]);
      await consoleApps.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
      await quotaGuard.close().catch(() => undefined);
      await infra.stop().catch(() => undefined);
    },
  };
}
