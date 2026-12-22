import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import {
  auditBillingConservation,
  createRedisQuotaGuard,
  drainUsageDailyRollups,
  type QuotaGuard,
} from "@gateway/billing";
import { publicInferencePaths } from "@gateway/contracts";
import type { SQL } from "bun";
import { Hono } from "hono";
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
import { createMockApp } from "../../apps/mock-providers/src/app.ts";
import { assertChannelJsonbCrud } from "./v6-subdomain-r2-cases.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const KEY_PEPPER = "v6-quickstart-pepper";
const REDIS_PREFIX = "stg_qs";
const STRIPE_WEBHOOK_SECRET = "whsec_quickstart_test_secret";

const rsaOpts = {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki" as const, format: "pem" as const },
  privateKeyEncoding: { type: "pkcs8" as const, format: "pem" as const },
};
const alipayMerchantKeys = generateKeyPairSync("rsa", rsaOpts);
const alipayPlatformKeys = generateKeyPairSync("rsa", rsaOpts);

function extractCookie(response: Response, cookieName: string): string {
  for (const raw of response.headers.getSetCookie()) {
    const first = raw.split(";", 1)[0]?.trim() ?? "";
    if (first.startsWith(`${cookieName}=`)) return first;
  }
  throw new Error(`Missing Set-Cookie ${cookieName}`);
}

function buildStripeSignedWebhook(event: Record<string, unknown>): {
  rawBody: string;
  signature: string;
} {
  const rawBody = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", STRIPE_WEBHOOK_SECRET)
    .update(`${ts}.${rawBody}`, "utf8")
    .digest("hex");
  return { rawBody, signature: `t=${ts},v1=${sig}` };
}

function signAlipayNotify(params: Record<string, string>): string {
  const canonical = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${params[k]!}`)
    .join("&");
  const sign = createSign("RSA-SHA256")
    .update(canonical, "utf8")
    .sign(alipayPlatformKeys.privateKey, "base64");
  return new URLSearchParams({ ...params, sign, sign_type: "RSA2" }).toString();
}

let infra: Awaited<ReturnType<typeof startIsolatedPgRedis>> | null = null;
let db!: SQL;
let quotaGuard!: QuotaGuard;
let mockUpstreamServer!: ReturnType<typeof Bun.serve>;
let externalMockServer!: ReturnType<typeof Bun.serve>;
let gateway!: GatewayInstance;
let gatewayServer!: ReturnType<typeof Bun.serve>;
let consoleApps!: ConsoleAppsInstance;
let clientServer!: ReturnType<typeof Bun.serve>;
let adminServer!: ReturnType<typeof Bun.serve>;

let gatewayOrigin = "";
let clientOrigin = "";
let adminOrigin = "";
let externalMockOrigin = "";
let stripeRefundStatus: "pending" | "succeeded" = "pending";

function postJson(origin: string, path: string, body: unknown, cookie?: string) {
  return fetch(`${origin}${path}`, {
    method: "POST",
    headers: {
      ...(cookie ? { cookie } : {}),
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-qs-",
    pgUser: "stg_qs",
    dbName: "stg_qs_test",
  });
  db = infra.db;
  quotaGuard = createRedisQuotaGuard(infra.redisUrl, { keyPrefix: REDIS_PREFIX });

  const mockUpstream = createMockApp("mock-qs-control");
  mockUpstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: mockUpstream.app.fetch,
  });

  const extApp = new Hono();
  let stripeSessionSeq = 0;
  let stripeRefundSeq = 0;
  extApp.post("/stripe/v1/checkout/sessions", (c) => {
    const id = `cs_test_${++stripeSessionSeq}`;
    return c.json({ id, url: `https://checkout.stripe.test/pay/${id}` });
  });
  extApp.get("/stripe/v1/checkout/sessions/:id", (c) =>
    c.json({ id: c.req.param("id"), payment_intent: `pi_${c.req.param("id")}` }),
  );
  extApp.post("/stripe/v1/refunds", (c) =>
    c.json({ id: `re_qs_${++stripeRefundSeq}`, status: stripeRefundStatus }),
  );
  extApp.get("/openrouter/models", (c) =>
    c.json({
      data: [
        {
          id: "gpt-4o-mini",
          name: "GPT-4o Mini",
          context_length: 128000,
          pricing: {
            prompt: "0.00000025",
            completion: "0.000001",
          },
        },
      ],
    }),
  );
  externalMockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: extApp.fetch });
  externalMockOrigin = `http://127.0.0.1:${externalMockServer.port}`;

  gateway = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: REDIS_PREFIX,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
    }),
  });
  await gateway.start();
  gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  gatewayOrigin = `http://127.0.0.1:${gatewayServer.port}`;

  const clientHolder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const adminHolder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const clientPort = clientHolder.port!;
  const adminPort = adminHolder.port!;
  await Promise.all([clientHolder.stop(true), adminHolder.stop(true)]);
  clientOrigin = `http://127.0.0.1:${clientPort}`;
  adminOrigin = `http://127.0.0.1:${adminPort}`;

  consoleApps = createConsoleApps({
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
      STRIPE_SECRET_KEY: "sk_test_quickstart",
      STRIPE_WEBHOOK_SECRET,
      STRIPE_API_BASE_URL: `${externalMockOrigin}/stripe`,
      ALIPAY_APP_ID: "2026000000000001",
      ALIPAY_SELLER_ID: "2088000000000001",
      ALIPAY_PRIVATE_KEY_PEM: alipayMerchantKeys.privateKey,
      ALIPAY_PUBLIC_KEY_PEM: alipayPlatformKeys.publicKey,
      ALIPAY_GATEWAY_URL: `${externalMockOrigin}/alipay`,
    }),
  });
  await consoleApps.start();
  clientServer = Bun.serve({
    hostname: "127.0.0.1",
    port: clientPort,
    fetch: consoleApps.clientApp.fetch,
  });
  adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: consoleApps.adminApp.fetch,
  });
});

