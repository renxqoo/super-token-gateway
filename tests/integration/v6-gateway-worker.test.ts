import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type QuotaGuard,
} from "@gateway/billing";
import { createDbPool, fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { createMockApp } from "../../apps/mock-providers/src/app.ts";
import {
  createWorkerHttpHandler,
  createWorkerRunner,
  type WorkerRunner,
} from "../../apps/worker/src/index.ts";
import { seedModelPriceVersions, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-integration-pepper";
const REDIS_PREFIX = "stg_e2e";

function postJson(
  url: string,
  key: string,
  body: Record<string, unknown>,
  opts?: { authHeader?: "bearer" | "x-api-key"; signal?: AbortSignal },
): Promise<Response> {
  const auth: Record<string, string> =
    opts?.authHeader === "x-api-key" ? { "x-api-key": key } : { authorization: `Bearer ${key}` };
  return fetch(url, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
}

let infra: Awaited<ReturnType<typeof startIsolatedPgRedis>> | null = null;
let databaseUrl = "";
let redisUrl = "";
let db!: SQL;
let workerDb1!: SQL;
let workerDb2!: SQL;
let quotaGuard!: QuotaGuard;
let mockServer!: ReturnType<typeof Bun.serve>;
let mockPort = 0;
let mock!: ReturnType<typeof createMockApp>;
let gateway!: GatewayInstance;
let gatewayServer!: ReturnType<typeof Bun.serve>;
let gatewayBaseUrl = "";
let webhookServer!: ReturnType<typeof Bun.serve>;
let webhookUrl = "";
const webhookPayloads: Record<string, unknown>[] = [];
const extraGateways: { instance: GatewayInstance; server: ReturnType<typeof Bun.serve> }[] = [];

const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);
let openaiChannelId = "";
let anthropicChannelId = "";
let usdOrgId = "";
let usdRawKey = "";
let ptsOrgId = "";
let ptsRawKey = "";
let orgSeq = 0;

async function assertConserved(): Promise<void> {
  const report = await auditBillingConservation(db, quotaGuard);
  expect(report.violations).toEqual([]);
  expect(report.ok).toBe(true);
}

async function seedOrgAndKey(currency: SettlementCurrency, topupAtoms: bigint) {
  const n = ++orgSeq;
  const orgId = fastUuidV7();
  const keyId = fastUuidV7();
  const rawKey = `sk-v6-test-${n}-${crypto.randomUUID().slice(0, 8)}`;
  const keyHash = verifier(rawKey, KEY_PEPPER);
  await db`
    INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code)
    VALUES (${orgId}::uuid, ${`org-${n}`}, ${`Org ${n}`}, ${currency}, ${`ref-${n}-${orgId.slice(-6)}`})
  `;
  await db`INSERT INTO public.wallets (organization_id, currency) VALUES (${orgId}::uuid, ${currency})`;
  await db`
    INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash)
    VALUES (${keyId}::uuid, ${orgId}::uuid, ${`Key ${n}`}, ${rawKey.slice(0, 12)}, ${keyHash})
  `;
  if (topupAtoms > 0n) {
    await creditTopup(db, quotaGuard, {
      organizationId: orgId,
      cashAtoms: topupAtoms,
      idempotencyKey: `seed-topup-${orgId}`,
    });
  }
  return { orgId, keyId, rawKey, keyHash };
}

async function seedCatalog(): Promise<void> {
  const [gptId, claudeId] = [fastUuidV7(), fastUuidV7()];
  await db`
    INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, context_window, max_output_tokens)
    VALUES
      (${gptId}::uuid, 'gpt-4o', 'GPT-4o', 'openai', ARRAY['chat','responses'], 128000, 16384),
      (${claudeId}::uuid, 'claude-sonnet', 'Claude Sonnet', 'anthropic', ARRAY['messages','thinking'], 200000, 16384)
  `;

  openaiChannelId = fastUuidV7();
  anthropicChannelId = fastUuidV7();
  await db`
    INSERT INTO public.channels (id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps, priority, weight)
    VALUES
      (${openaiChannelId}::uuid, 'openai-pool', 'openai', ${`http://127.0.0.1:${mockPort}/openai`}, '{}'::jsonb, 10000, 100, 100),
      (${anthropicChannelId}::uuid, 'anthropic-main', 'anthropic', ${`http://127.0.0.1:${mockPort}/anthropic`}, '{}'::jsonb, 10000, 100, 100)
  `;

  const [oKey1Id, oKey2Id, aKey1Id] = [fastUuidV7(), fastUuidV7(), fastUuidV7()];
  const encKey = (secret: string, chId: string, keyId: string) =>
    encryptWithKeyring(secret, keyring, `channel_key:${chId}:${keyId}`);
  await db`
    INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint, weight)
    VALUES
      (${oKey1Id}::uuid, ${openaiChannelId}::uuid, 'key-primary', ${encKey("sk-up-key1", openaiChannelId, oKey1Id)}, '...key1', 100),
      (${oKey2Id}::uuid, ${openaiChannelId}::uuid, 'key-backup', ${encKey("sk-up-key2", openaiChannelId, oKey2Id)}, '...key2', 50),
      (${aKey1Id}::uuid, ${anthropicChannelId}::uuid, 'ant-primary', ${encKey("sk-ant-key1", anthropicChannelId, aKey1Id)}, '...ant1', 100)
  `;

  await db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight)
    VALUES
      (${fastUuidV7()}::uuid, ${gptId}::uuid, ${openaiChannelId}::uuid, 'gpt-4o', 100, 100),
      (${fastUuidV7()}::uuid, ${claudeId}::uuid, ${anthropicChannelId}::uuid, 'claude-sonnet', 100, 100)
  `;

  const gptSupplier = { input: "2.50", output: "10.00", cache_read: "1.25" };
  const gptCustomer = { input: "3.00", output: "12.00", cache_read: "1.50" };
  const claudeSupplier = {
    input: "3.00",
    output: "15.00",
    cache_read: "0.30",
    cache_write_5m: "3.75",
    cache_write_1h: "6.00",
  };
  const claudeCustomer = {
    input: "4.00",
    output: "20.00",
    cache_read: "0.40",
    cache_write_5m: "5.00",
    cache_write_1h: "8.00",
  };
  await seedModelPriceVersions(db, {
    modelId: gptId,
    supplierRatesUsd: gptSupplier,
    customerRatesUsd: gptCustomer,
  });
  await seedModelPriceVersions(db, {
    modelId: claudeId,
    supplierRatesUsd: claudeSupplier,
    customerRatesUsd: claudeCustomer,
  });
}

function buildGwConfig(extra: Record<string, string>) {
  return loadGatewayConfig({
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    REDIS_KEY_PREFIX: REDIS_PREFIX,
    ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
    KEY_PEPPER,
    ALLOW_PRIVATE_UPSTREAM: "1",
    ADAPTIVE_LOW_FLUSH_MS: "1",
    ADAPTIVE_HIGH_FLUSH_MS: "2",
    ...extra,
  });
}

async function startExtraGateway(piiMode: "redact" | "block"): Promise<string> {
  const cfg = buildGwConfig({ PII_GUARD_MODE: piiMode, GATEWAY_INSTANCE_ID: `gw-pii-${piiMode}` });
  const instance = createGatewayApp({ db, config: cfg, quotaGuard });
  await instance.start();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: instance.app.fetch });
  extraGateways.push({ instance, server });
  return `http://127.0.0.1:${server.port}`;
}

