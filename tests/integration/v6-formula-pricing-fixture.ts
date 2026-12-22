import { expect } from "bun:test";
import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type QuotaGuard,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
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
import { expectJson, extractCookie, sendReq, type HttpMethod } from "./v6-console-test-harness.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-formula-pricing-pepper";
const REDIS_PREFIX = "stg_v11";
const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);

export type MockChatResponseConfig = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  computeSeconds?: number;
  failPrimary503?: boolean;
};

export type MockVideoTaskState = {
  status: string;
  seconds?: number;
  resolution?: string;
  has_audio?: boolean;
};

export async function createFormulaPricingFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-v11-",
    pgUser: "stg_v11_pg",
    dbName: "stg_v11_test",
  });
  const db: SQL = infra.db;
  const quotaGuard: QuotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: REDIS_PREFIX,
    defaultGwId: "gw-v11",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let chatConfig: MockChatResponseConfig = {
    promptTokens: 100_000,
    completionTokens: 50_000,
  };
  const videoTasks = new Map<string, MockVideoTaskState>();
  const channelHits = new Map<string, number>();
  let videoSeq = 0;
  let orgSeq = 0;

  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const segs = url.pathname.split("/").filter(Boolean);
      const tag = segs[0] ?? "default";
      channelHits.set(tag, (channelHits.get(tag) ?? 0) + 1);

      if (req.method === "POST" && url.pathname.endsWith("/videos")) {
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const upId = `up_v11_${++videoSeq}`;
        const sec = typeof body.seconds === "number" ? body.seconds : Number(body.seconds ?? 5);
        const resStr = typeof body.resolution === "string" ? body.resolution : "1080p";
        videoTasks.set(upId, { status: "queued", seconds: sec, resolution: resStr });
        return Response.json({
          id: upId,
          status: "queued",
          seconds: String(sec),
          resolution: resStr,
        });
      }
      if (req.method === "GET" && segs.includes("videos")) {
        const upId = decodeURIComponent(segs[segs.length - 1]!);
        const state = videoTasks.get(upId);
        if (!state) return Response.json({ error: { message: "not found" } }, { status: 404 });
        return Response.json({ id: upId, ...state });
      }
      if (tag === "primary" && chatConfig.failPrimary503) {
        return Response.json({ error: { message: "primary overloaded" } }, { status: 503 });
      }
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const usage: Record<string, unknown> = {
        prompt_tokens: chatConfig.promptTokens,
        completion_tokens: chatConfig.completionTokens,
        total_tokens: chatConfig.promptTokens + chatConfig.completionTokens,
        ...(chatConfig.cachedTokens !== undefined
          ? { prompt_tokens_details: { cached_tokens: chatConfig.cachedTokens } }
          : {}),
        ...(chatConfig.computeSeconds !== undefined
          ? { compute_seconds: chatConfig.computeSeconds }
          : {}),
      };
      return Response.json({
        id: `chatcmpl_v11_${tag}_${crypto.randomUUID().slice(0, 8)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: typeof body.model === "string" ? body.model : "cp-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: `ok:${tag}` },
            finish_reason: "stop",
          },
        ],
        usage,
      });
    },
  });
  const upstreamPort = upstreamServer.port!;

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
    port: clientPort,
    fetch: consoleApps.clientApp.fetch,
  });
  const adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: consoleApps.adminApp.fetch,
  });

  const bootRes = await sendReq(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "v11-admin@example.com",
    admin_password: "V11AdminPassword123!",
    admin_name: "V11 Admin",
    channel_name: "v11-primary",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamPort}/primary`,
    api_key: "sk-v11-primary",
    models: [
      {
        public_id: "boot-model",
        upstream_model_id: "boot-model",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "2", output: "4" },
      },
    ],
    create_demo_api_key: false,
  });
  if (bootRes.status !== 201) {
    throw new Error(`Bootstrap failed (${bootRes.status}): ${await bootRes.text()}`);
  }
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const primaryChannelId = ((await bootRes.json()) as { channel: { id: string } }).channel.id;

  const fallbackChannelId = fastUuidV7();
  const fallbackKeyId = fastUuidV7();
  const fallbackEncrypted = encryptWithKeyring(
    "sk-v11-fallback",
    keyring,
    `channel_key:${fallbackChannelId}:${fallbackKeyId}`,
  );
  await db`
    INSERT INTO public.channels (
      id, name, provider_preset, base_url, cost_multiplier_bps, priority, weight
    )
    VALUES (
      ${fallbackChannelId}::uuid,
      'v11-fallback-discount',
      'openai',
      ${`http://127.0.0.1:${upstreamPort}/fallback`},
      8000,
      50,
      100
    )
  `;
  await db`
    INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint, weight)
    VALUES (
      ${fallbackKeyId}::uuid,
      ${fallbackChannelId}::uuid,
      'fallback-key',
      ${fallbackEncrypted},
      '...back',
      100
    )
  `;

  await db`
    UPDATE public.channels
    SET priority = 100, cost_multiplier_bps = 10000
    WHERE id = ${primaryChannelId}::uuid
  `;

  function adminReq(method: HttpMethod, path: string, body?: unknown) {
    return sendReq(adminOrigin, method, path, adminCookie, body);
  }

  async function createModelWithRoutes(opts: {
    publicId: string;
    capabilities?: string[];
    includeFallback?: boolean;
    contextWindow?: number;
    maxOutputTokens?: number;
  }): Promise<string> {
    const modelRes = await expectJson<{ model: { id: string } }>(
      await adminReq("POST", "/admin/v1/models", {
        public_id: opts.publicId,
        display_name: opts.publicId,
        provider_family: "openai",
        capabilities: opts.capabilities ?? ["text"],
        context_window: opts.contextWindow ?? 128_000,
        max_output_tokens: opts.maxOutputTokens ?? 16_384,
      }),
      201,
    );
    const modelId = modelRes.model.id;
    await db`
      INSERT INTO public.model_routes (model_id, channel_id, upstream_model_id, priority, weight)
      VALUES (${modelId}::uuid, ${primaryChannelId}::uuid, ${opts.publicId}, 100, 100)
    `;
    if (opts.includeFallback) {
      await db`
        INSERT INTO public.model_routes (model_id, channel_id, upstream_model_id, priority, weight)
        VALUES (${modelId}::uuid, ${fallbackChannelId}::uuid, ${opts.publicId}, 50, 100)
      `;
    }
    return modelId;
  }

  async function createFundedOrgAndKey(
    currency: SettlementCurrency,
    initialCashAtoms: bigint,
  ): Promise<{ orgId: string; apiKeyId: string; rawKey: string }> {
    const seq = ++orgSeq;
    const orgId = fastUuidV7();
    const userId = fastUuidV7();
    const apiKeyId = fastUuidV7();
    const rawKey = `sk_live_v11_${seq}_${crypto.randomUUID().replace(/-/g, "")}`;
    await db`
      INSERT INTO public.users (id, email, name)
      VALUES (${userId}::uuid, ${`v11-user-${seq}@example.com`}, ${`V11 User ${seq}`})
    `;
    await db`
      INSERT INTO public.organizations (
        id, name, slug, kind, settlement_currency, referral_code
      )
      VALUES (
        ${orgId}::uuid,
        ${`V11 Org ${seq}`},
        ${`v11-org-${seq}`},
        'TEAM',
        ${currency},
        ${`V11REF${seq}`}
      )
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency, cash_atoms, balance_version)
      VALUES (${orgId}::uuid, ${currency}, 0, 0)
    `;
    await db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${orgId}::uuid, ${userId}::uuid, 'OWNER')
    `;
    await db`
      INSERT INTO public.api_keys (
        id, organization_id, name, key_prefix, key_hash, rpm_limit, tpm_limit
      )
      VALUES (
        ${apiKeyId}::uuid,
        ${orgId}::uuid,
        ${`v11-key-${seq}`},
        ${rawKey.slice(0, 16)},
        ${verifier(rawKey, KEY_PEPPER)},
        10000,
        100000000
      )
    `;
    if (initialCashAtoms > 0n) {
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: initialCashAtoms,
        idempotencyKey: `v11-topup-${seq}`,
        referenceId: `v11-topup-${seq}`,
      });
    }
    return { orgId, apiKeyId, rawKey };
  }

  async function refreshGateway() {
    await gateway.deps.snapshotStore.reload();
  }

  async function assertConserved() {
    const audit = await auditBillingConservation(db, quotaGuard);
    expect(audit.ok).toBe(true);
    expect(audit.violations).toEqual([]);
  }

  return {
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    primaryChannelId,
    fallbackChannelId,
    videoTasks,
    channelHits,
    setChatConfig(next: MockChatResponseConfig) {
      chatConfig = next;
    },
    adminReq,
    createModelWithRoutes,
    createFundedOrgAndKey,
    refreshGateway,
    assertConserved,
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