afterAll(async () => {
  await Promise.allSettled([
    clientServer?.stop(true),
    adminServer?.stop(true),
    gatewayServer?.stop(true),
    mockUpstreamServer?.stop(true),
    externalMockServer?.stop(true),
  ]);
  await consoleApps?.close().catch(() => undefined);
  await gateway?.close().catch(() => undefined);
  await quotaGuard?.close().catch(() => undefined);
  await infra?.stop().catch(() => undefined);
});

describe("Dimension A2, E1, E3: 60s Quickstart, Pricing Sync, Payment Webhooks, Refunds & Conservation", () => {
  let adminCookie = "";
  let bootstrappedModelId = "";
  let devCookie = "";
  let devOrgId = "";
  let devApiKey = "";

  test("A2: fresh DB quickstart bootstrap configures channel+key+model+pricing and serves first gateway inference < 180s", async () => {
    const startedAt = performance.now();

    const preStatusRes = await fetch(`${adminOrigin}/admin/v1/quickstart/status`);
    expect(preStatusRes.status).toBe(200);
    expect(await preStatusRes.json()).toEqual({
      initialized: false,
      has_super_admin: false,
      has_channel: false,
      has_model: false,
    });

    const bootstrapRes = await fetch(`${adminOrigin}/admin/v1/quickstart/bootstrap`, {
      method: "POST",
      headers: {
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        admin_email: "operator@example.com",
        admin_password: "OperatorPassword123!",
        admin_name: "Operator",
        channel_name: "openai-primary",
        provider_preset: "openai",
        base_url: `http://127.0.0.1:${mockUpstreamServer.port}/openai`,
        api_key: "sk-upstream-quickstart-key",
        models: [
          {
            public_id: "gpt-4o-mini",
            upstream_model_id: "gpt-4o-mini",
            display_name: "GPT-4o Mini",
            supplier_rates_usd: { input: "0.15", output: "0.6" },
            customer_rates_usd: { input: "0.2", output: "0.8" },
          },
        ],
        create_demo_api_key: true,
        initial_grant_atoms: "5000000000",
      }),
    });
    expect(bootstrapRes.status).toBe(201);
    adminCookie = extractCookie(bootstrapRes, "stg_admin_session");
    const bootstrapBody = (await bootstrapRes.json()) as {
      models: { id: string; public_id: string }[];
      demo_api_key: { secret_key: string } | null;
    };
    bootstrappedModelId = bootstrapBody.models[0]!.id;
    const demoKey = bootstrapBody.demo_api_key!.secret_key;

    const postStatusRes = await fetch(`${adminOrigin}/admin/v1/quickstart/status`);
    expect(await postStatusRes.json()).toEqual({
      initialized: true,
      has_super_admin: true,
      has_channel: true,
      has_model: true,
    });

    const unauthSecondBootstrap = await fetch(`${adminOrigin}/admin/v1/quickstart/bootstrap`, {
      method: "POST",
      headers: {
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        channel_name: "unauthorized-channel",
        provider_preset: "openai",
        api_key: "sk-nope",
        models: [{ public_id: "x", upstream_model_id: "x" }],
      }),
    });
    expect(unauthSecondBootstrap.status).toBe(401);

    const firstInferenceRes = await waitFor(async () => {
      const r = await fetch(`${gatewayOrigin}${publicInferencePaths.chat}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${demoKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: "hello quickstart" }],
        }),
      });
      return r.status === 200 ? r : null;
    }, 8_000);
    expect(firstInferenceRes.status).toBe(200);
    const elapsedMs = performance.now() - startedAt;
    expect(elapsedMs).toBeLessThan(180_000);
  });

  test("E1: presets catalog exposes >= 25 providers and community pricing sync previews & applies atomically", async () => {
    const presetsRes = await fetch(`${adminOrigin}/admin/v1/providers/presets`, {
      headers: { cookie: adminCookie },
    });
    expect(presetsRes.status).toBe(200);
    const presetsBody = (await presetsRes.json()) as { items: unknown[]; total: number };
    expect(presetsBody.total).toBeGreaterThanOrEqual(25);

    const previewRes = await fetch(`${adminOrigin}/admin/v1/pricing/sync/preview`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: "openrouter",
        catalog_url: `${externalMockOrigin}/openrouter/models`,
        markup_bps: 2000,
      }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      summary: { updated: number };
      items: {
        public_id: string;
        model_id: string;
        status: string;
        proposed_supplier_rates_usd: Record<string, string>;
        proposed_customer_rates_usd: Record<string, string>;
      }[];
    };
    expect(preview.summary.updated).toBe(1);
    const item = preview.items[0]!;
    expect(item.model_id).toBe(bootstrappedModelId);
    expect(item.proposed_supplier_rates_usd.input).toBe("0.25");
    expect(item.proposed_customer_rates_usd.input).toBe("0.3");

    const applyRes = await fetch(`${adminOrigin}/admin/v1/pricing/sync/apply`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        source: "openrouter",
        markup_bps: 2000,
        entries: [
          {
            model_id: item.model_id,
            supplier_rates_usd: item.proposed_supplier_rates_usd,
            customer_rates_usd: item.proposed_customer_rates_usd,
          },
        ],
      }),
    });
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as {
      applied_count: number;
      entries: { version: number; source: string }[];
    };
    expect(applied.applied_count).toBe(1);
    expect(applied.entries[0]!.version).toBe(2);
    expect(applied.entries[0]!.source).toBe("SYNC");
  });

  test("E3 HTTP: Stripe & Alipay webhooks credit wallet, export CSV invoices, lock org currency, and handle admin refunds + I1-I6 conservation", async () => {
    const regRes = await fetch(`${clientOrigin}/api/v1/auth/register`, {
      method: "POST",
      headers: {
        origin: clientOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: "customer@example.com",
        password: "CustomerPassword123!",
        name: "Customer",
        settlement_currency: "USD",
      }),
    });
    expect(regRes.status).toBe(201);
    devCookie = extractCookie(regRes, "stg_client_session");
    devOrgId = ((await regRes.json()) as { organization: { id: string } }).organization.id;

    const patchDevOrg = (body: unknown) =>
      fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}`, {
        method: "PATCH",
        headers: {
          cookie: devCookie,
          origin: clientOrigin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const switchToCnyRes = await patchDevOrg({ settlement_currency: "CNY" });
    expect(switchToCnyRes.status).toBe(200);
    expect(
      ((await switchToCnyRes.json()) as { organization: { settlement_currency: string } })
        .organization.settlement_currency,
    ).toBe("CNY");
    expect((await patchDevOrg({ settlement_currency: "USD" })).status).toBe(200);

    const stripeOrderRes = await fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}/orders/topup`, {
      method: "POST",
      headers: {
        cookie: devCookie,
        origin: clientOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        provider: "stripe",
        fiat_currency: "USD",
        fiat_amount_cents: 1000,
      }),
    });
    expect(stripeOrderRes.status).toBe(201);
    const stripeOrder = (
      (await stripeOrderRes.json()) as { order: { id: string; external_id: string } }
    ).order;

    const stripeWh = buildStripeSignedWebhook({
      id: "evt_qs_stripe_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: stripeOrder.external_id,
          payment_status: "paid",
          amount_total: 1000,
          currency: "usd",
          metadata: { order_id: stripeOrder.id },
        },
      },
    });
    const stripeWhRes = await fetch(`${clientOrigin}/api/v1/webhooks/payments/stripe`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeWh.signature,
      },
      body: stripeWh.rawBody,
    });
    expect(stripeWhRes.status).toBe(200);

    const lockedCurrencyPatch = await patchDevOrg({ settlement_currency: "POINTS" });
    expect(lockedCurrencyPatch.status).toBe(409);
    expect(((await lockedCurrencyPatch.json()) as { error: { code: string } }).error.code).toBe(
      "currency_locked",
    );

    const alipayOrderRes = await fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}/orders/topup`, {
      method: "POST",
      headers: {
        cookie: devCookie,
        origin: clientOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        provider: "alipay",
        fiat_currency: "CNY",
        fiat_amount_cents: 725,
      }),
    });
    expect(alipayOrderRes.status).toBe(201);
    const alipayOrder = ((await alipayOrderRes.json()) as { order: { id: string } }).order;

    const alipayBody = signAlipayNotify({
      app_id: "2026000000000001",
      seller_id: "2088000000000001",
      out_trade_no: alipayOrder.id,
      trade_no: "2026122122001400001",
      total_amount: "7.25",
      trade_status: "TRADE_SUCCESS",
    });
    const alipayWhRes = await fetch(`${clientOrigin}/api/v1/webhooks/payments/alipay`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: alipayBody,
    });
    expect(alipayWhRes.status).toBe(200);
    expect(await alipayWhRes.text()).toBe("success");

    const walletRes = await fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}/wallet`, {
      headers: { cookie: devCookie },
    });
    expect(walletRes.status).toBe(200);
    const wallet = (await walletRes.json()) as {
      currency: string;
      cash_atoms: string;
      available_atoms: string;
      frozen_debt: boolean;
      debt_atoms: string;
    };
    expect(wallet.currency).toBe("USD");
    expect(BigInt(wallet.cash_atoms)).toBe(11_000_000_000n);
    expect(wallet.frozen_debt).toBe(false);
    expect(wallet.debt_atoms).toBe("0");

    const csvRes = await fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}/invoices/export.csv`, {
      headers: { cookie: devCookie },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain(stripeOrder.id);
    expect(csvText).toContain(alipayOrder.id);

    const redeemCreateRes = await fetch(`${adminOrigin}/admin/v1/redeem-codes`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        currency: "USD",
        grant_atoms: "2000000000",
        max_uses: 1,
      }),
    });
    expect(redeemCreateRes.status).toBe(201);
    const redeemCode = ((await redeemCreateRes.json()) as { code: string }).code;

    const claimRes = await fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}/redeem`, {
      method: "POST",
      headers: {
        cookie: devCookie,
        origin: clientOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ code: redeemCode }),
    });
    expect(claimRes.status).toBe(200);

    const createKeyRes = await fetch(`${clientOrigin}/api/v1/orgs/${devOrgId}/api-keys`, {
      method: "POST",
      headers: {
        cookie: devCookie,
        origin: clientOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Playground Key" }),
    });
    expect(createKeyRes.status).toBe(201);
    devApiKey = ((await createKeyRes.json()) as { secret_key: string }).secret_key;

    const playgroundRes = await postJson(
      clientOrigin,
      `/api/v1/orgs/${devOrgId}/playground/proxy`,
      {
        protocol: "chat",
        model: "gpt-4o-mini",
        api_key: devApiKey,
        body: { messages: [{ role: "user", content: "hello via playground" }] },
      },
      devCookie,
    );
    expect(playgroundRes.status).toBe(200);
    expect(playgroundRes.headers.get("x-playground-latency-ms")).toBeTruthy();

    const adminPgUnauth = await postJson(adminOrigin, "/admin/v1/playground/completions", {
      protocol: "chat",
      model: "gpt-4o-mini",
      api_key: devApiKey,
      body: { messages: [{ role: "user", content: "unauth" }] },
    });
    expect(adminPgUnauth.status).toBe(401);
    expect(adminPgUnauth.headers.has("x-playground-latency-ms")).toBe(false);

    const adminPgBadPath = await postJson(
      adminOrigin,
      "/admin/v1/playground/completions",
      { path: "/v1beta/models/%2e%2e/%2e%2e/metrics", api_key: devApiKey, body: {} },
      adminCookie,
    );
    expect(adminPgBadPath.status).toBe(400);

    const adminPgRes = await postJson(
      adminOrigin,
      "/admin/v1/playground/completions",
      {
        protocol: "chat",
        model: "gpt-4o-mini",
        api_key: devApiKey,
        stream: false,
        body: { messages: [{ role: "user", content: "hello via admin playground" }] },
      },
      adminCookie,
    );
    expect(adminPgRes.status).toBe(200);
    expect(adminPgRes.headers.get("x-playground-latency-ms")).toBeTruthy();

    const geminiSuffixRes = await postJson(
      clientOrigin,
      `/api/v1/orgs/${devOrgId}/playground/proxy`,
      {
        protocol: "gemini",
        model: "gemini-2.5-pro:floor",
        api_key: devApiKey,
        stream: false,
        body: { contents: [{ role: "user", parts: [{ text: "hello suffix" }] }] },
      },
      devCookie,
    );
    expect(geminiSuffixRes.status).not.toBe(400);
    expect(geminiSuffixRes.headers.get("x-playground-latency-ms")).toBeTruthy();

    const [paidOrder] = await db<{ id: string }[]>`
      SELECT id FROM public.payment_orders WHERE organization_id = ${devOrgId}::uuid AND status = 'PAID' LIMIT 1
    `;
    const missingIdemRefund = await postJson(
      adminOrigin,
      `/admin/v1/orders/${paidOrder!.id}/refund`,
      { fiat_cents: 100, kind: "REFUND", reason: "missing key" },
      adminCookie,
    );
    expect(missingIdemRefund.status).toBe(400);

    stripeRefundStatus = "pending";
    const pendRefundRes = await postJson(
      adminOrigin,
      `/admin/v1/orders/${stripeOrder.id}/refund`,
      {
        fiat_cents: 100,
        kind: "REFUND",
        reason: "pending refund status check",
        idempotency_key: `qs-ord-pend-${stripeOrder.id}`,
      },
      adminCookie,
    );
    expect(pendRefundRes.status).toBe(200);
    const pendRefundBody = (await pendRefundRes.json()) as {
      applied: boolean;
      refund_status: string;
      external_refund_id: string;
    };
    expect(pendRefundBody.applied).toBe(true);
    expect(pendRefundBody.refund_status).toBe("PENDING");

    const finalizeWh = buildStripeSignedWebhook({
      id: "evt_qs_ref_fin_1",
      type: "refund.updated",
      data: {
        object: {
          id: pendRefundBody.external_refund_id,
          status: "succeeded",
          amount: 100,
          currency: "usd",
          metadata: { order_id: stripeOrder.id },
        },
      },
    });
    const finalizeRes = await fetch(`${clientOrigin}/api/v1/webhooks/payments/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": finalizeWh.signature },
      body: finalizeWh.rawBody,
    });
    expect(finalizeRes.status).toBe(200);

    stripeRefundStatus = "succeeded";
    const okRefundRes = await postJson(
      adminOrigin,
      `/admin/v1/orders/${stripeOrder.id}/refund`,
      {
        fiat_cents: 100,
        kind: "REFUND",
        reason: "succeeded refund status check",
        idempotency_key: `qs-ord-ok-${stripeOrder.id}`,
      },
      adminCookie,
    );
    expect(okRefundRes.status).toBe(200);
    const okRefundBody = (await okRefundRes.json()) as { applied: boolean; refund_status: string };
    expect(okRefundBody.applied).toBe(true);
    expect(okRefundBody.refund_status).toBe("SUCCEEDED");

    const chargeRow = await waitFor(async () => {
      const [row] = await db<{ id: string; customer_cost_atoms: string }[]>`
        SELECT id, customer_cost_atoms::text
        FROM public.usage_charges
        WHERE organization_id = ${devOrgId}::uuid AND customer_cost_atoms > 0
        ORDER BY created_at DESC
        LIMIT 1
      `;
      return row ?? null;
    }, 5_000);

    const chargeRefundRes = await fetch(`${adminOrigin}/admin/v1/charges/${chargeRow.id}/refund`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        amount_atoms: chargeRow.customer_cost_atoms,
        reason: "E2E quality refund",
        idempotency_key: `qs-charge-refund-${chargeRow.id}`,
      }),
    });
    expect(chargeRefundRes.status).toBe(200);
    expect(((await chargeRefundRes.json()) as { applied: boolean }).applied).toBe(true);

    const adjustRes = await fetch(`${adminOrigin}/admin/v1/orgs/${devOrgId}/wallet/adjust`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        origin: adminOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        cash_delta_atoms: "500000000",
        reason: "VIP credit adjustment",
        idempotency_key: `qs-adjust-${devOrgId}`,
      }),
    });
    expect(adjustRes.status).toBe(200);
    expect(((await adjustRes.json()) as { applied: boolean }).applied).toBe(true);

    await drainUsageDailyRollups(db);

    const overviewRes = await fetch(`${adminOrigin}/admin/v1/dashboard/overview`, {
      headers: { cookie: adminCookie },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      revenue_by_currency: { USD: { refunded_atoms: string; request_count: string } };
      organizations: { active: number };
      channel_health: { channels_enabled: number; keys_healthy: number };
    };
    expect(Number(overview.revenue_by_currency.USD.request_count)).toBeGreaterThanOrEqual(2);
    expect(BigInt(overview.revenue_by_currency.USD.refunded_atoms)).toBe(
      BigInt(chargeRow.customer_cost_atoms),
    );
    expect(overview.organizations.active).toBeGreaterThanOrEqual(2);
    expect(overview.channel_health.channels_enabled).toBe(1);
    expect(overview.channel_health.keys_healthy).toBe(1);
    await assertChannelJsonbCrud(adminOrigin, adminCookie);

    const auditRes = await fetch(`${adminOrigin}/admin/v1/audit-logs?limit=50`, {
      headers: { cookie: adminCookie },
    });
    expect(auditRes.status).toBe(200);
    const auditActions = ((await auditRes.json()) as { items: { action: string }[] }).items.map(
      (entry) => entry.action,
    );
    expect(auditActions).toContain("quickstart.bootstrap");
    expect(auditActions).toContain("pricing.sync_apply");
    expect(auditActions).toContain("billing.charge_refund");
    expect(auditActions).toContain("wallet.admin_adjust");
    expect(auditActions).toContain("redeem_code.create");

    const conservation = await auditBillingConservation(db, quotaGuard);
    expect(conservation.violations).toEqual([]);
    expect(conservation.ok).toBe(true);
    expect(conservation.i1CashDriftAtoms).toBe(0n);
    expect(conservation.i2GrantDriftAtoms).toBe(0n);
    expect(conservation.i3SubscriptionDriftAtoms).toBe(0n);
    expect(conservation.i4ChargeDriftAtoms).toBe(0n);
    expect(conservation.i4RefundDriftAtoms).toBe(0n);
    expect(conservation.i4DuplicateRequestIds).toBe(0);
    expect(conservation.i5BoundsViolations).toBe(0);
    expect(conservation.i6RedisDriftAtoms).toBe(0n);
    expect(conservation.i6RedisReservedAtoms).toBe(0n);
    expect(conservation.i6RedisHoldsCount).toBe(0);
    expect(conservation.i6KeySpendDriftAtoms).toBe(0n);
  });
});