beforeAll(async () => {
  infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-gw-worker-",
    pgUser: "v6_gw_worker_pg",
    dbName: "stg_v6_gw_worker",
  });
  databaseUrl = infra.databaseUrl;
  redisUrl = infra.redisUrl;
  db = infra.db;
  workerDb1 = createDbPool(databaseUrl, "worker");
  workerDb2 = createDbPool(databaseUrl, "worker");

  quotaGuard = createRedisQuotaGuard(redisUrl, {
    keyPrefix: REDIS_PREFIX,
    defaultGwId: "gw-e2e-main",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  mock = createMockApp("ctrl-secret");
  mockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mock.app.fetch });
  mockPort = mockServer.port!;

  webhookServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      webhookPayloads.push((await req.json()) as Record<string, unknown>);
      return Response.json({ received: true });
    },
  });
  webhookUrl = `http://127.0.0.1:${webhookServer.port}/alerts`;

  await seedCatalog();
  const usdOrg = await seedOrgAndKey("USD", 50_000_000_000n);
  [usdOrgId, usdRawKey] = [usdOrg.orgId, usdOrg.rawKey];
  const ptsOrg = await seedOrgAndKey("POINTS", 50_000_000_000n);
  [ptsOrgId, ptsRawKey] = [ptsOrg.orgId, ptsOrg.rawKey];

  const gwConfig = buildGwConfig({
    SNAPSHOT_REFRESH_MS: "10000",
    GATEWAY_INSTANCE_ID: "gw-e2e-main",
  });
  gateway = createGatewayApp({ db, config: gwConfig, quotaGuard });
  await gateway.start();
  gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  gatewayBaseUrl = `http://127.0.0.1:${gatewayServer.port}`;
});

