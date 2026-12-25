import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import {
  DomainError,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
} from "@gateway/kernel";
import { VertexTokens } from "@gateway/runtime";
import { Hono } from "hono";
import { z } from "zod";
import { loadConsoleConfig } from "../config.ts";
import { createConsoleDeps, type ConsoleEnv } from "../deps.ts";
import {
  assertDateBounds,
  defaultUtcDateRange,
  handleConsoleError,
  parsePlatformSettingValue,
  parsePositiveBigInt,
  roundNullable,
  sliceCursorPage,
} from "../http.ts";
import { applyConsoleUpstreamAuth, redactUrlSecrets } from "../lib/upstream-auth.ts";
import { createOrgWithWalletInTx } from "../org-provisioning.ts";
import { loadCompiledConsolePricing } from "../pricing-compiler.ts";
import { previewFormulaPricing } from "../pricing-formula-preview.ts";
import { simulatePricing } from "../pricing-simulator.ts";
import { createConsoleRedis, type ConsoleRedisClient } from "../redis.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
  TEST_ENCRYPTION_KEYS,
  TEST_KEY_PEPPER,
} from "./mock-sql.ts";

const USER_1 = "01960000-0000-7000-8000-00000000a101";
const USER_ADMIN = "01960000-0000-7000-8000-00000000a102";
const ORG_TEAM = "01960000-0000-7000-8000-00000000a201";
const MODEL_ID = "01960000-0000-7000-8000-00000000a301";
const CHANNEL_ID = "01960000-0000-7000-8000-00000000a401";

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    KEY_PEPPER: TEST_KEY_PEPPER,
    ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
    CLIENT_ORIGIN: TEST_CLIENT_ORIGIN,
    ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
    INSECURE_LOCAL_DEV: "true",
    GATEWAY_BASE_URL: "http://127.0.0.1:8080",
    ...extra,
  };
}

