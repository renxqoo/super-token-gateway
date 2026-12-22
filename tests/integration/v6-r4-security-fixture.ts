import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type QuotaGuard,
} from "@gateway/billing";
import { createDbPool, fastUuidV7 } from "@gateway/db";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import { RedisClient, type SQL } from "bun";
import {
  createConsoleApps,
  loadConsoleConfig,
  type ConsoleAppsInstance,
} from "../../apps/console-api/src/index.ts";
import { createGatewayApp, loadGatewayConfig } from "../../apps/gateway/src/index.ts";
import { extractCookie, sendReq } from "./v6-console-test-harness.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

export const R4_ENCRYPTION_KEYS =
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const R4_KEY_PEPPER = "v6-r4-security-pepper";
export const R4_REDIS_PREFIX = "stg_r4sec";
const keyring = parseEncryptionKeyring(R4_ENCRYPTION_KEYS);
const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

export type VideoMockState = {
  status: string;
  failure_category?: string;
  video_url?: string;
  error?: { code: string; message: string };
};

export async function createR4SecurityFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-r4sec-",
    pgUser: "v6_r4sec_pg",
    dbName: "stg_v6_r4sec",
  });
  const db: SQL = infra.db;
  const workerDb: SQL = createDbPool(infra.databaseUrl, "worker");
  const rawRedis = new RedisClient(infra.redisUrl);
  const quotaGuard: QuotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: R4_REDIS_PREFIX,
    defaultGwId: "gw-r4sec",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let videoSeq = 0;
  let primaryDelayMs = 0;
  let expensiveDelayMs = 0;
  let onPrimaryBeforeFail: (() => Promise<void>) | null = null;
  let onVideoCancelGate: ((upId: string) => Promise<void>) | null = null;
  const videoStates = new Map<string, VideoMockState>();

  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const segs = url.pathname.split("/").filter(Boolean);
      const tag = segs[0] ?? "default";

      if (req.method === "POST" && url.pathname.endsWith("/v1/videos")) {
        const upId = `up_r4_vid_${++videoSeq}`;
        videoStates.set(upId, { status: "queued" });
        return Response.json({ id: upId, status: "queued", seconds: "4" });
      }
      if (req.method === "POST" && url.pathname.endsWith("/cancel") && segs.includes("videos")) {
        const upId = decodeURIComponent(segs[segs.length - 2]!);
        if (onVideoCancelGate) {
          await onVideoCancelGate(upId);
        }
        videoStates.set(upId, { status: "cancelled" });
        return Response.json({ id: upId, status: "cancelled" });
      }
      if (req.method === "GET" && segs.includes("videos")) {
        const upId = decodeURIComponent(segs[segs.length - 1]!);
        const state = videoStates.get(upId);
        if (!state) return Response.json({ error: { message: "not found" } }, { status: 404 });
        return Response.json({ id: upId, upstream_task_id: upId, provider: "secret-up", ...state });
      }
      if (tag === "fb-primary") {
        if (primaryDelayMs > 0) await Bun.sleep(primaryDelayMs);
        if (onPrimaryBeforeFail) {
          const hook = onPrimaryBeforeFail;
          onPrimaryBeforeFail = null;
          await hook();
        }
        return Response.json({ error: { message: "primary overloaded" } }, { status: 503 });
      }
      if (tag === "fb-expensive") {
        if (expensiveDelayMs > 0) await Bun.sleep(expensiveDelayMs);
      }
      return Response.json({
        id: `chatcmpl_${tag}_${crypto.randomUUID().slice(0, 10)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "gpt-r4",
        choices: [
          { index: 0, message: { role: "assistant", content: `ok-${tag}` }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      });
    },
  });
  const upBase = `http://127.0.0.1:${upstreamServer.port}`;

  const gateway = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: R4_REDIS_PREFIX,
      ENCRYPTION_KEYS: R4_ENCRYPTION_KEYS,
      KEY_PEPPER: R4_KEY_PEPPER,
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
      REDIS_KEY_PREFIX: R4_REDIS_PREFIX,
      ENCRYPTION_KEYS: R4_ENCRYPTION_KEYS,
      KEY_PEPPER: R4_KEY_PEPPER,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      ALLOW_PRIVATE_ALERT_WEBHOOKS: "0",
      PRIVATE_UPSTREAM_CIDRS: "10.99.0.0/24",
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
    admin_email: "r4-admin@example.com",
    admin_password: "R4AdminPassword123!",
    admin_name: "R4 Admin",
    channel_name: "r4-default",
    provider_preset: "openai",
    base_url: `${upBase}/default`,
    api_key: "sk-up-r4-default",
    models: [
      {
        public_id: "gpt-r4",
        upstream_model_id: "gpt-r4",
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
  const [defaultModel] = await db<{ id: string }[]>`
    SELECT id FROM public.models WHERE public_id = 'gpt-r4'
  `;
  const [defaultChannel] = await db<{ id: string }[]>`
    SELECT id FROM public.channels WHERE name = 'r4-default'
  `;

  async function seedChannel(name: string, tag: string) {
    const channelId = fastUuidV7();
    const keyId = fastUuidV7();
    await db`
      INSERT INTO public.channels (id, name, provider_preset, base_url, routing_policy, priority, weight, enabled)
      VALUES (
        ${channelId}::uuid,
        ${name},
        'openai',
        ${`${upBase}/${tag}`},
        '{}'::jsonb,
        100,
        100,
        true
      )
    `;
    const enc = encryptWithKeyring(`sk-${name}`, keyring, `channel_key:${channelId}:${keyId}`);
    await db`
      INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint, weight, enabled)
      VALUES (${keyId}::uuid, ${channelId}::uuid, 'k1', ${enc}, '...k1', 100, true)
    `;
    return channelId;
  }

  async function seedUsdRates(
    modelId: string,
    op: string,
    basis: "PROVIDER_USAGE" | "REQUEST_COMPLETION",
    rates: Record<string, { numerator: string; denominator: string }>,
  ) {
    for (const side of ["SUPPLIER", "CUSTOMER"] as const) {
      await db`
        INSERT INTO public.price_versions (
          id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
          version, source, source_digest, effective_from
        )
        VALUES (
          ${fastUuidV7()}::uuid, ${modelId}::uuid, ${op}, ${side}, 'USD', ${basis},
          ${db.json(rates)}, '{}'::jsonb, '{}'::jsonb,
          1, 'MANUAL', ${sha256(`${modelId}:${op}:${side}:${JSON.stringify(rates)}`)},
          now() - interval '1 hour'
        )
      `;
    }
  }

  const chFbPrimary = await seedChannel("r4-fb-primary", "fb-primary");
  const chFbPrimary2 = await seedChannel("r4-fb-primary-2", "fb-primary");
  const chFbExpensive = await seedChannel("r4-fb-expensive", "fb-expensive");
  const chVideo = await seedChannel("r4-video", "video");

  const fbModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens, enabled)
    VALUES (${fbModelId}::uuid, 'gpt-fb-r4', 'GPT FB R4', 'openai', ARRAY['chat'], ARRAY['chat'], 128000, 10000, true)
  `;
  await seedUsdRates(fbModelId, "*", "REQUEST_COMPLETION", {
    requests: { numerator: "100000000", denominator: "1" },
  });
  await db`
    INSERT INTO public.pricing_modifiers (
      id, name, layer, kind, stacking, priority, enabled, match,
      multiplier_numerator, multiplier_denominator
    )
    VALUES (
      ${fastUuidV7()}::uuid, 'r4-fb-3x', 'PRODUCT', 'MULTIPLIER', 'MULTIPLY', 10, true,
      ${db.json({ side: "CUSTOMER", model: "gpt-fb-r4", channel_id: chFbExpensive })},
      3, 1
    )
  `;
  const subsidyPolicy = {
    enabled: true,
    max_subsidy_per_request_atoms: 250_000_000,
    max_subsidy_per_hour_atoms: 250_000_000,
  };
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight, enabled, fallback_subsidy_policy)
    VALUES
      (${fastUuidV7()}::uuid, ${fbModelId}::uuid, ${chFbPrimary}::uuid, 'gpt-fb-r4', 100, 100, true, '{}'::jsonb),
      (${fastUuidV7()}::uuid, ${fbModelId}::uuid, ${chFbExpensive}::uuid, 'gpt-fb-r4', 50, 100, true, ${db.json(subsidyPolicy)})
  `;

  const fbNoSubModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens, enabled)
    VALUES (${fbNoSubModelId}::uuid, 'gpt-fb-nosub', 'GPT FB NoSub', 'openai', ARRAY['chat'], ARRAY['chat'], 128000, 10000, true)
  `;
  await seedUsdRates(fbNoSubModelId, "*", "REQUEST_COMPLETION", {
    requests: { numerator: "100000000", denominator: "1" },
  });
  await db`
    INSERT INTO public.pricing_modifiers (
      id, name, layer, kind, stacking, priority, enabled, match,
      multiplier_numerator, multiplier_denominator
    )
    VALUES (
      ${fastUuidV7()}::uuid, 'r4-fbnosub-3x', 'PRODUCT', 'MULTIPLIER', 'MULTIPLY', 10, true,
      ${db.json({ side: "CUSTOMER", model: "gpt-fb-nosub", channel_id: chFbExpensive })},
      3, 1
    )
  `;
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight, enabled, fallback_subsidy_policy)
    VALUES
      (${fastUuidV7()}::uuid, ${fbNoSubModelId}::uuid, ${chFbPrimary2}::uuid, 'gpt-fb-nosub', 100, 100, true, '{}'::jsonb),
      (${fastUuidV7()}::uuid, ${fbNoSubModelId}::uuid, ${chFbExpensive}::uuid, 'gpt-fb-nosub', 50, 100, true, ${db.json(subsidyPolicy)})
  `;

  const videoModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens, enabled)
    VALUES (${videoModelId}::uuid, 'sora-r4', 'Sora R4', 'openai', ARRAY['videos'], ARRAY['videos'], 16000, 4096, true)
  `;
  await seedUsdRates(videoModelId, "videos", "PROVIDER_USAGE", {
    video_seconds: { numerator: "250000000", denominator: "1" },
  });
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, operations, priority, weight, enabled)
    VALUES (${fastUuidV7()}::uuid, ${videoModelId}::uuid, ${chVideo}::uuid, 'sora-r4', ARRAY['videos'], 100, 100, true)
  `;

  await gateway.deps.snapshotStore.reload();

  async function seedOrgWithKey(opts: {
    name: string;
    currency?: "USD" | "CNY";
    topupAtoms?: bigint;
    kind?: "PERSONAL" | "TEAM";
  }) {
    const orgId = fastUuidV7();
    const currency = opts.currency ?? "USD";
    const kind = opts.kind ?? "TEAM";
    await db`
      INSERT INTO public.organizations (id, name, slug, kind, settlement_currency, referral_code)
      VALUES (
        ${orgId}::uuid,
        ${opts.name},
        ${`${opts.name}-${orgId.slice(-6)}`},
        ${kind},
        ${currency},
        ${`R4${orgId.replace(/-/g, "").slice(-10).toUpperCase()}`}
      )
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency, cash_atoms, balance_version)
      VALUES (${orgId}::uuid, ${currency}, 0, 0)
    `;
    if (opts.topupAtoms && opts.topupAtoms > 0n) {
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: opts.topupAtoms,
        idempotencyKey: `r4-topup-${orgId}`,
      });
    }
    const rawKey = `sk-r4-${fastUuidV7().replace(/-/g, "").slice(0, 16)}`;
    const keyHash = verifier(rawKey, R4_KEY_PEPPER);
    const keyId = fastUuidV7();
    await db`
      INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash, enabled)
      VALUES (${keyId}::uuid, ${orgId}::uuid, 'r4-key', ${rawKey.slice(0, 12)}, ${keyHash}, true)
    `;
    return { orgId, keyId, rawKey, keyHash };
  }

  async function registerUser(email: string, name: string) {
    const res = await sendReq(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
      email,
      password: "Password12345!",
      name,
    });
    if (res.status !== 201) {
      throw new Error(`register ${email} failed (${res.status}): ${await res.text()}`);
    }
    const cookie = extractCookie(res, "stg_client_session");
    const json = (await res.json()) as { user: { id: string } };
    return { userId: json.user.id, cookie };
  }

  async function getWalletCashAtoms(orgId: string): Promise<bigint> {
    const [row] = await db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${orgId}::uuid
    `;
    return BigInt(row!.cash_atoms);
  }

  async function assertConserved() {
    await gateway.deps.settlementBatcher.drain();
    const report = await auditBillingConservation(db, quotaGuard);
    if (!report.ok) {
      throw new Error(`Conservation violations: ${report.violations.join("; ")}`);
    }
  }

  return {
    db,
    workerDb,
    rawRedis,
    quotaGuard,
    gateway,
    gatewayOrigin,
    clientOrigin,
    adminOrigin,
    adminCookie,
    defaultModelId: defaultModel!.id,
    defaultChannelId: defaultChannel!.id,
    fbModelId,
    fbNoSubModelId,
    videoModelId,
    videoStates,
    setPrimaryDelayMs: (ms: number) => {
      primaryDelayMs = ms;
    },
    setExpensiveDelayMs: (ms: number) => {
      expensiveDelayMs = ms;
    },
    setOnPrimaryBeforeFail: (fn: (() => Promise<void>) | null) => {
      onPrimaryBeforeFail = fn;
    },
    setOnVideoCancelGate: (fn: ((upId: string) => Promise<void>) | null) => {
      onVideoCancelGate = fn;
    },
    adminReq: (method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown) =>
      sendReq(adminOrigin, method, path, adminCookie, body),
    clientReq: (
      method: "GET" | "POST" | "PATCH" | "DELETE",
      path: string,
      cookie?: string,
      body?: unknown,
    ) => sendReq(clientOrigin, method, path, cookie, body),
    seedOrgWithKey,
    registerUser,
    getWalletCashAtoms,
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
      rawRedis.close();
      await workerDb.close().catch(() => undefined);
      await infra.stop().catch(() => undefined);
    },
  };
}

export type R4SecurityFixture = Awaited<ReturnType<typeof createR4SecurityFixture>>;