afterAll(async () => {
  for (const extra of extraGateways) {
    extra.server.stop(true);
    await extra.instance.close().catch(() => undefined);
  }
  gatewayServer?.stop(true);
  await gateway?.close().catch(() => undefined);
  mockServer?.stop(true);
  webhookServer?.stop(true);
  await quotaGuard?.close().catch(() => undefined);
  await Promise.all(
    [workerDb1, workerDb2].map((c) => c?.close({ timeout: 2 }).catch(() => undefined)),
  );
  if (infra) await infra.stop();
});

describe("v6 Gateway + Worker real PG17 + Redis8.4 integration", () => {
  test("health probes (/livez, /readyz with partition runway, /metrics) and GET /v1/models", async () => {
    expect((await fetch(`${gatewayBaseUrl}/livez`)).status).toBe(200);

    const readyz = await fetch(`${gatewayBaseUrl}/readyz`);
    expect(readyz.status).toBe(200);
    const readyJson = (await readyz.json()) as {
      status: string;
      partition_runway_months: number;
      redis_ok: boolean;
      db: { ok: boolean };
    };
    expect(readyJson.status).toBe("ready");
    expect(readyJson.partition_runway_months).toBeGreaterThanOrEqual(2);
    expect(readyJson.redis_ok).toBe(true);
    expect(readyJson.db.ok).toBe(true);

    const modelsRes = await fetch(`${gatewayBaseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${usdRawKey}` },
    });
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as { data: { id: string }[] };
    expect(modelsJson.data.map((m) => m.id).sort()).toEqual(["claude-sonnet", "gpt-4o"]);

    const metricsRes = await fetch(`${gatewayBaseUrl}/metrics`);
    expect(metricsRes.status).toBe(200);
    expect(await metricsRes.text()).toContain("stg_gateway_active_streams 0");
  });

  test("unary & streaming Chat, Messages (cache 5m/1h + thinking signature), count_tokens, and Responses across USD & POINTS orgs with I1-I6 === 0", async () => {
    mock.scenarios.set("gpt-4o", {
      promptTokensOverride: 1000,
      outputTokens: 500,
      output: "Hello from GPT-4o",
    });
    mock.scenarios.set("claude-sonnet", {
      promptTokensOverride: 1000,
      outputTokens: 400,
      cacheWrite5mTokens: 200,
      cacheWrite1hTokens: 100,
      extendedThinking: true,
      thinkingText: "Step-by-step reasoning",
      thinkingSignature: "sig_v6_verified",
      output: "Hello from Claude",
    });

    const chatUsd = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, usdRawKey, {
      model: "gpt-4o",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(chatUsd.status).toBe(200);
    const chatUsdJson = (await chatUsd.json()) as { choices: { message: { content: string } }[] };
    expect(chatUsdJson.choices[0]?.message.content).toContain("Hello from GPT-4o");

    const chatStreamPts = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, ptsRawKey, {
      model: "gpt-4o",
      stream: true,
      messages: [{ role: "user", content: "stream hi" }],
    });
    expect(chatStreamPts.status).toBe(200);
    const chatSseText = await chatStreamPts.text();
    expect(chatSseText).toContain("Hello from GPT-4o");
    expect(chatSseText).toContain("[DONE]");

    const msgUnary = await postJson(
      `${gatewayBaseUrl}/v1/messages`,
      usdRawKey,
      {
        model: "claude-sonnet",
        max_tokens: 1024,
        thinking: { type: "enabled", budget_tokens: 256 },
        messages: [{ role: "user", content: "Think deeply" }],
      },
      { authHeader: "x-api-key" },
    );
    expect(msgUnary.status).toBe(200);
    const msgJson = (await msgUnary.json()) as {
      content: { type: string; signature?: string }[];
      usage: {
        cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
      };
    };
    expect(msgJson.content.find((b) => b.type === "thinking")?.signature).toBe("sig_v6_verified");
    expect(msgJson.usage.cache_creation?.ephemeral_5m_input_tokens).toBe(200);
    expect(msgJson.usage.cache_creation?.ephemeral_1h_input_tokens).toBe(100);

    const msgStream = await postJson(
      `${gatewayBaseUrl}/v1/messages`,
      ptsRawKey,
      {
        model: "claude-sonnet",
        max_tokens: 1024,
        stream: true,
        thinking: { type: "enabled", budget_tokens: 256 },
        messages: [{ role: "user", content: "Stream think" }],
      },
      { authHeader: "x-api-key" },
    );
    expect(msgStream.status).toBe(200);
    const msgSseText = await msgStream.text();
    expect(msgSseText).toContain("signature_delta");
    expect(msgSseText).toContain("sig_v6_verified");

    const countTokensRes = await postJson(
      `${gatewayBaseUrl}/v1/messages/count_tokens`,
      usdRawKey,
      {
        model: "claude-sonnet",
        messages: [{ role: "user", content: "Count these tokens please" }],
      },
      { authHeader: "x-api-key" },
    );
    expect(countTokensRes.status).toBe(200);
    expect(
      ((await countTokensRes.json()) as { input_tokens: number }).input_tokens,
    ).toBeGreaterThan(0);

    const respUnary = await postJson(`${gatewayBaseUrl}/v1/responses`, usdRawKey, {
      model: "gpt-4o",
      input: "Say hello",
    });
    expect(respUnary.status).toBe(200);
    expect(await respUnary.text()).toContain("Hello from GPT-4o");

    const respStream = await postJson(`${gatewayBaseUrl}/v1/responses`, ptsRawKey, {
      model: "gpt-4o",
      stream: true,
      input: "Stream responses",
    });
    expect(respStream.status).toBe(200);
    expect(await respStream.text()).toContain("response.completed");

    await waitFor(async () => {
      const [row] = await db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.usage_charges
        WHERE status = 'SETTLED' AND organization_id IN (${usdOrgId}::uuid, ${ptsOrgId}::uuid)
      `;
      return Number(row?.cnt ?? "0") >= 6 ? true : null;
    });

    const [usdRow] = await db<{ total_cost: string; total_supplier: string }[]>`
      SELECT
        coalesce(sum(customer_cost_atoms), 0)::text AS total_cost,
        coalesce(sum(supplier_cost_usd_atoms), 0)::text AS total_supplier
      FROM public.usage_charges
      WHERE organization_id = ${usdOrgId}::uuid AND status = 'SETTLED'
    `;
    const [ptsRow] = await db<{ total_cost: string }[]>`
      SELECT coalesce(sum(customer_cost_atoms), 0)::text AS total_cost
      FROM public.usage_charges
      WHERE organization_id = ${ptsOrgId}::uuid AND status = 'SETTLED'
    `;
    expect(BigInt(usdRow!.total_cost)).toBeGreaterThan(0n);
    expect(BigInt(usdRow!.total_supplier)).toBeGreaterThan(0n);
    expect(BigInt(ptsRow!.total_cost)).toBeGreaterThan(0n);

    await assertConserved();
    mock.scenarios.clear();
  });

  test("multi-key pool fails over pre-first-byte on 429 and isolates cooldown strictly to key 1", async () => {
    mock.stats.requestsByKey["sk-up-key1"] = 0;
    mock.stats.requestsByKey["sk-up-key2"] = 0;
    mock.keyScenarios.set("sk-up-key1", {
      status: 429,
      retryAfterSeconds: 60,
      errorCode: "rate_limit_exceeded",
      errorMessage: "Key 1 throttled",
    });

    for (const n of [1, 2, 3]) {
      const res = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, usdRawKey, {
        model: "gpt-4o",
        messages: [{ role: "user", content: `failover ${n}` }],
      });
      expect(res.status).toBe(200);
    }
    expect(mock.stats.requestsByKey["sk-up-key1"]).toBe(1);
    expect(mock.stats.requestsByKey["sk-up-key2"]).toBe(3);

    const metricsText = await (await fetch(`${gatewayBaseUrl}/metrics`)).text();
    expect(metricsText).toContain('stg_gateway_failovers_total{reason="rate_limit"} 1');

    mock.keyScenarios.clear();
    await assertConserved();
  });

  test("preserves upstream 400 client error verbatim (never 502) with zero charge and released Redis hold", async () => {
    const [walletBefore] = await db<{ bal: string }[]>`
      SELECT cash_atoms::text AS bal FROM public.wallets WHERE organization_id = ${usdOrgId}::uuid
    `;
    mock.scenarios.set("gpt-4o", {
      status: 400,
      errorCode: "invalid_request_error",
      errorMessage: "Unsupported tool schema property foo",
    });

    const res = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, usdRawKey, {
      model: "gpt-4o",
      messages: [{ role: "user", content: "bad req" }],
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Unsupported tool schema property foo");

    mock.scenarios.clear();
    const inspect = await quotaGuard.inspectOrgState(usdOrgId);
    expect(inspect?.reservedAtoms ?? 0n).toBe(0n);
    expect(inspect?.holdsCount ?? 0).toBe(0);

    const [walletAfter] = await db<{ bal: string }[]>`
      SELECT cash_atoms::text AS bal FROM public.wallets WHERE organization_id = ${usdOrgId}::uuid
    `;
    expect(walletAfter!.bal).toBe(walletBefore!.bal);
    await assertConserved();
  });

  test("mid-stream client disconnect still settles delivered tokens in PG and preserves conservation", async () => {
    const disconnectOrg = await seedOrgAndKey("USD", 10_000_000_000n);
    mock.scenarios.set("gpt-4o", {
      chunkDelayMs: 60,
      chunkBytes: 12,
      output:
        "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen",
    });

    const controller = new AbortController();
    const res = await postJson(
      `${gatewayBaseUrl}/v1/chat/completions`,
      disconnectOrg.rawKey,
      { model: "gpt-4o", stream: true, messages: [{ role: "user", content: "disconnect" }] },
      { signal: controller.signal },
    );
    expect(res.status).toBe(200);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seenText = "";
    try {
      while (!seenText.includes("One two")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        seenText += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      await reader.cancel().catch(() => undefined);
    } catch {
      void 0;
    }

    const settledRow = await waitFor(async () => {
      const [row] = await db<
        {
          status: string;
          output_tokens: string;
          customer_cost_atoms: string;
          error_code: string | null;
        }[]
      >`
        SELECT status, output_tokens::text, customer_cost_atoms::text, error_code
        FROM public.usage_charges
        WHERE organization_id = ${disconnectOrg.orgId}::uuid
        ORDER BY created_at DESC
        LIMIT 1
      `;
      return row?.status === "SETTLED" ? row : null;
    });
    expect(BigInt(settledRow.output_tokens)).toBeGreaterThan(0n);
    expect(BigInt(settledRow.customer_cost_atoms)).toBeGreaterThan(0n);
    expect(settledRow.error_code).toBe("client_aborted");

    mock.scenarios.clear();
    expect((await quotaGuard.inspectOrgState(disconnectOrg.orgId))?.reservedAtoms ?? 0n).toBe(0n);
    await assertConserved();
  });

  test("low-balance request clamps max_tokens upstream and settles within available budget", async () => {
    const tightOrg = await seedOrgAndKey("USD", 1_500_000n);
    mock.scenarios.set("gpt-4o", {
      promptTokensOverride: 100,
      outputTokens: 60,
      output: "Clamped response",
    });

    const res = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, tightOrg.rawKey, {
      model: "gpt-4o",
      max_tokens: 4000,
      messages: [{ role: "user", content: "short prompt" }],
    });
    expect(res.status).toBe(200);
    const upstreamMax = Number(mock.stats.lastRequestBody?.max_tokens ?? 0);
    expect(upstreamMax).toBeGreaterThanOrEqual(16);
    expect(upstreamMax).toBeLessThan(4000);

    await waitFor(async () => {
      const [row] = await db<{ cnt: string }[]>`
        SELECT count(*)::text AS cnt FROM public.usage_charges
        WHERE organization_id = ${tightOrg.orgId}::uuid AND status = 'SETTLED'
      `;
      return Number(row?.cnt ?? "0") === 1 ? true : null;
    });
    mock.scenarios.clear();
    await assertConserved();
  });

  test("PII guard redact and block modes enforce policies end-to-end", async () => {
    const redactBase = await startExtraGateway("redact");
    const blockBase = await startExtraGateway("block");
    mock.scenarios.set("gpt-4o", { output: "Processed cleanly" });

    const redactRes = await postJson(`${redactBase}/v1/chat/completions`, usdRawKey, {
      model: "gpt-4o",
      messages: [
        { role: "user", content: "Email alice@example.com with sk-1234567890abcdefghijklmnop" },
      ],
    });
    expect(redactRes.status).toBe(200);
    const sentJson = JSON.stringify(mock.stats.lastRequestBody ?? {});
    expect(sentJson).not.toContain("alice@example.com");
    expect(sentJson).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(sentJson).toContain("[REDACTED_EMAIL]");
    expect(sentJson).toContain("[REDACTED_API_KEY]");

    const reqCountBefore = mock.stats.requests;
    const blockRes = await postJson(`${blockBase}/v1/chat/completions`, usdRawKey, {
      model: "gpt-4o",
      messages: [{ role: "user", content: "Leak bob@example.com immediately" }],
    });
    expect(blockRes.status).toBe(400);
    expect(await blockRes.text()).toContain("content_blocked");
    expect(mock.stats.requests).toBe(reqCountBefore);

    mock.scenarios.set("gpt-4o", {
      chunkDelayMs: 5,
      chunkBytes: 10,
      output: "Reach out to secret@example.com for details.",
    });
    const streamPiiRes = await postJson(`${redactBase}/v1/chat/completions`, usdRawKey, {
      model: "gpt-4o",
      stream: true,
      messages: [{ role: "user", content: "give contact" }],
    });
    expect(streamPiiRes.status).toBe(200);
    const streamPiiText = await streamPiiRes.text();
    expect(streamPiiText).not.toContain("secret@example.com");
    expect(streamPiiText).toContain("[REDACTED_EMAIL]");

    mock.scenarios.clear();
    await assertConserved();
  });

  test("C3 & C5 & H5: fallback pricing clamp, graceful shutdown draining active SSE stream to PG, and apiKeyCache clear on reload", async () => {
    const cheapBudgetOrg = await seedOrgAndKey("USD", 2_000_000n);
    mock.scenarios.set("claude-sonnet", {
      promptTokensOverride: 50,
      outputTokens: 30,
      output: "Fallback reply",
    });
    const ignoreRes = await postJson(
      `${gatewayBaseUrl}/v1/chat/completions`,
      cheapBudgetOrg.rawKey,
      {
        model: "gpt-4o",
        models: ["gpt-4o", "claude-sonnet"],
        provider: { ignore: ["openai-pool"] },
        max_tokens: 4000,
        messages: [{ role: "user", content: "hi" }],
      },
    );
    expect(ignoreRes.status).toBe(200);
    const claudeSentMax = Number(mock.stats.lastRequestBody?.max_tokens ?? 0);
    expect(claudeSentMax).toBeGreaterThanOrEqual(16);
    expect(claudeSentMax).toBeLessThanOrEqual(100);

    const drainOrg = await seedOrgAndKey("USD", 10_000_000_000n);
    const drainGwCfg = buildGwConfig({ GATEWAY_INSTANCE_ID: "gw-c5-drain" });
    const drainGw = createGatewayApp({ db, config: drainGwCfg, quotaGuard });
    await drainGw.start();
    const drainSrv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: drainGw.app.fetch });
    mock.scenarios.set("gpt-4o", {
      chunkDelayMs: 35,
      chunkBytes: 12,
      output: "Graceful shutdown must finish and settle this entire stream cleanly.",
    });
    try {
      const sseRes = await postJson(
        `http://127.0.0.1:${drainSrv.port}/v1/chat/completions`,
        drainOrg.rawKey,
        { model: "gpt-4o", stream: true, messages: [{ role: "user", content: "drain test" }] },
      );
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);

      const closePromise = drainGw.close();
      while (!(await reader.read()).done) {
        void 0;
      }
      await closePromise;

      const [settled] = await db<{ status: string; customer_cost_atoms: string }[]>`
        SELECT status, customer_cost_atoms::text FROM public.usage_charges
        WHERE organization_id = ${drainOrg.orgId}::uuid
        ORDER BY created_at DESC LIMIT 1
      `;
      expect(settled?.status).toBe("SETTLED");
      expect(BigInt(settled!.customer_cost_atoms)).toBeGreaterThan(0n);
    } finally {
      drainSrv.stop(true);
      await drainGw.close().catch(() => undefined);
    }

    const cacheOrg = await seedOrgAndKey("USD", 5_000_000_000n);
    mock.scenarios.clear();
    expect(
      (
        await postJson(`${gatewayBaseUrl}/v1/chat/completions`, cacheOrg.rawKey, {
          model: "gpt-4o",
          messages: [{ role: "user", content: "warm cache" }],
        })
      ).status,
    ).toBe(200);
    await db`UPDATE public.api_keys SET enabled = false WHERE id = ${cacheOrg.keyId}::uuid`;
    await gateway.deps.snapshotStore.reload();
    expect(
      (
        await postJson(`${gatewayBaseUrl}/v1/chat/completions`, cacheOrg.rawKey, {
          model: "gpt-4o",
          messages: [{ role: "user", content: "disabled after reload" }],
        })
      ).status,
    ).toBe(401);
    await assertConserved();
  });

  test("API key revocation tombstone rejects next request with 401 in 0s despite warm cache", async () => {
    const revOrg = await seedOrgAndKey("USD", 5_000_000_000n);
    const warmRes = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, revOrg.rawKey, {
      model: "gpt-4o",
      messages: [{ role: "user", content: "warm" }],
    });
    expect(warmRes.status).toBe(200);

    await quotaGuard.revokeKeyTombstone(revOrg.keyHash, 60_000);

    const revokedRes = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, revOrg.rawKey, {
      model: "gpt-4o",
      messages: [{ role: "user", content: "blocked" }],
    });
    expect(revokedRes.status).toBe(401);
    await assertConserved();
  });

  test("Worker leader election, 1s rollups refresh, 3-month partition runway, and channel soft-budget auto-disable", async () => {
    const workerOpts = {
      quotaGuard,
      redisUrl,
      redisKeyPrefix: REDIS_PREFIX,
      keyring,
      leaderLockKey: 88429999,
      partitionRunwayTargetMonths: 3,
      alertWebhookUrl: webhookUrl,
      allowPrivateUpstream: true,
      allowPrivateWebhooks: true,
    };
    const w1: WorkerRunner = createWorkerRunner({ db: workerDb1, ...workerOpts });
    const w2: WorkerRunner = createWorkerRunner({ db: workerDb2, ...workerOpts });

    try {
      const tick1 = await w1.runOnce();
      const tick2 = await w2.runOnce();
      expect(tick1.isLeader).toBe(true);
      expect(tick2.isLeader).toBe(false);
      expect(tick1.rollupRowsProcessed).toBeGreaterThan(0);
      expect(tick1.partitionRunwayMonths).toBeGreaterThanOrEqual(3);

      const workerHttp = createWorkerHttpHandler({ db: workerDb1, quotaGuard, runner: w1 });
      expect((await workerHttp(new Request("http://worker.local/readyz"))).status).toBe(200);
      const workerMetrics = await (
        await workerHttp(new Request("http://worker.local/metrics"))
      ).text();
      expect(workerMetrics).toContain("stg_worker_is_leader 1");
      expect(workerMetrics).toMatch(/stg_worker_partition_runway_months [3-9]/);

      const [rollupRow] = await db<{ total_supplier: string }[]>`
        SELECT coalesce(sum(supplier_cost_usd_atoms), 0)::text AS total_supplier
        FROM public.usage_daily_rollups
        WHERE channel_id = ${openaiChannelId}::uuid
      `;
      expect(BigInt(rollupRow!.total_supplier)).toBeGreaterThan(0n);

      await w1.stop();
      expect(w1.isLeader()).toBe(false);

      await db`
        UPDATE public.channels
        SET soft_budget_usd_atoms = 1, soft_budget_window = 'DAILY'
        WHERE id = ${openaiChannelId}::uuid
      `;

      const failoverTick = await w2.runOnce();
      expect(failoverTick.isLeader).toBe(true);
      expect(failoverTick.channelsAutoDisabled).toBe(1);

      const [chRow] = await db<{ enabled: boolean; auto_disabled_reason: string | null }[]>`
        SELECT enabled, auto_disabled_reason FROM public.channels WHERE id = ${openaiChannelId}::uuid
      `;
      expect(chRow?.enabled).toBe(false);
      expect(chRow?.auto_disabled_reason).toContain("soft_budget_exceeded:DAILY");

      const [auditRow] = await db<{ action: string; target_id: string }[]>`
        SELECT action, target_id FROM public.admin_audit_logs
        WHERE action = 'channel.soft_budget_disabled' AND target_id = ${openaiChannelId}
        LIMIT 1
      `;
      expect(auditRow?.target_id).toBe(openaiChannelId);
      expect(webhookPayloads.some((p) => p.channel_id === openaiChannelId)).toBe(true);

      await waitFor(async () =>
        gateway.deps.snapshotStore.get().channelsById.has(openaiChannelId) ? null : true,
      );

      const afterDisable = await postJson(`${gatewayBaseUrl}/v1/chat/completions`, usdRawKey, {
        model: "gpt-4o",
        messages: [{ role: "user", content: "disabled" }],
      });
      expect(afterDisable.status).toBe(503);
    } finally {
      await w1.stop();
      await w2.stop();
    }
    await assertConserved();
  });
});