describe("Module 5A: Redis wrapper, config, deps, and upstream-auth", () => {
  test("createConsoleRedis connects lazily and recovers cleanly after connect or socket failures", async () => {
    let createdCount = 0;
    const closedFlags: boolean[] = [];

    const makeFakeClient = (behavior: "fail-connect" | "drop-on-second" | "healthy") => {
      createdCount += 1;
      const idx = createdCount - 1;
      closedFlags[idx] = false;
      let calls = 0;
      let isConnected = false;
      const fake: ConsoleRedisClient = {
        get connected() {
          return isConnected;
        },
        onclose: null,
        async connect() {
          if (behavior === "fail-connect") throw new Error("ECONNREFUSED");
          isConnected = true;
        },
        close() {
          isConnected = false;
          closedFlags[idx] = true;
        },
        async send(cmd, args) {
          calls += 1;
          if (behavior === "drop-on-second" && calls === 2) {
            isConnected = false;
            throw new Error("socket closed");
          }
          return `${cmd}:${args.join(",")}`;
        },
      };
      return fake;
    };

    const behaviors: ("fail-connect" | "drop-on-second" | "healthy")[] = [
      "fail-connect",
      "drop-on-second",
      "healthy",
    ];
    let nextIdx = 0;
    const redis = createConsoleRedis("redis://127.0.0.1:6379", {
      createClient: () => makeFakeClient(behaviors[nextIdx++] ?? "healthy"),
    });

    expect(createdCount).toBe(0);
    await expect(redis.send("PING", [])).rejects.toThrow("ECONNREFUSED");
    expect(createdCount).toBe(1);
    expect(closedFlags[0]).toBe(true);

    expect(await redis.send("GET", ["k1"])).toBe("GET:k1");
    expect(createdCount).toBe(2);
    await expect(redis.send("GET", ["k2"])).rejects.toThrow("socket closed");
    expect(closedFlags[1]).toBe(true);

    expect(await redis.send("GET", ["k3"])).toBe("GET:k3");
    expect(createdCount).toBe(3);

    await redis.close();
    expect(closedFlags[2]).toBe(true);
    await expect(redis.send("PING", [])).rejects.toThrow("closed");
  });

  test("loadConsoleConfig supports DB_MAX_CONNECTIONS up to 100 and exposes smtpConfiguredFallback", () => {
    const defCfg = loadConsoleConfig(baseEnv());
    expect(defCfg.dbMaxConnections).toBe(12);
    expect(defCfg.smtpConfiguredFallback).toBe(false);

    const highCfg = loadConsoleConfig(
      baseEnv({ DB_MAX_CONNECTIONS: "100", SMTP_HOST: "smtp.example.com" }),
    );
    expect(highCfg.dbMaxConnections).toBe(100);
    expect(highCfg.smtpConfiguredFallback).toBe(true);

    expect(() => loadConsoleConfig(baseEnv({ DB_MAX_CONNECTIONS: "101" }))).toThrow(RangeError);
    expect(() => loadConsoleConfig(baseEnv({ DB_MAX_CONNECTIONS: "0" }))).toThrow(RangeError);
  });

  test("createConsoleDeps wires vertexTokens and Stripe default returnUrl/cancelUrl", async () => {
    let seenCheckoutBody = "";
    const cfg = loadConsoleConfig(
      baseEnv({
        STRIPE_SECRET_KEY: "sk_test_123",
        STRIPE_WEBHOOK_SECRET: "whsec_123",
        STRIPE_API_BASE_URL: "http://127.0.0.1:19999",
        ALLOW_PRIVATE_UPSTREAM: "true",
      }),
    );
    const deps = createConsoleDeps({
      config: {
        ...cfg,
        payments: {
          ...cfg.payments,
          stripe: {
            ...cfg.payments.stripe!,
            http: {
              allowPrivate: true,
              fetchFn: async (_url, init) => {
                seenCheckoutBody = String(init.body ?? "");
                return new Response(
                  JSON.stringify({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/1" }),
                  { status: 200, headers: { "content-type": "application/json" } },
                );
              },
            },
          },
        },
      },
      db: createMockSql(() => []),
      quotaGuard: createMemoryQuotaGuard(),
    });
    expect(deps.vertexTokens).toBeInstanceOf(VertexTokens);
    const stripeAdapter = deps.payments.getAdapter("stripe");
    expect(stripeAdapter).toBeDefined();
    await stripeAdapter!.createCheckout({
      orderId: "ord-1",
      organizationId: ORG_TEAM,
      description: "Topup",
      kind: "TOPUP",
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
    });
    const parsed = new URLSearchParams(seenCheckoutBody);
    expect(parsed.get("success_url")).toBe(`${TEST_CLIENT_ORIGIN}/billing?stripe=success`);
    expect(parsed.get("cancel_url")).toBe(`${TEST_CLIENT_ORIGIN}/billing?stripe=cancel`);
  });

  test("applyConsoleUpstreamAuth signs all supported schemes and redactUrlSecrets strips query secrets", async () => {
    const vertexTokens = new VertexTokens();
    const bearerHeaders = new Headers();
    await applyConsoleUpstreamAuth({
      url: new URL("https://api.example.com/v1/models"),
      headers: bearerHeaders,
      method: "GET",
      auth: { scheme: "bearer" },
      secret: "sk-bearer-secret",
      vertexTokens,
    });
    expect(bearerHeaders.get("authorization")).toBe("Bearer sk-bearer-secret");

    const queryUrl = new URL("https://api.example.com/v1beta/models");
    await applyConsoleUpstreamAuth({
      url: queryUrl,
      headers: new Headers(),
      method: "GET",
      auth: { scheme: "query", param_name: "key" },
      secret: "AIzaSySecretValue999",
      vertexTokens,
    });
    expect(queryUrl.searchParams.get("key")).toBe("AIzaSySecretValue999");

    const awsUrl = new URL("https://bedrock-runtime.us-east-1.amazonaws.com/model/test/invoke");
    const awsHeaders = new Headers({ "content-type": "application/json" });
    await applyConsoleUpstreamAuth({
      url: awsUrl,
      headers: awsHeaders,
      method: "POST",
      body: '{"hello":"world"}',
      auth: { scheme: "aws_sigv4", service: "bedrock" },
      secret: JSON.stringify({
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region: "us-east-1",
      }),
      vertexTokens,
    });
    expect(awsHeaders.get("authorization")).toContain("AWS4-HMAC-SHA256");

    const gcpHeaders = new Headers();
    await applyConsoleUpstreamAuth({
      url: new URL("https://us-central1-aiplatform.googleapis.com/v1/projects/p"),
      headers: gcpHeaders,
      method: "POST",
      body: "{}",
      auth: { scheme: "gcp_vertex_oauth" },
      secret: JSON.stringify({
        access_token: "ya29.test-gcp-token",
        expires_at: "2099-01-01T00:00:00.000Z",
      }),
      vertexTokens,
    });
    expect(gcpHeaders.get("authorization")).toBe("Bearer ya29.test-gcp-token");

    const hmacHeaders = new Headers();
    await applyConsoleUpstreamAuth({
      url: new URL("https://api.example.com/v1/chat"),
      headers: hmacHeaders,
      method: "POST",
      body: "{}",
      auth: {
        scheme: "hmac_sha256",
        signature_header: "x-sig",
        timestamp_header: "x-ts",
        key_id_header: "x-kid",
        signature_prefix: "v1=",
      },
      secret: JSON.stringify({ keyId: "kid-1", secretKey: "super-hmac-key" }),
      vertexTokens,
    });
    expect(hmacHeaders.get("x-kid")).toBe("kid-1");
    expect(hmacHeaders.get("x-sig")).toMatch(/^v1=[0-9a-f]{64}$/);

    const leaked = `GET ${queryUrl.toString()} failed: raw token AIzaSySecretValue999 rejected`;
    const redacted = redactUrlSecrets(leaked, queryUrl, { scheme: "query", param_name: "key" });
    expect(redacted).not.toContain("AIzaSySecretValue999");
    expect(redacted).toContain("key=[REDACTED]");
  });
});

describe("Module 5A: http hardening, query helpers, readyz/metrics, and org-provisioning", () => {
  test("handleConsoleError emits Zod v4 structured metadata and handles DomainError, PG 22003, and safe PG 23505", async () => {
    const app = new Hono<ConsoleEnv>();
    app.onError((err, c) => handleConsoleError(c, err));
    const schema = z
      .object({
        password: z.string().min(8),
        role: z.enum(["OWNER", "ADMIN"]),
      })
      .strict();

    app.post("/zod", async (c) => {
      schema.parse(await c.req.json());
      return c.json({ ok: true });
    });
    app.post("/domain", () => {
      throw new DomainError("invalid_usage", "Negative token quantity");
    });
    app.post("/pg-range", () => {
      const err = new Error("numeric overflow") as Error & { code: string };
      err.code = "22003";
      throw err;
    });
    app.post("/pg-dup", () => {
      const err = new Error("duplicate key") as Error & { code: string; constraint: string };
      err.code = "23505";
      err.constraint = "users_email_internal_uniq_idx";
      throw err;
    });

    const zodRes = await app.request("/zod", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "short", role: "BAD", extra: true }),
    });
    expect(zodRes.status).toBe(400);
    const zodBody = (await zodRes.json()) as {
      error: { code: string; details: { issues: Record<string, unknown>[] } };
    };
    expect(zodBody.error.code).toBe("validation_error");
    expect(zodBody.error.details.issues[0]).toMatchObject({
      path: ["password"],
      code: "too_small",
      minimum: 8,
      inclusive: true,
      origin: "string",
    });
    expect(zodBody.error.details.issues[1]).toMatchObject({
      path: ["role"],
      code: "invalid_value",
      values: ["OWNER", "ADMIN"],
    });
    expect(zodBody.error.details.issues[2]).toMatchObject({
      code: "unrecognized_keys",
      keys: ["extra"],
    });

    const domRes = await app.request("/domain", { method: "POST" });
    expect(domRes.status).toBe(400);
    expect(await domRes.json()).toEqual({
      error: { code: "invalid_usage", message: "Negative token quantity" },
    });

    const rangeRes = await app.request("/pg-range", { method: "POST" });
    expect(rangeRes.status).toBe(400);
    expect(await rangeRes.json()).toEqual({
      error: { code: "invalid_input", message: "Numeric value out of allowed range" },
    });

    const dupRes = await app.request("/pg-dup", { method: "POST" });
    expect(dupRes.status).toBe(409);
    const dupBody = (await dupRes.json()) as { error: { code: string; message: string } };
    expect(dupBody.error.code).toBe("conflict");
    expect(dupBody.error.message).toBe("Resource already exists");
    expect(dupBody.error.message).not.toContain("users_email_internal_uniq_idx");
  });

  test("parsePlatformSettingValue parses JSON primitives safely and query helpers behave accurately", () => {
    expect(parsePlatformSettingValue("true")).toBe(true);
    expect(parsePlatformSettingValue("false")).toBe(false);
    expect(parsePlatformSettingValue("null")).toBeNull();
    expect(parsePlatformSettingValue("1000")).toBe(1000);
    expect(parsePlatformSettingValue("-12.5")).toBe(-12.5);
    expect(parsePlatformSettingValue("99999999999999999999999")).toBe("99999999999999999999999");
    expect(parsePlatformSettingValue("007")).toBe("007");
    expect(parsePlatformSettingValue("USD")).toBe("USD");
    expect(parsePlatformSettingValue('{"USD":"10"}')).toEqual({ USD: "10" });

    const page = sliceCursorPage(
      [
        { id: "1", cursor_ts: "t1" },
        { id: "2", cursor_ts: "t2" },
        { id: "3", cursor_ts: "t3" },
      ],
      2,
      (last) => ({ before_id: last.id, before_ts: last.cursor_ts }),
      ({ id }) => ({ id }),
    );
    expect(page).toEqual({
      items: [{ id: "1" }, { id: "2" }],
      hasMore: true,
      nextCursor: { before_id: "2", before_ts: "t2" },
    });

    expect(() => assertDateBounds("2026-12-25", "2026-12-20")).toThrow(GatewayError);
    expect(() => assertDateBounds("2026-01-01", "2026-12-31", 93)).toThrow(GatewayError);
    expect(assertDateBounds("2026-12-01", "2026-12-10", 30).fromMs).toBeLessThan(
      assertDateBounds("2026-12-01", "2026-12-10", 30).toMs,
    );
    expect(parsePositiveBigInt("500", 1n)).toBe(500n);
    expect(parsePositiveBigInt("0", 10n)).toBe(10n);
    expect(defaultUtcDateRange(7, new Date("2026-12-24T12:00:00.000Z"))).toEqual({
      from: "2026-12-17",
      to: "2026-12-24",
    });
    expect(roundNullable("12.346")).toBe(12.35);
    expect(roundNullable(null)).toBeNull();
  });

  test("clientApp /readyz strips DB error details and adminApp /metrics rejects proxied loopback without trustedProxyCidrs", async () => {
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({ userId: USER_ADMIN, email: "admin@example.com", audience: "admin" }),
        ];
      }
      if (q.includes("schema_version")) {
        throw new Error("connection refused to postgres://internal-db-host.local:5432/prod");
      }
      return [];
    });
    const apps = createTestConsoleApps(db);

    const origErr = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    try {
      const clientReadyz = await apps.clientApp.request("/readyz");
      expect(clientReadyz.status).toBe(503);
      const clientBody = (await clientReadyz.json()) as {
        db: Record<string, unknown>;
      };
      expect(clientBody.db.ok).toBe(false);
      expect(clientBody.db.error).toBeUndefined();
      expect(JSON.stringify(clientBody)).not.toContain("internal-db-host.local");
      expect(logged.some((line) => line.includes("internal-db-host.local"))).toBe(true);
    } finally {
      console.error = origErr;
    }

    const proxiedLoopback = await apps.adminApp.fetch(
      new Request("http://localhost/metrics", {
        headers: { "x-forwarded-for": "203.0.113.9" },
      }),
      { peerIp: "127.0.0.1" },
    );
    expect(proxiedLoopback.status).toBe(401);

    const proxiedWithSession = await apps.adminApp.fetch(
      new Request("http://localhost/metrics", {
        headers: {
          "x-forwarded-for": "203.0.113.9",
          cookie: "stg_admin_session=valid",
        },
      }),
      { peerIp: "127.0.0.1" },
    );
    expect(proxiedWithSession.status).toBe(200);

    const directLoopback = await apps.adminApp.fetch(new Request("http://localhost/metrics"), {
      peerIp: "127.0.0.1",
    });
    expect(directLoopback.status).toBe(200);
    await apps.close();
  });

  test("org-provisioning throws fx_rate_unavailable instead of silently setting 0 when default_min_balance_atoms FX is missing", async () => {
    const tx = createMockSql((q) => {
      if (q.includes("SELECT code, settlement_enabled FROM public.currencies")) {
        return [{ code: "EUR", settlement_enabled: true }];
      }
      if (q.includes("FROM public.platform_settings")) {
        return [
          { key: "default_min_balance_atoms", value: "500000000" },
          { key: "default_settlement_currency", value: "USD" },
        ];
      }
      if (q.includes("SELECT code, decimals FROM public.currencies")) {
        return [
          { code: "USD", decimals: 9 },
          { code: "EUR", decimals: 9 },
        ];
      }
      if (q.includes("FROM public.fx_rate_versions")) return [];
      return [];
    });

    let caught: unknown = null;
    try {
      await createOrgWithWalletInTx(tx, {
        ownerUserId: USER_1,
        name: "No FX Org",
        kind: "TEAM",
        settlementCurrency: "EUR",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GatewayError);
    expect((caught as GatewayError).status).toBe(400);
    expect((caught as GatewayError).code).toBe("fx_rate_unavailable");
  });
});

