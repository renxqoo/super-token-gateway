import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateDatabase } from "@gateway/db";
import {
  createConsoleApps,
  loadConsoleConfig,
  type ConsoleAppsInstance,
} from "../../apps/console-api/src/index.ts";
import {
  type ConsoleGatewayHarness,
  expectJson,
  startConsoleGatewayHarness,
} from "./v6-console-test-harness.ts";
import { findFreePort, startIsolatedPgRedis } from "./v6-test-infra.ts";

let h!: ConsoleGatewayHarness;

beforeAll(async () => {
  h = await startConsoleGatewayHarness({
    prefix: join(tmpdir(), "v6-audit-hardening-"),
    pgUser: "audit_hardening_user",
    dbName: "stg_audit_hardening",
    redisPrefix: "v6ah:",
  });
});

afterAll(async () => {
  await h?.stop();
});

describe("Audit Hardening Regressions (P1-1, P2-3, P2-4, P3-1)", () => {
  test("symptom P1-1: cross-currency pricing simulation scales component breakdown to customer currency matching total_atoms", async () => {
    const modelRes = await expectJson<{ model: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/models", {
        public_id: "sim-fx-parity-model",
        display_name: "Sim FX Parity Model",
        provider_family: "openai",
        capabilities: ["chat"],
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelRes.model.id,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: {
          input_tokens: { numerator: "300", denominator: "1" },
          output_tokens: { numerator: "1200", denominator: "1" },
        },
        ceilings: {},
        pricing_spec: {},
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/fx-rates", {
        base_currency: "USD",
        quote_currency: "CNY",
        rate_numerator: "725",
        rate_denominator: "100",
        effective_from: new Date(Date.now() - 3_600_000).toISOString(),
      }),
      201,
    );

    const simCny = await expectJson<{
      customer: {
        currency: string;
        base_currency: string;
        total_atoms: string;
        components: { dimension: string; numerator: string; denominator: string }[];
      };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "sim-fx-parity-model",
        operation: "chat",
        currency: "CNY",
        usage: { input_tokens: "100000", output_tokens: "25000" },
      }),
      200,
    );

    expect(simCny.customer.currency).toBe("CNY");
    expect(simCny.customer.base_currency).toBe("USD");
    expect(simCny.customer.total_atoms).toBe("435000000");

    const cnyInput = simCny.customer.components.find((c) => c.dimension === "input_tokens");
    const cnyOutput = simCny.customer.components.find((c) => c.dimension === "output_tokens");
    expect(cnyInput).toBeDefined();
    expect(cnyOutput).toBeDefined();
    const ceilDiv = (n: string, d: string) => (BigInt(n) + BigInt(d) - 1n) / BigInt(d);
    expect(ceilDiv(cnyInput!.numerator, cnyInput!.denominator)).toBe(217_500_000n);
    expect(ceilDiv(cnyOutput!.numerator, cnyOutput!.denominator)).toBe(217_500_000n);
    expect(
      ceilDiv(cnyInput!.numerator, cnyInput!.denominator) +
        ceilDiv(cnyOutput!.numerator, cnyOutput!.denominator),
    ).toBe(BigInt(simCny.customer.total_atoms));

    const simPts = await expectJson<{
      customer: {
        currency: string;
        total_atoms: string;
        components: { dimension: string; numerator: string; denominator: string }[];
      };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "sim-fx-parity-model",
        operation: "chat",
        currency: "POINTS",
        usage: { input_tokens: "100000", output_tokens: "25000" },
      }),
      200,
    );
    expect(simPts.customer.currency).toBe("POINTS");
    expect(simPts.customer.total_atoms).toBe("60000000");
    const ptsSum = simPts.customer.components.reduce(
      (acc, c) => acc + ceilDiv(c.numerator, c.denominator),
      0n,
    );
    expect(ptsSum).toBe(BigInt(simPts.customer.total_atoms));
  });

  test("symptom P2-3 & P3-1: admin API sets security and no-store headers, wrong current password returns invalid_current_password, and Zod regex is sanitized", async () => {
    const statusRes = await h.adminReq("GET", "/admin/v1/quickstart/status");
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(statusRes.headers.get("x-frame-options")).toBe("DENY");
    expect(statusRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(statusRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(statusRes.headers.get("cache-control")).toBe("no-store");

    const badPassRes = await h.adminReq("PATCH", "/admin/v1/auth/me", {
      current_password: "WrongCurrentPassword999!",
      new_password: "NewStrongPassword456!",
    });
    expect(badPassRes.status).toBe(401);
    const badPassBody = (await badPassRes.json()) as { error: { code: string } };
    expect(badPassBody.error.code).toBe("invalid_current_password");

    const badSlugRes = await h.adminReq("POST", "/admin/v1/orgs", {
      name: "Bad Slug Org",
      slug: "INVALID SLUG!",
      settlement_currency: "USD",
      owner_email: "bad-slug-owner@example.com",
      owner_password: "Password123!",
    });
    expect(badSlugRes.status).toBe(400);
    const badSlugBody = (await badSlugRes.json()) as {
      error: { code: string; message: string; details?: { issues?: unknown[] } };
    };
    expect(badSlugBody.error.code).toBe("validation_error");
    expect(badSlugBody.error.message).not.toContain("/^[a-z0-9]");
    expect(Array.isArray(badSlugBody.error.details?.issues)).toBe(true);
  });

  test("symptom P2-4: production mode (INSECURE_LOCAL_DEV=0) without ADMIN_BOOTSTRAP_TOKEN fails closed before initial bootstrap", async () => {
    const infra = await startIsolatedPgRedis({
      prefix: join(tmpdir(), "v6-audit-prod-boot-"),
      pgUser: "audit_prod_boot_user",
      dbName: "stg_audit_hardening_prod_boot",
    });
    const [cPort, aPort] = await Promise.all([findFreePort(), findFreePort()]);
    const prodAdminOrigin = `https://admin.prod-boot.test:${aPort}`;
    const prodClientOrigin = `https://app.prod-boot.test:${cPort}`;
    let prodConsole: ConsoleAppsInstance | null = null;
    let prodServer: ReturnType<typeof Bun.serve> | null = null;

    try {
      await migrateDatabase(infra.db);
      prodConsole = createConsoleApps({
        db: infra.db,
        config: loadConsoleConfig({
          DATABASE_URL: infra.databaseUrl,
          REDIS_URL: infra.redisUrl,
          REDIS_KEY_PREFIX: "v6ahprod",
          ENCRYPTION_KEYS: "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          KEY_PEPPER: "prod-boot-regression-pepper-32-chars",
          INSECURE_LOCAL_DEV: "0",
          CLIENT_ORIGIN: prodClientOrigin,
          ADMIN_ORIGIN: prodAdminOrigin,
          GATEWAY_BASE_URL: h.gatewayOrigin,
        }),
      });
      await prodConsole.start();
      prodServer = Bun.serve({
        hostname: "127.0.0.1",
        port: aPort,
        fetch: (req) => prodConsole!.adminApp.fetch(req),
      });

      const statusRes = await fetch(`http://127.0.0.1:${aPort}/admin/v1/quickstart/status`);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        has_super_admin: boolean;
        requires_bootstrap_token: boolean;
        bootstrap_locked: boolean;
      };
      expect(statusJson.has_super_admin).toBe(false);
      expect(statusJson.requires_bootstrap_token).toBe(true);
      expect(statusJson.bootstrap_locked).toBe(true);

      const bootRes = await fetch(`http://127.0.0.1:${aPort}/admin/v1/quickstart/bootstrap`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: prodAdminOrigin,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          admin_email: "attacker@example.com",
          admin_password: "AttackerPassword123!",
          channel_name: "attacker-ch",
          provider_preset: "openai",
          base_url: "https://api.openai.com",
          api_key: "sk-attacker",
          models: [
            {
              public_id: "gpt-4o-mini",
              upstream_model_id: "gpt-4o-mini",
              supplier_rates_usd: { input: "1", output: "2" },
              customer_rates_usd: { input: "2", output: "4" },
            },
          ],
        }),
      });
      expect(bootRes.status).toBe(403);
      const bootBody = (await bootRes.json()) as { error: { code: string } };
      expect(bootBody.error.code).toBe("bootstrap_token_required");
    } finally {
      await prodServer?.stop(true);
      await prodConsole?.close().catch(() => undefined);
      await infra.stop();
    }
  });
});
