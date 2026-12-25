import { expect } from "bun:test";
import {
  activateOrResetSubscription,
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  grantCredit,
  type QuotaGuard,
} from "@gateway/billing";
import { createDbPool, fastUuidV7 } from "@gateway/db";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

export const ENCRYPTION_KEYS_RAW =
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const KEY_PEPPER = "v6-async-parity-pepper";
const REDIS_PREFIX = "stg_t71";
export const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);
const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

export type UpstreamVideoState = {
  status: string;
  failure_category?: string;
  upstream_billed?: boolean;
  error_code?: string;
  error?: { code?: string; message?: string };
  video_url?: string;
};

export async function createAsyncParityFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-t71-",
    pgUser: "v6_t71_pg",
    dbName: "stg_v6_t71",
  });
  const db: SQL = infra.db;
  const workerDb: SQL = createDbPool(infra.databaseUrl, "worker");
  const quotaGuard: QuotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: REDIS_PREFIX,
    defaultGwId: "gw-t71",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let clockMs = Date.now();
  let orgSeq = 0;
  let videoSeq = 0;

  const videoTasks = new Map<string, UpstreamVideoState>();
  const cancelledUpstreamIds = new Set<string>();
  const channelHits = new Map<string, number>();

  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const segs = url.pathname.split("/").filter(Boolean);
      const tag = segs[0] ?? "default";
      channelHits.set(tag, (channelHits.get(tag) ?? 0) + 1);

      if (req.method === "POST" && url.pathname.endsWith("/v1/videos")) {
        const upId = `up_vid_${++videoSeq}`;
        videoTasks.set(upId, { status: "queued" });
        return Response.json({ id: upId, status: "queued", seconds: "4" });
      }
      if (req.method === "POST" && url.pathname.endsWith("/cancel") && segs.includes("videos")) {
        const upId = decodeURIComponent(segs[segs.length - 2]!);
        cancelledUpstreamIds.add(upId);
        videoTasks.set(upId, { status: "cancelled" });
        return Response.json({ id: upId, status: "cancelled" });
      }
      if (req.method === "GET" && segs.includes("videos")) {
        const upId = decodeURIComponent(segs[segs.length - 1]!);
        const state = videoTasks.get(upId);
        if (!state) return Response.json({ error: { message: "not found" } }, { status: 404 });
        return Response.json({ id: upId, ...state });
      }
      if (tag === "subsidy-a" || tag === "fail-503") {
        return Response.json({ error: { message: "service unavailable" } }, { status: 503 });
      }
      if (tag === "fail-429") {
        return Response.json({ error: { message: "rate limited" } }, { status: 429 });
      }
      if (tag === "fail-502") {
        return Response.json({ error: { message: "bad gateway" } }, { status: 502 });
      }
      const reqId = `chatcmpl_${tag}_${crypto.randomUUID().slice(0, 12)}`;
      return Response.json({
        id: reqId,
        object: "chat.completion",
        created: Math.floor(clockMs / 1000),
        model: "gpt-test",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: `ok from ${tag}` },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      });
    },
  });
  const upstreamPort = upstreamServer.port!;

  const planId = fastUuidV7();
  await db`
    INSERT INTO public.plans (
      id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency,
      allowance_atoms, reset_interval
    )
    VALUES (${planId}::uuid, 't71-pro', 'T71 Pro', 'USD', 'MONTHLY', 1000, 'USD', 500000000, 'MONTHLY')
  `;

  async function seedChannel(opts: {
    name: string;
    basePath: string;
    priority?: number;
    weight?: number;
    costMultiplierBps?: number;
    routingPolicy?: Record<string, unknown>;
  }) {
    const channelId = fastUuidV7();
    const keyId = fastUuidV7();
    const secret = `sk-up-${opts.name}`;
    const encrypted = encryptWithKeyring(secret, keyring, `channel_key:${channelId}:${keyId}`);
    await db`
      INSERT INTO public.channels (
        id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps, priority, weight
      )
      VALUES (
        ${channelId}::uuid,
        ${opts.name},
        'openai',
        ${`http://127.0.0.1:${upstreamPort}${opts.basePath}`},
        ${db.json(opts.routingPolicy ?? {})},
        ${opts.costMultiplierBps ?? 10_000},
        ${opts.priority ?? 100},
        ${opts.weight ?? 100}
      )
    `;
    await db`
      INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint, weight)
      VALUES (${keyId}::uuid, ${channelId}::uuid, 'k1', ${encrypted}, ${`...${opts.name.slice(-4)}`}, 100)
    `;
    return { channelId, keyId };
  }

  async function seedPriceVersion(opts: {
    modelId: string;
    side: "SUPPLIER" | "CUSTOMER";
    operation?: string;
    basis?: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
    rates: Record<string, { numerator: string; denominator: string }>;
  }) {
    const id = fastUuidV7();
    const op = opts.operation ?? "*";
    const basis = opts.basis ?? "PROVIDER_USAGE";
    const digest = sha256(`${id}:${opts.modelId}:${op}:${opts.side}:${JSON.stringify(opts.rates)}`);
    await db`
      INSERT INTO public.price_versions (
        id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
        version, effective_from, source, source_digest
      )
      VALUES (
        ${id}::uuid, ${opts.modelId}::uuid, ${op}, ${opts.side}, 'USD', ${basis},
        ${db.json(opts.rates)}, '{}'::jsonb, '{}'::jsonb,
        1, '2026-01-01T00:00:00Z'::timestamptz, 'MANUAL', ${digest}
      )
    `;
    return id;
  }

  const videoCh = await seedChannel({ name: "video-main", basePath: "/video" });
  const videoModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens)
    VALUES (${videoModelId}::uuid, 'sora-v6', 'Sora v6', 'openai', ARRAY['videos'], ARRAY['videos'], 16000, 4096)
  `;
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, operations, priority, weight)
    VALUES (${fastUuidV7()}::uuid, ${videoModelId}::uuid, ${videoCh.channelId}::uuid, 'sora-v6', ARRAY['videos'], 100, 100)
  `;
  await seedPriceVersion({
    modelId: videoModelId,
    side: "SUPPLIER",
    operation: "videos",
    rates: { video_seconds: { numerator: "200000000", denominator: "1" } },
  });
  await seedPriceVersion({
    modelId: videoModelId,
    side: "CUSTOMER",
    operation: "videos",
    rates: { video_seconds: { numerator: "300000000", denominator: "1" } },
  });

  const subA = await seedChannel({ name: "subsidy-a", basePath: "/subsidy-a", priority: 100 });
  const subB = await seedChannel({
    name: "subsidy-b",
    basePath: "/subsidy-b",
    priority: 50,
    costMultiplierBps: 22_000,
  });
  const subsidyModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens)
    VALUES (${subsidyModelId}::uuid, 'subsidy-chat', 'Subsidy Chat', 'openai', ARRAY['chat'], ARRAY['chat'], 128000, 4096)
  `;
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight, fallback_subsidy_policy)
    VALUES
      (${fastUuidV7()}::uuid, ${subsidyModelId}::uuid, ${subA.channelId}::uuid, 'subsidy-chat', 100, 100, '{}'::jsonb),
      (${fastUuidV7()}::uuid, ${subsidyModelId}::uuid, ${subB.channelId}::uuid, 'subsidy-chat', 50, 100, ${db.json(
        {
          enabled: true,
          max_subsidy_per_request_atoms: 200_000_000,
          max_subsidy_per_hour_atoms: 900_000_000,
        },
      )})
  `;
  await seedPriceVersion({
    modelId: subsidyModelId,
    side: "SUPPLIER",
    basis: "REQUEST_COMPLETION",
    rates: { requests: { numerator: "100000000", denominator: "1" } },
  });
  await seedPriceVersion({
    modelId: subsidyModelId,
    side: "CUSTOMER",
    basis: "REQUEST_COMPLETION",
    rates: { requests: { numerator: "150000000", denominator: "1" } },
  });
  await db`
    INSERT INTO public.pricing_modifiers (
      id, name, layer, kind, stacking, priority, enabled, match,
      multiplier_numerator, multiplier_denominator
    )
    VALUES (
      ${fastUuidV7()}::uuid, 'fallback-ch-b-2x', 'PRODUCT', 'MULTIPLIER', 'MULTIPLY', 10, true,
      ${db.json({ side: "CUSTOMER", model: "subsidy-chat", channel_id: subB.channelId })},
      2, 1
    )
  `;

  const dA = await seedChannel({
    name: "drain-a",
    basePath: "/drain-a",
    priority: 100,
    routingPolicy: { zdr: true, region: "us-east", tags: ["primary"] },
  });
  const dB = await seedChannel({
    name: "drain-b",
    basePath: "/drain-b",
    priority: 50,
    routingPolicy: { zdr: false, region: "eu-west", tags: ["backup"] },
  });
  const deepseekModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens)
    VALUES (${deepseekModelId}::uuid, 'deepseek/deepseek-flash', 'DeepSeek Flash', 'deepseek', ARRAY['chat'], ARRAY['chat'], 128000, 8192)
  `;
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight)
    VALUES
      (${fastUuidV7()}::uuid, ${deepseekModelId}::uuid, ${dA.channelId}::uuid, 'deepseek-flash', 100, 100),
      (${fastUuidV7()}::uuid, ${deepseekModelId}::uuid, ${dB.channelId}::uuid, 'deepseek-flash', 50, 100)
  `;
  await seedPriceVersion({
    modelId: deepseekModelId,
    side: "SUPPLIER",
    rates: {
      input_tokens: { numerator: "1000", denominator: "1" },
      output_tokens: { numerator: "2000", denominator: "1" },
    },
  });
  await seedPriceVersion({
    modelId: deepseekModelId,
    side: "CUSTOMER",
    rates: {
      input_tokens: { numerator: "2000", denominator: "1" },
      output_tokens: { numerator: "4000", denominator: "1" },
    },
  });

  const c429 = await seedChannel({ name: "ch-429", basePath: "/fail-429", priority: 400 });
  const c503 = await seedChannel({ name: "ch-503", basePath: "/fail-503", priority: 300 });
  const c502 = await seedChannel({ name: "ch-502", basePath: "/fail-502", priority: 200 });
  const cOk = await seedChannel({ name: "ch-ok", basePath: "/ok", priority: 100 });
  const chainModelId = fastUuidV7();
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, allowed_operations, context_window, max_output_tokens)
    VALUES (${chainModelId}::uuid, 'failover-chain', 'Failover Chain', 'openai', ARRAY['chat'], ARRAY['chat'], 128000, 4096)
  `;
  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight)
    VALUES
      (${fastUuidV7()}::uuid, ${chainModelId}::uuid, ${c429.channelId}::uuid, 'failover-chain', 400, 100),
      (${fastUuidV7()}::uuid, ${chainModelId}::uuid, ${c503.channelId}::uuid, 'failover-chain', 300, 100),
      (${fastUuidV7()}::uuid, ${chainModelId}::uuid, ${c502.channelId}::uuid, 'failover-chain', 200, 100),
      (${fastUuidV7()}::uuid, ${chainModelId}::uuid, ${cOk.channelId}::uuid, 'failover-chain', 100, 100)
  `;
  await seedPriceVersion({
    modelId: chainModelId,
    side: "SUPPLIER",
    rates: {
      input_tokens: { numerator: "1000", denominator: "1" },
      output_tokens: { numerator: "2000", denominator: "1" },
    },
  });
  await seedPriceVersion({
    modelId: chainModelId,
    side: "CUSTOMER",
    rates: {
      input_tokens: { numerator: "2000", denominator: "1" },
      output_tokens: { numerator: "4000", denominator: "1" },
    },
  });

  const gwConfig = loadGatewayConfig({
    DATABASE_URL: infra.databaseUrl,
    REDIS_URL: infra.redisUrl,
    REDIS_KEY_PREFIX: REDIS_PREFIX,
    ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
    KEY_PEPPER,
    ALLOW_PRIVATE_UPSTREAM: "1",
    INFERENCE_LOG_MODE: "full",
    ADAPTIVE_LOW_FLUSH_MS: "1",
    ADAPTIVE_HIGH_FLUSH_MS: "2",
    SNAPSHOT_REFRESH_MS: "60000",
    GATEWAY_INSTANCE_ID: "gw-t71",
  });
  const gateway: GatewayInstance = createGatewayApp({
    db,
    config: gwConfig,
    quotaGuard,
    nowMs: () => clockMs,
  });
  await gateway.start();
  const gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  const gatewayBaseUrl = `http://127.0.0.1:${gatewayServer.port}`;

  async function seedOrg(opts: {
    slug: string;
    cashAtoms?: bigint;
    grantAtoms?: bigint;
    subAtoms?: bigint;
    tags?: readonly string[];
    allowedModels?: readonly string[] | null;
    spendLimitAtoms?: bigint | null;
    spendLimitWindow?: "DAILY" | "MONTHLY" | "LIFETIME" | null;
  }) {
    const n = ++orgSeq;
    const orgId = fastUuidV7();
    const keyId = fastUuidV7();
    const rawKey = `sk-t71-${opts.slug}-${n}-${fastUuidV7().slice(-6)}`;
    await db`
      INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code)
      VALUES (${orgId}::uuid, ${`${opts.slug}-${n}`}, ${opts.slug}, 'USD', ${`ref-${n}-${orgId.slice(-6)}`})
    `;
    await db`INSERT INTO public.wallets (organization_id, currency) VALUES (${orgId}::uuid, 'USD')`;
    await db`
      INSERT INTO public.api_keys (
        id, organization_id, name, key_prefix, key_hash, allowed_models, tags,
        spend_limit_atoms, spend_limit_window
      )
      VALUES (
        ${keyId}::uuid, ${orgId}::uuid, ${`${opts.slug}-key`}, ${rawKey.slice(0, 12)},
        ${verifier(rawKey, KEY_PEPPER)},
        ${opts.allowedModels ? [...opts.allowedModels] : null},
        ${[...(opts.tags ?? [])]},
        ${opts.spendLimitAtoms !== undefined && opts.spendLimitAtoms !== null ? opts.spendLimitAtoms.toString() : null}::bigint,
        ${opts.spendLimitWindow ?? (opts.spendLimitAtoms !== undefined && opts.spendLimitAtoms !== null ? "LIFETIME" : null)}
      )
    `;
    if (opts.subAtoms && opts.subAtoms > 0n) {
      const startIso = new Date(clockMs - 3_600_000).toISOString();
      const endIso = new Date(clockMs + 30 * 86_400_000).toISOString();
      await activateOrResetSubscription(db, quotaGuard, {
        organizationId: orgId,
        planId,
        allowanceAtoms: opts.subAtoms,
        periodStart: startIso,
        periodEnd: endIso,
        nextAllowanceResetAt: endIso,
        idempotencyKey: `seed-sub-${orgId}`,
      });
    }
    if (opts.grantAtoms && opts.grantAtoms > 0n) {
      await grantCredit(db, quotaGuard, {
        organizationId: orgId,
        source: "TOPUP_BONUS",
        amountAtoms: opts.grantAtoms,
        expiresAt: new Date(clockMs + 14 * 86_400_000).toISOString(),
        idempotencyKey: `seed-grant-${orgId}`,
      });
    }
    if (opts.cashAtoms && opts.cashAtoms > 0n) {
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: opts.cashAtoms,
        idempotencyKey: `seed-cash-${orgId}`,
      });
    }
    return { orgId, keyId, rawKey };
  }

  async function createSplitFundedVideoTask(slug: string) {
    const org = await seedOrg({
      slug,
      subAtoms: 500_000_000n,
      grantAtoms: 300_000_000n,
      cashAtoms: 400_000_000n,
    });
    const res = await fetch(`${gatewayBaseUrl}/v1/videos`, {
      method: "POST",
      headers: { authorization: `Bearer ${org.rawKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "sora-v6", prompt: "neon skyline", seconds: 4 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; status: string; charge_id: string };
    expect(body.id.startsWith("task_")).toBe(true);
    expect(body.status).toBe("QUEUED");
    const taskUuid = body.id.slice(5);
    await gateway.deps.settlementBatcher.drain();

    const [taskRow] = await db<{ upstream_task_id: string }[]>`
      SELECT upstream_task_id FROM public.async_tasks WHERE id = ${taskUuid}::uuid
    `;
    const [charge] = await db<
      {
        customer_cost_atoms: string;
        sub_deducted_atoms: string;
        grant_deducted_atoms: string;
        cash_deducted_atoms: string;
      }[]
    >`
      SELECT customer_cost_atoms::text, sub_deducted_atoms::text,
        grant_deducted_atoms::text, cash_deducted_atoms::text
      FROM public.usage_charges
      WHERE id = ${body.charge_id}::uuid
    `;
    expect(BigInt(charge!.customer_cost_atoms)).toBe(1_200_000_000n);
    expect(BigInt(charge!.sub_deducted_atoms)).toBe(500_000_000n);
    expect(BigInt(charge!.grant_deducted_atoms)).toBe(300_000_000n);
    expect(BigInt(charge!.cash_deducted_atoms)).toBe(400_000_000n);

    return {
      ...org,
      publicTaskId: body.id,
      taskUuid,
      upstreamTaskId: taskRow!.upstream_task_id,
      chargeId: body.charge_id,
    };
  }

  async function assertConserved(): Promise<void> {
    await gateway.deps.settlementBatcher.drain();
    const report = await auditBillingConservation(db, quotaGuard);
    expect(report.violations).toEqual([]);
    expect(report.ok).toBe(true);
  }

  async function stop(): Promise<void> {
    gatewayServer.stop(true);
    await gateway.close().catch(() => undefined);
    upstreamServer.stop(true);
    await workerDb.close({ timeout: 2 }).catch(() => undefined);
    await quotaGuard.close().catch(() => undefined);
    await infra.stop();
  }

  return {
    db,
    workerDb,
    quotaGuard,
    gateway,
    gatewayBaseUrl,
    videoTasks,
    cancelledUpstreamIds,
    channelHits,
    subsidyChAId: subA.channelId,
    subsidyChBId: subB.channelId,
    drainChAId: dA.channelId,
    drainChBId: dB.channelId,
    fail429ChId: c429.channelId,
    fail503ChId: c503.channelId,
    fail502ChId: c502.channelId,
    okChId: cOk.channelId,
    seedOrg,
    createSplitFundedVideoTask,
    assertConserved,
    stop,
  };
}
