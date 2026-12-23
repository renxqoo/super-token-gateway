import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createSign, generateKeyPairSync } from "node:crypto";
import {
  auditBillingConservation,
  BillingError,
  createRedisQuotaGuard,
  creditTopup,
  drainUsageDailyRollups,
  grantCredit,
  switchOrganizationCurrency,
  type QuotaGuard,
} from "@gateway/billing";
import { fastUuidV7, type PricingSnapshotSummary } from "@gateway/db";
import { createAlipayAdapter, createPaymentsService, createWechatAdapter } from "@gateway/payments";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-multicurrency-pepper";
const REDIS_PREFIX = "stg_mc";
const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const rat = (n: string, d = "1") => ({ numerator: n, denominator: d });

type MockBehavior = {
  readonly promptTokens?: number;
  readonly cachedTokens?: number;
  readonly cacheWrite5m?: number;
  readonly cacheWrite1h?: number;
  readonly completionTokens?: number;
  readonly reasoningTokens?: number;
  readonly onMidStream?: () => void;
};

type ChargeAuditRow = {
  request_id: string;
  customer_currency: string;
  customer_cost_atoms: string;
  supplier_currency: string;
  supplier_cost_atoms: string;
  supplier_cost_usd_atoms: string;
  fx_rate_snapshot: string | null;
  pricing_snapshot: PricingSnapshotSummary | null;
};

let infra: Awaited<ReturnType<typeof startIsolatedPgRedis>> | null = null;
let db!: SQL;
let quotaGuard!: QuotaGuard;
let gateway!: GatewayInstance;
let gatewayServer!: ReturnType<typeof Bun.serve>;
let upstreamServer!: ReturnType<typeof Bun.serve>;
let gatewayBaseUrl = "";
let clockMs = Date.parse("2026-06-15T12:00:00.000Z");
let nextMock: MockBehavior = {};
let openaiChannelId = "";
let qwenChannelId = "";

const alipayKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const alipayPrivPem = alipayKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const alipayPubPem = alipayKeys.publicKey.export({ type: "spki", format: "pem" }).toString();

function signAlipayForm(fields: Record<string, string>): Uint8Array {
  const canonical = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("&");
  const sig = createSign("RSA-SHA256").update(canonical).sign(alipayPrivPem, "base64");
  return new TextEncoder().encode(
    new URLSearchParams({ ...fields, sign_type: "RSA2", sign: sig }).toString(),
  );
}

async function seedOrgWithKey(slug: string, currency: string, initialCashAtoms: bigint) {
  const [orgId, keyId] = [fastUuidV7(), fastUuidV7()];
  const rawKey = `sk-mc-${slug}-${fastUuidV7().slice(-8)}`;
  await db`INSERT INTO public.organizations (id, slug, name, settlement_currency, referral_code) VALUES (${orgId}::uuid, ${slug}, ${slug}, ${currency}, ${`ref-${slug}`})`;
  await db`INSERT INTO public.wallets (organization_id, currency) VALUES (${orgId}::uuid, ${currency})`;
  await db`INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash) VALUES (${keyId}::uuid, ${orgId}::uuid, ${`${slug}-k`}, ${rawKey.slice(0, 12)}, ${verifier(rawKey, KEY_PEPPER)})`;
  if (initialCashAtoms > 0n) {
    await creditTopup(db, quotaGuard, {
      organizationId: orgId,
      cashAtoms: initialCashAtoms,
      idempotencyKey: `seed-cash-${orgId}`,
    });
  }
  return { orgId, keyId, rawKey };
}

async function seedModel(publicId: string, channelId: string, capabilities = ["chat"]) {
  const id = fastUuidV7();
  await db`INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities, context_window, max_output_tokens) VALUES (${id}::uuid, ${publicId}, ${publicId}, 'openai', ${capabilities}, 1000000, 65536)`;
  await db`INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight) VALUES (${fastUuidV7()}::uuid, ${id}::uuid, ${channelId}::uuid, ${publicId}, 100, 100)`;
  return id;
}