describe("Module 5A: pricing compiler, simulator, and formula preview", () => {
  test("pricing-compiler delegates to @gateway/db (is_dedicated=false), simulator scales cost_multiplier_bps consistently and honors ratedAtMs", async () => {
    let activePriceSql = "";
    const db = createMockSql((q) => {
      if (q.includes("FROM public.models")) {
        return [
          {
            id: MODEL_ID,
            public_id: "gpt-4o",
            context_window: 128_000,
            max_output_tokens: 16_384,
          },
        ];
      }
      if (q.includes("FROM public.currencies")) {
        return [
          { code: "USD", decimals: 9 },
          { code: "EUR", decimals: 9 },
        ];
      }
      if (q.includes("FROM public.channels WHERE id =")) {
        return [{ channel_id: CHANNEL_ID, cost_multiplier_bps: 8_000 }];
      }
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        activePriceSql = q;
        return [
          {
            id: "pv-cust-usd",
            model_id: MODEL_ID,
            operation: "*",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: perMillionRateToAtomRational("2.00", "USD") },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "d1",
          },
          {
            id: "pv-sup-usd",
            model_id: MODEL_ID,
            operation: "*",
            side: "SUPPLIER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: perMillionRateToAtomRational("1.00", "USD") },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "d2",
          },
        ];
      }
      if (q.includes("FROM public.price_versions") && q.includes("AND id IN")) {
        return [
          {
            id: "pv-sup-eur-expired",
            model_id: MODEL_ID,
            operation: "*",
            side: "SUPPLIER",
            currency: "EUR",
            basis: "PROVIDER_USAGE",
            rates: { input_tokens: perMillionRateToAtomRational("5.00", "EUR", { EUR: 9 }) },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "d3",
          },
        ];
      }
      if (q.includes("FROM public.pricing_modifiers")) {
        return [
          {
            id: "mod-expired-eur",
            name: "Expired EUR Supplier Card",
            layer: "COMMERCIAL",
            kind: "EXACT_RATE_CARD",
            stacking: "MULTIPLY",
            priority: 1,
            enabled: true,
            effective_from: "2025-01-01T00:00:00.000000Z",
            effective_to: "2026-01-01T00:00:00.000000Z",
            time_windows: [],
            match: { side: "SUPPLIER", channel_id: CHANNEL_ID, model_id: MODEL_ID },
            multiplier_numerator: null,
            multiplier_denominator: null,
            rate_card_price_version_id: "pv-sup-eur-expired",
          },
        ];
      }
      return [];
    });

    await loadCompiledConsolePricing(db, "2026-06-15T12:00:00.000Z");
    expect(activePriceSql).toContain("is_dedicated = false");

    const sim = await simulatePricing(db, {
      model: "gpt-4o",
      operation: "chat",
      currency: "USD",
      channel_id: CHANNEL_ID,
      rated_at: "2026-06-15T12:00:00.000Z",
      execution_mode: "SYNC",
      usage: { input_tokens: "1000000" },
    });

    expect(sim.supplier?.currency).toBe("USD");
    expect(sim.supplier?.cost_multiplier_bps).toBe(8_000);
    expect(sim.supplier?.combined_multiplier).toEqual({ numerator: "4", denominator: "5" });
    expect(sim.supplier?.raw_atoms).toBe("800000000");
    expect(sim.supplier?.total_atoms).toBe("800000000");
    expect(sim.supplier?.components[0]?.numerator).toBe("800000000");
    expect(sim.supplier?.components[0]?.denominator).toBe("1");
  });

  test("previewFormulaPricing infers media operation and converts native USD supplier baseline to CNY via FX", async () => {
    const db = createMockSql((q) => {
      if (q.includes("FROM public.models")) {
        return [
          {
            id: MODEL_ID,
            public_id: "img-model",
            context_window: 128_000,
            max_output_tokens: 16_384,
          },
        ];
      }
      if (q.includes("FROM public.currencies")) {
        return [
          { code: "USD", decimals: 9 },
          { code: "CNY", decimals: 9 },
        ];
      }
      if (q.includes("FROM public.fx_rate_versions")) {
        return [
          {
            id: "fx-usd-cny",
            base_currency: "USD",
            quote_currency: "CNY",
            rate_numerator: "725",
            rate_denominator: "100",
            effective_from: "2026-01-01T00:00:00.000000Z",
            effective_to: null,
          },
        ];
      }
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        return [
          {
            id: "pv-sup-img",
            model_id: MODEL_ID,
            operation: "images",
            side: "SUPPLIER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: { images: perUnitRateToAtomRational("0.04", "USD") },
            ceilings: {},
            pricing_spec: {},
            version: 1,
            source_digest: "d-img",
          },
        ];
      }
      return [];
    });

    const preview = await previewFormulaPricing(
      db,
      {
        model_id: MODEL_ID,
        side: "CUSTOMER",
        currency: "CNY",
        operation: "*",
        formula: {
          version: 1,
          mode: "cost_plus",
          expr: "supplier_cost * 1.5",
        },
        ceilings: { images: "10" },
      },
      "2026-06-15T12:00:00.000Z",
    );

    expect(preview.valid).toBe(true);
    expect(preview.samples.length).toBe(2);
    expect(preview.samples[0]?.supplier_atoms).toBe("290000000");
    expect(preview.samples[0]?.actual_atoms).toBe("435000000");
  });
});