async function insertPriceVersion(input: {
  modelId: string;
  operation?: string;
  side: "CUSTOMER" | "SUPPLIER";
  currency: string;
  basis?: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  rates: Record<string, { numerator: string; denominator: string }>;
  ceilings?: Record<string, string>;
  pricingSpec?: Record<string, unknown>;
}) {
  const id = fastUuidV7();
  const op = input.operation ?? "*";
  const basis = input.basis ?? "PROVIDER_USAGE";
  const ceilings = input.ceilings ?? {};
  const spec = input.pricingSpec ?? {};
  const digest = sha256(
    `${id}:${input.modelId}:${op}:${input.side}:${input.currency}:${JSON.stringify(input.rates)}:${JSON.stringify(spec)}`,
  );
  await db`
    INSERT INTO public.price_versions (id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, effective_from, source, source_digest)
    VALUES (${id}::uuid, ${input.modelId}::uuid, ${op}, ${input.side}, ${input.currency}, ${basis}, ${db.json(input.rates)}, ${db.json(ceilings)}, ${db.json(spec)}, 1, '2026-01-01T00:00:00Z'::timestamptz, 'MANUAL', ${digest})
  `;
  return id;
}

async function insertDualPrice(input: Omit<Parameters<typeof insertPriceVersion>[0], "side">) {
  const supCardId = await insertPriceVersion({ ...input, side: "SUPPLIER" });
  const custCardId = await insertPriceVersion({ ...input, side: "CUSTOMER" });
  return { supCardId, custCardId };
}

async function readChargeByReqId(requestId: string): Promise<ChargeAuditRow> {
  return waitFor(async () => {
    const [row] = await db<ChargeAuditRow[]>`
      SELECT c.request_id, c.customer_currency, c.customer_cost_atoms::text,
        c.supplier_currency, c.supplier_cost_atoms::text, c.supplier_cost_usd_atoms::text,
        c.fx_rate_snapshot::text, COALESCE(ps.snapshot, c.pricing_snapshot) AS pricing_snapshot
      FROM public.usage_charges c
      LEFT JOIN public.pricing_snapshots ps ON ps.id = c.pricing_snapshot_id
      WHERE c.request_id = ${requestId}::uuid
    `;
    return row ?? null;
  }, 5_000);
}

async function postAndCharge(path: string, rawKey: string, body: Record<string, unknown>) {
  const res = await fetch(`${gatewayBaseUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  await res.arrayBuffer();
  return { res, charge: await readChargeByReqId(res.headers.get("x-request-id")!) };
}

async function assertConservationClean() {
  await gateway.deps.settlementBatcher.drain();
  const audit = await auditBillingConservation(db, quotaGuard);
  expect(audit.violations).toEqual([]);
  expect(audit.ok).toBe(true);
}

function buildOpenAiUsagePayload(b: MockBehavior) {
  const [uncached, cached, w5m, w1h] = [
    b.promptTokens ?? 100,
    b.cachedTokens ?? 0,
    b.cacheWrite5m ?? 0,
    b.cacheWrite1h ?? 0,
  ];
  const writeTotal = w5m + w1h;
  const promptTotal = uncached + cached + writeTotal;
  const comp = b.completionTokens ?? 50;
  const details: Record<string, unknown> = {};
  if (cached > 0) details.cached_tokens = cached;
  if (writeTotal > 0) {
    details.cache_creation_input_tokens = writeTotal;
    details.cache_creation = { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h };
  }
  const compDetails: Record<string, unknown> = {};
  if (b.reasoningTokens !== undefined) compDetails.reasoning_tokens = b.reasoningTokens;
  return {
    prompt_tokens: promptTotal,
    completion_tokens: comp,
    total_tokens: promptTotal + comp,
    ...(Object.keys(details).length > 0 ? { prompt_tokens_details: details } : {}),
    ...(Object.keys(compDetails).length > 0 ? { completion_tokens_details: compDetails } : {}),
  };
}

beforeAll(async () => {
  infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-mc-",
    pgUser: "v6_mc_pg",
    dbName: "stg_v6_mc",
  });
  db = infra.db;
  quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: REDIS_PREFIX,
    defaultGwId: "gw-mc",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const encoder = new TextEncoder();
  upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      if (url.pathname.endsWith("/chat/completions")) {
        const snap = nextMock;
        const usage = buildOpenAiUsagePayload(snap);
        if (body.stream === true) {
          const mkChunk = (delta: Record<string, unknown>, finish: string | null) =>
            encoder.encode(
              `data: ${JSON.stringify({ id: "chatcmpl-stream-mc", object: "chat.completion.chunk", created: 1700000000, model: body.model ?? "mock", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
            );
          return new Response(
            new ReadableStream({
              async start(controller) {
                controller.enqueue(mkChunk({ role: "assistant", content: "Part 1 " }, null));
                await Bun.sleep(10);
                snap.onMidStream?.();
                controller.enqueue(mkChunk({ content: "Part 2" }, "stop"));
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ id: "chatcmpl-stream-mc", object: "chat.completion.chunk", created: 1700000000, model: body.model ?? "mock", choices: [], usage })}\n\n`,
                  ),
                );
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                controller.close();
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } },
          );
        }
        return Response.json({
          id: "chatcmpl-mc-1",
          object: "chat.completion",
          created: 1700000000,
          model: body.model ?? "mock",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: snap.completionTokens === 0 ? "" : "ok" },
              finish_reason: "stop",
            },
          ],
          usage,
        });
      }
      if (url.pathname.endsWith("/images/generations")) {
        const count = Math.max(1, Number(body.n ?? 1));
        return Response.json({
          created: 1700000000,
          data: Array.from({ length: count }, (_, i) => ({
            url: `https://cdn.example.invalid/img-${i}.png`,
          })),
        });
      }
      if (url.pathname.endsWith("/videos")) {
        return Response.json({
          id: "vid-mc-1",
          object: "video",
          status: "completed",
          seconds: String(body.seconds ?? "5"),
        });
      }
      if (url.pathname.endsWith("/audio/speech")) {
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]), {
          status: 200,
          headers: { "content-type": "audio/mpeg" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);
  openaiChannelId = fastUuidV7();
  qwenChannelId = fastUuidV7();
  const [openaiKeyId, qwenKeyId] = [fastUuidV7(), fastUuidV7()];
  const baseUrl = `http://127.0.0.1:${upstreamServer.port}`;
  await db`INSERT INTO public.channels (id, name, provider_preset, base_url, priority, weight) VALUES (${openaiChannelId}::uuid, 'mc-openai', 'openai', ${baseUrl}, 100, 100), (${qwenChannelId}::uuid, 'mc-qwen', 'qwen', ${baseUrl}, 100, 100)`;
  await db`INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint) VALUES (${openaiKeyId}::uuid, ${openaiChannelId}::uuid, 'k1', ${encryptWithKeyring("sk-o", keyring, `channel_key:${openaiChannelId}:${openaiKeyId}`)}, 'sk-o'), (${qwenKeyId}::uuid, ${qwenChannelId}::uuid, 'k1', ${encryptWithKeyring("sk-q", keyring, `channel_key:${qwenChannelId}:${qwenKeyId}`)}, 'sk-q')`;
  await db`INSERT INTO public.currencies (code, name, symbol, decimals, minor_digits, kind, settlement_enabled, fiat_payment_enabled) VALUES ('EUR', 'Euro', '€', 9, 2, 'FIAT', true, true) ON CONFLICT (code) DO NOTHING`;
  await db`INSERT INTO public.fx_rate_versions (base_currency, quote_currency, rate_numerator, rate_denominator, effective_from, source_digest) VALUES ('CNY', 'EUR', 128, 1000, '2026-01-01T00:00:00Z'::timestamptz, ${sha256("seed:CNY:EUR:128:1000")})`;

  gateway = createGatewayApp({
    db,
    quotaGuard,
    nowMs: () => clockMs,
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
  gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  gatewayBaseUrl = `http://127.0.0.1:${gatewayServer.port}`;
});

afterAll(async () => {
  if (gatewayServer) gatewayServer.stop(true);
  if (gateway) await gateway.close().catch(() => undefined);
  if (upstreamServer) upstreamServer.stop(true);
  if (quotaGuard) await quotaGuard.close().catch(() => undefined);
  if (infra) await infra.stop();
});

describe("T6.2 Golden Verification Vectors V1, V2, V3 + B7 multi-currency conservation", () => {
  test("V1-1..V1-8 + B7: FX topups, native & cross-currency rating (CNY/USD/POINTS/EUR), currency lock, rollups, conservation", async () => {
    const usdTopupOrg = await seedOrgWithKey("v1-topup-usd", "USD", 0n);
    const ptsTopupOrg = await seedOrgWithKey("v1-topup-pts", "POINTS", 0n);
    const wechatKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const payments = createPaymentsService({
      db,
      quotaGuard,
      adapters: {
        alipay: createAlipayAdapter({
          appId: "2026000100020003",
          sellerId: "2088100000000001",
          privateKeyPem: alipayPrivPem,
          alipayPublicKeyPem: alipayPubPem,
          notifyUrl: "https://gw.example.invalid/alipay",
        }),
        wechat: createWechatAdapter({
          appId: "wx1234567890abcdef",
          mchId: "1900000109",
          merchantSerialNo: "SERIAL001",
          merchantPrivateKeyPem: wechatKey.privateKey
            .export({ type: "pkcs8", format: "pem" })
            .toString(),
          apiV3Key: "0123456789abcdef0123456789abcdef",
          platformPublicKeys: {
            PLAT001: wechatKey.publicKey.export({ type: "spki", format: "pem" }).toString(),
          },
          notifyUrl: "https://gw.example.invalid/wechat",
          http: {
            allowPrivate: true,
            fetchFn: async () => Response.json({ code_url: "weixin://wxpay/bizpayurl?pr=v12test" }),
          },
        }),
      },
    });

    const v11Order = await payments.createTopupOrder("alipay", {
      organizationId: usdTopupOrg.orgId,
      fiatCurrency: "CNY",
      fiatAmountCents: 7250,
    });
    expect(v11Order.order.credit_atoms).toBe("10000000000");
    expect(v11Order.order.fx_rate_snapshot).toBe("100/725");
    expect(v11Order.order.fx_rate_version_id).toBeTruthy();
    const v11Paid = await payments.handleWebhook(
      "alipay",
      signAlipayForm({
        app_id: "2026000100020003",
        seller_id: "2088100000000001",
        out_trade_no: v11Order.order.id,
        trade_no: "ALI_V11",
        trade_status: "TRADE_SUCCESS",
        total_amount: "72.50",
      }),
      new Headers(),
    );
    expect(v11Paid.applied).toBe(true);
    expect((await quotaGuard.inspectOrgState(usdTopupOrg.orgId))?.availAtoms).toBe(10_000_000_000n);

    const v12Order = await payments.createTopupOrder("wechat", {
      organizationId: ptsTopupOrg.orgId,
      fiatCurrency: "CNY",
      fiatAmountCents: 725,
    });
    expect(v12Order.order.credit_atoms).toBe("1000000000");
    expect(v12Order.order.fx_rate_snapshot).toBe("4000/29");
    expect(v12Order.order.fx_rate_version_id).toBeTruthy();

    const dsModelId = await seedModel("deepseek-v3-cny", openaiChannelId);
    const { supCardId, custCardId } = await insertDualPrice({
      modelId: dsModelId,
      currency: "CNY",
      rates: {
        input_tokens: rat("2000"),
        cached_input_tokens: rat("40"),
        output_tokens: rat("8000"),
      },
    });
    await gateway.deps.snapshotStore.reload();

    const [cnyOrg, usdOrg, ptsOrg, eurOrg] = await Promise.all([
      seedOrgWithKey("v1-cny", "CNY", 50_000_000_000n),
      seedOrgWithKey("v1-usd", "USD", 50_000_000_000n),
      seedOrgWithKey("v1-pts", "POINTS", 50_000_000_000n),
      seedOrgWithKey("v1-eur", "EUR", 50_000_000_000n),
    ]);

    nextMock = { promptTokens: 123_456, cachedTokens: 50_000, completionTokens: 7_890 };
    const runV1Call = (rawKey: string) =>
      postAndCharge("/v1/chat/completions", rawKey, {
        model: "deepseek-v3-cny",
        messages: [{ role: "user", content: "hello" }],
      });

    const rCny = await runV1Call(cnyOrg.rawKey);
    expect(rCny.charge.customer_cost_atoms).toBe("312032000");
    expect(rCny.charge.supplier_currency).toBe("CNY");
    expect(rCny.charge.supplier_cost_atoms).toBe("312032000");
    expect(rCny.charge.supplier_cost_usd_atoms).toBe("43038897");
    expect(rCny.charge.pricing_snapshot?.rc).toBe(custCardId);
    expect(rCny.charge.pricing_snapshot?.sc).toBe(supCardId);
    expect(rCny.charge.pricing_snapshot?.fx).toBeUndefined();

    const rUsd = await runV1Call(usdOrg.rawKey);
    expect(rUsd.charge.customer_cost_atoms).toBe("43038897");
    expect(rUsd.charge.pricing_snapshot?.fx).toBeTruthy();

    const rPts = await runV1Call(ptsOrg.rawKey);
    expect(rPts.charge.customer_cost_atoms).toBe("43038897");
    expect(rPts.charge.pricing_snapshot?.fx).toBeTruthy();

    const rEur = await runV1Call(eurOrg.rawKey);
    expect(rEur.charge.customer_cost_atoms).toBe("39940096");
    expect(rEur.charge.pricing_snapshot?.fx).toBeTruthy();
    expect(rEur.res.headers.get("x-gateway-cost-currency")).toBe("EUR");
    expect(rEur.res.headers.get("x-gateway-cost-decimal")).toBe("0.039940096");

    const switchOrg = await seedOrgWithKey("v1-switch", "USD", 0n);
    const switched = await switchOrganizationCurrency(db, quotaGuard, {
      organizationId: switchOrg.orgId,
      newCurrency: "CNY",
    });
    expect(switched.changed).toBe(true);
    expect(switched.previousCurrency).toBe("USD");
    expect(switched.newCurrency).toBe("CNY");
    expect(switched.snapshot.currency).toBe("CNY");
    const [orgAfterSwitch] = await db<
      { settlement_currency: string; wallet_currency: string }[]
    >`SELECT o.settlement_currency, w.currency AS wallet_currency FROM public.organizations o JOIN public.wallets w ON w.organization_id = o.id WHERE o.id = ${switchOrg.orgId}::uuid`;
    expect(orgAfterSwitch).toEqual({ settlement_currency: "CNY", wallet_currency: "CNY" });

    await grantCredit(db, quotaGuard, {
      organizationId: switchOrg.orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 1n,
      idempotencyKey: `v18-lock-${switchOrg.orgId}`,
    });
    for (let i = 0; i < 10; i++) {
      let caught: unknown;
      try {
        await switchOrganizationCurrency(db, quotaGuard, {
          organizationId: switchOrg.orgId,
          newCurrency: "USD",
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BillingError);
      expect((caught as BillingError).code).toBe("CURRENCY_LOCKED");
      expect((caught as BillingError).httpStatus).toBe(409);
    }
    let rawSqlRejected = false;
    try {
      await db`UPDATE public.organizations SET settlement_currency = 'USD' WHERE id = ${switchOrg.orgId}::uuid`;
    } catch {
      rawSqlRejected = true;
    }
    expect(rawSqlRejected).toBe(true);

    await Promise.all(
      [cnyOrg, usdOrg, ptsOrg, eurOrg].flatMap((o) =>
        Array.from({ length: 4 }, () => runV1Call(o.rawKey)),
      ),
    );
    await gateway.deps.settlementBatcher.drain();
    await drainUsageDailyRollups(db, 100);

    const chargeTotals = await db<{ customer_currency: string; c: string }[]>`
      SELECT customer_currency, sum(customer_cost_atoms)::text AS c
      FROM public.usage_charges GROUP BY customer_currency ORDER BY customer_currency ASC
    `;
    const rollupTotals = await db<{ customer_currency: string; c: string }[]>`
      SELECT customer_currency, sum(customer_cost_atoms)::text AS c
      FROM public.usage_daily_rollups GROUP BY customer_currency ORDER BY customer_currency ASC
    `;
    expect(rollupTotals).toEqual(chargeTotals);
    expect(chargeTotals.map((r) => r.customer_currency)).toEqual(["CNY", "EUR", "POINTS", "USD"]);
    await assertConservationClean();
  });

  test("V2-1..V2-6: 26-dim cache/reasoning, image matrix, video quantizer, audio chars, cliff tiering, min/max clamps", async () => {
    const usdOrg = await seedOrgWithKey("v2-usd", "USD", 500_000_000_000n);
    const cnyOrg = await seedOrgWithKey("v2-cny", "CNY", 500_000_000_000n);

    const [m21, m22, m23, m24, m25, m26] = await Promise.all([
      seedModel("v2-reason-cache", qwenChannelId),
      seedModel("v2-img-matrix", openaiChannelId, ["images"]),
      seedModel("v2-video-quant", openaiChannelId, ["videos"]),
      seedModel("v2-tts-chars", openaiChannelId, ["audio"]),
      seedModel("v2-cliff", openaiChannelId),
      seedModel("v2-clamp", openaiChannelId),
    ]);

    await insertDualPrice({
      modelId: m21,
      currency: "USD",
      rates: {
        input_tokens: rat("3000"),
        cached_input_tokens: rat("300"),
        cache_write_5m_tokens: rat("3750"),
        cache_write_1h_tokens: rat("6000"),
        output_tokens: rat("15000"),
      },
      pricingSpec: { reasoning_rate: rat("20000") },
    });
    await insertDualPrice({
      modelId: m22,
      operation: "images",
      currency: "USD",
      rates: {},
      ceilings: { images: "10" },
      pricingSpec: {
        matrix: [
          { match: { size: "1024x1024", quality: "low" }, rates: { images: rat("11000000") } },
          { match: { size: "1024x1024", quality: "high" }, rates: { images: rat("167000000") } },
          { match: { size: "1024x1536", quality: "high" }, rates: { images: rat("250000000") } },
        ],
      },
    });
    await insertDualPrice({
      modelId: m23,
      operation: "videos",
      currency: "CNY",
      rates: {},
      ceilings: { video_seconds: "60" },
      pricingSpec: {
        matrix: [
          {
            match: { resolution: "1080p", has_audio: true },
            rates: { video_seconds: rat("1500000000") },
            quantizers: { video_seconds: { min_units: "5", step: "1" } },
          },
        ],
      },
    });
    await insertDualPrice({
      modelId: m24,
      operation: "speech",
      currency: "CNY",
      basis: "INPUT_CHARACTERS",
      rates: { characters: rat("15000") },
      ceilings: { characters: "100000" },
    });
    await insertDualPrice({
      modelId: m25,
      currency: "USD",
      rates: {},
      ceilings: { input_tokens: "1000000", cached_input_tokens: "1000000", output_tokens: "65536" },
      pricingSpec: {
        cliff: {
          driver: ["input_tokens", "cached_input_tokens"],
          tiers: [
            {
              min_driver: "0",
              rates: { input_tokens: rat("3000"), output_tokens: rat("15000") },
            },
            {
              min_driver: "200001",
              rates: { input_tokens: rat("6000"), output_tokens: rat("22500") },
            },
          ],
        },
      },
    });
    await insertDualPrice({
      modelId: m26,
      currency: "CNY",
      rates: { input_tokens: rat("2000"), output_tokens: rat("0") },
      pricingSpec: { min_charge_atoms: "5000000", max_charge_atoms: "500000000" },
    });
    await gateway.deps.snapshotStore.reload();

    nextMock = {
      promptTokens: 10_000,
      cachedTokens: 40_000,
      cacheWrite5m: 2_000,
      cacheWrite1h: 1_000,
      completionTokens: 5_000,
      reasoningTokens: 2_000,
    };
    const r21 = await postAndCharge("/v1/chat/completions", usdOrg.rawKey, {
      model: "v2-reason-cache",
      messages: [{ role: "user", content: "v2-1" }],
    });
    expect(r21.charge.customer_cost_atoms).toBe("140500000");

    for (const [body, expected] of [
      [
        { model: "v2-img-matrix", prompt: "cat", n: 2, size: "1024x1024", quality: "high" },
        "334000000",
      ],
      [
        { model: "v2-img-matrix", prompt: "dog", n: 1, size: "1024x1536", quality: "high" },
        "250000000",
      ],
    ] as const) {
      const { charge } = await postAndCharge("/v1/images/generations", usdOrg.rawKey, body);
      expect(charge.customer_cost_atoms).toBe(expected);
    }

    for (const [sec, expected] of [
      ["3", "7500000000"],
      ["5.2", "9000000000"],
      ["10", "15000000000"],
    ] as const) {
      const { charge } = await postAndCharge("/v1/videos", cnyOrg.rawKey, {
        model: "v2-video-quant",
        prompt: "rocket",
        resolution: "1080p",
        has_audio: true,
        seconds: sec,
      });
      expect(charge.customer_cost_atoms).toBe(expected);
    }

    const r24 = await postAndCharge("/v1/audio/speech", cnyOrg.rawKey, {
      model: "v2-tts-chars",
      input: "a".repeat(1_250),
      voice: "alloy",
    });
    expect(r24.charge.customer_cost_atoms).toBe("18750000");

    for (const [promptTokens, expectedCost, expectedTier] of [
      [200_000, "615000000", 0],
      [200_001, "1222506000", 1],
    ] as const) {
      nextMock = { promptTokens, completionTokens: 1_000 };
      const { charge } = await postAndCharge("/v1/chat/completions", usdOrg.rawKey, {
        model: "v2-cliff",
        messages: [{ role: "user", content: "cliff" }],
      });
      expect(charge.customer_cost_atoms).toBe(expectedCost);
      expect(charge.pricing_snapshot?.tier).toBe(expectedTier);
    }

    for (const [promptTokens, expectedCost] of [
      [100, "5000000"],
      [300_000, "500000000"],
    ] as const) {
      nextMock = { promptTokens, completionTokens: 0 };
      const { charge } = await postAndCharge("/v1/chat/completions", cnyOrg.rawKey, {
        model: "v2-clamp",
        messages: [{ role: "user", content: "clamp" }],
      });
      expect(charge.customer_cost_atoms).toBe(expectedCost);
    }

    await assertConservationClean();
  });

  test("V3-1..V3-8: exact second-boundary peak/off-peak, cross-boundary stream lock, cross-midnight, BEST_FOR_CUSTOMER & EXCLUSIVE", async () => {
    const [v3BaseOrg, v3StackOrg, v3ExclOrg] = await Promise.all([
      seedOrgWithKey("v3-base", "CNY", 500_000_000_000n),
      seedOrgWithKey("v3-stack", "CNY", 500_000_000_000n),
      seedOrgWithKey("v3-excl", "CNY", 500_000_000_000n),
    ]);
    const dsRates = {
      input_tokens: rat("2000"),
      cached_input_tokens: rat("40"),
      output_tokens: rat("8000"),
    };
    const [mOffPeak, mMidnight, mStack, mExcl] = await Promise.all([
      seedModel("v3-offpeak", openaiChannelId),
      seedModel("v3-midnight", openaiChannelId),
      seedModel("v3-stack", openaiChannelId),
      seedModel("v3-excl", openaiChannelId),
    ]);
    for (const modelId of [mOffPeak, mMidnight, mStack, mExcl]) {
      await insertDualPrice({ modelId, currency: "CNY", rates: dsRates });
    }

    const offPeakWindow = [{ timezone: "Asia/Shanghai", start_minute: 30, end_minute: 510 }];
    const [offPeakModId, stackProdModId, stackPromoAId, stackOverrideBId] = [
      fastUuidV7(),
      fastUuidV7(),
      fastUuidV7(),
      fastUuidV7(),
    ];
    await db`
      INSERT INTO public.pricing_modifiers (
        id, name, layer, kind, stacking, priority, enabled, time_windows, match,
        multiplier_numerator, multiplier_denominator
      )
      VALUES
        (${offPeakModId}::uuid, 'v3-offpeak-half', 'PRODUCT', 'MULTIPLIER', 'MULTIPLY', 10, true, ${db.json(offPeakWindow)}, ${db.json({ side: "CUSTOMER", model: "v3-offpeak" })}, 1, 2),
        (${fastUuidV7()}::uuid, 'v3-midnight-08x', 'PRODUCT', 'MULTIPLIER', 'MULTIPLY', 10, true, ${db.json(
          [
            { timezone: "Asia/Shanghai", days_of_week: [5], start_minute: 1320, end_minute: 1440 },
            { timezone: "Asia/Shanghai", days_of_week: [6], start_minute: 0, end_minute: 360 },
          ],
        )}, ${db.json({ side: "CUSTOMER", model: "v3-midnight" })}, 4, 5),
        (${stackProdModId}::uuid, 'v3-stack-prod', 'PRODUCT', 'MULTIPLIER', 'MULTIPLY', 10, true, ${db.json(offPeakWindow)}, ${db.json({ side: "CUSTOMER", model: "v3-stack" })}, 1, 2),
        (${stackPromoAId}::uuid, 'v3-stack-promo-a', 'COMMERCIAL', 'MULTIPLIER', 'BEST_FOR_CUSTOMER', 10, true, ${db.json([])}, ${db.json({ side: "CUSTOMER", model: "v3-stack" })}, 4, 5),
        (${fastUuidV7()}::uuid, 'v3-excl-winner', 'COMMERCIAL', 'MULTIPLIER', 'EXCLUSIVE', 10, true, ${db.json([])}, ${db.json({ side: "CUSTOMER", model: "v3-excl", organization_id: v3ExclOrg.orgId })}, 9, 10),
        (${fastUuidV7()}::uuid, 'v3-excl-loser', 'COMMERCIAL', 'MULTIPLIER', 'MULTIPLY', 20, true, ${db.json([])}, ${db.json({ side: "CUSTOMER", model: "v3-excl", organization_id: v3ExclOrg.orgId })}, 1, 2)
    `;
    await db`
      INSERT INTO public.org_pricing_overrides (id, organization_id, model_id, operation, override_kind, multiplier_numerator, multiplier_denominator, enabled)
      VALUES (${stackOverrideBId}::uuid, ${v3StackOrg.orgId}::uuid, ${mStack}::uuid, '*', 'MULTIPLIER', 7, 10, true)
    `;
    await gateway.deps.snapshotStore.reload();

    const callV3 = async (model: string, rawKey: string, iso: string, stream = false) => {
      clockMs = Date.parse(iso);
      nextMock = {
        promptTokens: 100_000,
        cachedTokens: 50_000,
        completionTokens: 25_000,
        ...(stream
          ? {
              onMidStream: () => {
                clockMs = Date.parse("2026-06-15T08:30:10+08:00");
              },
            }
          : {}),
      };
      const { charge } = await postAndCharge("/v1/chat/completions", rawKey, {
        model,
        ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
        messages: [{ role: "user", content: "v3" }],
      });
      return charge;
    };

    expect(
      (await callV3("v3-offpeak", v3BaseOrg.rawKey, "2026-06-15T00:29:59+08:00"))
        .customer_cost_atoms,
    ).toBe("402000000");
    const v32 = await callV3("v3-offpeak", v3BaseOrg.rawKey, "2026-06-15T00:30:00+08:00");
    expect(v32.customer_cost_atoms).toBe("201000000");
    expect(v32.pricing_snapshot?.mods).toEqual([offPeakModId]);
    expect(
      (await callV3("v3-offpeak", v3BaseOrg.rawKey, "2026-06-15T08:29:59+08:00"))
        .customer_cost_atoms,
    ).toBe("201000000");
    expect(
      (await callV3("v3-offpeak", v3BaseOrg.rawKey, "2026-06-15T08:30:00+08:00"))
        .customer_cost_atoms,
    ).toBe("402000000");

    const v35 = await callV3("v3-offpeak", v3BaseOrg.rawKey, "2026-06-15T08:29:55+08:00", true);
    expect(clockMs).toBe(Date.parse("2026-06-15T08:30:10+08:00"));
    expect(v35.customer_cost_atoms).toBe("201000000");

    for (const [iso, expected] of [
      ["2026-06-19T21:59:59+08:00", "402000000"],
      ["2026-06-19T22:00:00+08:00", "321600000"],
      ["2026-06-19T23:59:59+08:00", "321600000"],
      ["2026-06-20T00:00:00+08:00", "321600000"],
      ["2026-06-20T05:59:59+08:00", "321600000"],
      ["2026-06-20T06:00:00+08:00", "402000000"],
    ] as const) {
      expect((await callV3("v3-midnight", v3BaseOrg.rawKey, iso)).customer_cost_atoms).toBe(
        expected,
      );
    }

    const v37 = await callV3("v3-stack", v3StackOrg.rawKey, "2026-06-15T02:00:00+08:00");
    expect(v37.customer_cost_atoms).toBe("140700000");
    expect(v37.pricing_snapshot?.mods).toEqual([stackProdModId, stackOverrideBId]);

    const v38 = await callV3("v3-excl", v3ExclOrg.rawKey, "2026-06-15T12:00:00+08:00");
    expect(v38.customer_cost_atoms).toBe("361800000");

    await assertConservationClean();
  });
});
