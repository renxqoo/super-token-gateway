import { expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import { loadConsoleConfigFromEnv } from "../config.ts";
import { GatewayClient } from "../gateway-client.ts";

const baseEnv = {
  CONSOLE_DATABASE_URL: "postgres://u:p@127.0.0.1:5432/console_db",
  GATEWAY_CATALOG_TOKEN: "fixture-catalog",
  GATEWAY_SECURITY_TOKEN: "fixture-security",
  GATEWAY_FINANCE_TOKEN: "fixture-finance",
  GATEWAY_AUDITOR_TOKEN: "fixture-auditor",
  GATEWAY_OPS_TOKEN: "fixture-ops",
  OUTBOX_WEBHOOK_TOKEN: "webhook-token-0123456789abcdef",
};

test.each(["D", "DATA", "PROD_2026"])(
  "property: overlapping webhook source and credential names keep independent signing keys (%s)",
  (suffix) => {
    const first = `secret-for-first-source-${suffix}`;
    const second = `secret-for-second-source-${suffix}`;
    const config = loadConsoleConfigFromEnv({
      ...baseEnv,
      [`SUPPLIER_WEBHOOK_SECRET_A_B_D${suffix.replaceAll("_", "_U")}`]: first,
      [`SUPPLIER_WEBHOOK_SECRET_3_A_B_D${suffix.replaceAll("_", "_U")}`]: first,
      [`SUPPLIER_WEBHOOK_SECRET_1_A_B_D${suffix.replaceAll("_", "_U")}`]: second,
    });
    expect(config.readSupplierWebhookSecret?.("A_B", `d${suffix.toLowerCase()}`)).toBe(first);
    expect(config.readSupplierWebhookSecret?.("A", `b-${suffix.toLowerCase()}`)).toBe(second);
  },
);

test("loadConsoleConfigFromEnv enforces required tokens, bootstrap secret, CIDR list, and 8092/8093 default ports", () => {
  expect(() => loadConsoleConfigFromEnv({})).toThrow(/CONSOLE_DATABASE_URL/);
  expect(() =>
    loadConsoleConfigFromEnv({
      ...baseEnv,
      OUTBOX_WEBHOOK_TOKEN: "short",
    }),
  ).toThrow(/OUTBOX_WEBHOOK_TOKEN/);
  expect(() =>
    loadConsoleConfigFromEnv({
      CONSOLE_DATABASE_URL: baseEnv.CONSOLE_DATABASE_URL,
      OUTBOX_WEBHOOK_TOKEN: baseEnv.OUTBOX_WEBHOOK_TOKEN,
      GATEWAY_CATALOG_TOKEN: "tok-cat",
      GATEWAY_SECURITY_TOKEN: "tok-sec",
      GATEWAY_FINANCE_TOKEN: "tok-fin",
      GATEWAY_AUDITOR_TOKEN: "tok-aud",
    }),
  ).toThrow(/OPS/);
  expect(() =>
    loadConsoleConfigFromEnv({
      CONSOLE_DATABASE_URL: baseEnv.CONSOLE_DATABASE_URL,
      OUTBOX_WEBHOOK_TOKEN: baseEnv.OUTBOX_WEBHOOK_TOKEN,
      GATEWAY_CATALOG_TOKEN: "tok-cat",
      GATEWAY_SECURITY_TOKEN: "tok-sec",
      GATEWAY_FINANCE_TOKEN: "tok-fin",
      GATEWAY_AUDITOR_TOKEN: "tok-aud",
      GATEWAY_OPS_TOKEN: "tok-ops",
      CONSOLE_OUTBOX_PULL_INTERVAL_MS: "1000",
    }),
  ).toThrow(/GATEWAY_EVENTS_TOKEN/);
  expect(() =>
    loadConsoleConfigFromEnv({
      ...baseEnv,
      BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
    }),
  ).toThrow(/BOOTSTRAP_ADMIN_TOKEN/);
  expect(() =>
    loadConsoleConfigFromEnv({
      ...baseEnv,
      CONSOLE_TRUSTED_PROXY_CIDRS: "not-a-cidr",
    }),
  ).toThrow(/CONSOLE_TRUSTED_PROXY_CIDRS/);

  const cfg = loadConsoleConfigFromEnv({
    ...baseEnv,
    BOOTSTRAP_ADMIN_EMAIL: "Admin@Example.com",
    BOOTSTRAP_ADMIN_TOKEN: "bootstrap-secret-0123456789",
    CONSOLE_TRUSTED_PROXY_CIDRS: "10.0.0.0/8, 127.0.0.1",
    CONSOLE_CLIENT_CORS_ORIGINS: "https://app.example.com",
    CONSOLE_ADMIN_CORS_ORIGINS: "https://admin.internal",
  });
  expect(cfg.port).toBe(8092);
  expect(cfg.adminHost).toBe("127.0.0.1");
  expect(cfg.adminPort).toBe(8093);
  expect(cfg.alertDeliveryIntervalMs).toBe(5_000);
  expect(cfg.bootstrapAdminEmail).toBe("admin@example.com");
  expect(cfg.trustedProxyCidrs).toEqual(["10.0.0.0/8", "127.0.0.1/32"]);
  expect(cfg.clientCorsOrigins).toEqual(["https://app.example.com"]);
  expect(cfg.adminCorsOrigins).toEqual(["https://admin.internal"]);
});

test("GatewayClient sends least-privilege role tokens and maps timeout, auth, non-JSON, and conservation errors", async () => {
  const seenAuth = new Map<string, string>();
  const supplierId = "40000000-0000-4000-8000-000000000011";
  const supplierBalance = {
    currency: "CNY",
    balance_atoms: "100",
    reserved_atoms: "0",
    spent_atoms: "25",
  };
  const client = new GatewayClient({
    baseUrl: "http://gateway.internal/",
    tokens: {
      catalog: "tok-catalog",
      security: "tok-security",
      finance: "tok-finance",
      auditor: "tok-auditor",
      ops: "tok-ops",
      events: "tok-events",
    },
    fetchImpl: async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const pathname = new URL(url).pathname;
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      seenAuth.set(pathname, auth);
      if (pathname === "/internal/v1/health") return Response.json({ ok: true });
      if (pathname === "/internal/v1/upstream-accounts") return Response.json({ items: [] });
      if (pathname === "/internal/v1/supplier-balances") {
        expect(init?.method).toBe("GET");
        expect(new URL(url).searchParams.get("account_ids")).toBe(supplierId);
        return Response.json({
          items: [{ account_id: supplierId, state: "ACTIVE", balances: [supplierBalance] }],
        });
      }
      if (pathname === "/internal/v1/plugins") return Response.json({ items: [] });
      if (pathname === "/internal/v1/events/claim") {
        return Response.json({ lease_token: "l1", events: [] });
      }
      if (pathname === "/internal/v1/audit/conservation") {
        return Response.json({ ok: false, open_holds: 2, imbalance_atoms: "50" }, { status: 500 });
      }
      if (pathname === "/internal/v1/reconciliation/budgets/USD") {
        return Response.json({
          currency: "USD",
          limit_atoms: JSON.parse(String(init?.body ?? "{}")).limit_atoms,
          used_atoms: "0",
        });
      }
      if (pathname === "/internal/v1/reconciliation/policies") {
        return Response.json({
          id: "pol-1",
          ...JSON.parse(String(init?.body ?? "{}")),
          used_atoms: "0",
        });
      }
      if (pathname === "/internal/v1/reconciliation/cases") {
        return Response.json({
          data: [
            {
              request_id: "req-1",
              query: new URL(url).search,
            },
          ],
        });
      }
      return Response.json({});
    },
  });

  await client.getHealth();
  await client.listUpstreamAccounts();
  const supBalances = await client.listSupplierBalances([supplierId]);
  await client.listPlugins();
  await client.claimOutboxEvents("c1", 10);
  const budget = await client.putReconciliationBudget("USD", "5000");
  const policy = await client.putReconciliationPolicy({
    billing_account_id: null,
    channel_id: "ch-1",
    supplier_currency: "USD",
    enabled: true,
    include_historical: true,
    age_seconds: 300,
    max_customer_atoms: "100",
    limit_atoms: "500",
  });
  const cases = await client.listReconciliationCases({ limit: "25", min_age_days: "1" });
  expect(seenAuth.get("/internal/v1/health")).toBe("Bearer tok-ops");
  expect(seenAuth.get("/internal/v1/upstream-accounts")).toBe("Bearer tok-auditor");
  expect(seenAuth.get("/internal/v1/supplier-balances")).toBe("Bearer tok-auditor");
  expect(supBalances).toEqual({
    items: [{ account_id: supplierId, state: "ACTIVE", balances: [supplierBalance] }],
  });
  expect(seenAuth.get("/internal/v1/plugins")).toBe("Bearer tok-security");
  expect(seenAuth.get("/internal/v1/events/claim")).toBe("Bearer tok-events");
  expect(seenAuth.get("/internal/v1/reconciliation/budgets/USD")).toBe("Bearer tok-finance");
  expect(seenAuth.get("/internal/v1/reconciliation/policies")).toBe("Bearer tok-finance");
  expect(seenAuth.get("/internal/v1/reconciliation/cases")).toBe("Bearer tok-auditor");
  expect(budget).toEqual({ currency: "USD", limit_atoms: "5000", used_atoms: "0" });
  expect(policy).toMatchObject({
    id: "pol-1",
    billing_account_id: null,
    channel_id: "ch-1",
    enabled: true,
  });
  expect(cases).toEqual({
    data: [{ request_id: "req-1", query: "?limit=25&min_age_days=1" }],
  });

  const conservation = await client.getConservationAudit();
  expect(conservation.status).toBe(500);
  expect(conservation.data).toEqual({ ok: false, open_holds: 2, imbalance_atoms: "50" });

  const timeoutClient = new GatewayClient({
    baseUrl: "http://gateway.internal",
    tokens: { ops: "tok-ops" },
    fetchImpl: async () => {
      const err = new Error("aborted");
      err.name = "TimeoutError";
      throw err;
    },
  });
  await expect(timeoutClient.getHealth()).rejects.toMatchObject({
    status: 504,
    code: "gateway_timeout",
  } satisfies Partial<GatewayError>);

  const bodyTimeoutClient = new GatewayClient({
    baseUrl: "http://gateway.internal",
    tokens: { ops: "tok-ops" },
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new DOMException("Response timed out", "TimeoutError"));
          },
        }),
      ),
  });
  await expect(bodyTimeoutClient.getHealth()).rejects.toMatchObject({
    status: 504,
    code: "gateway_timeout",
  });

  const authErrorClient = new GatewayClient({
    baseUrl: "http://gateway.internal",
    tokens: { ops: "tok-ops" },
    fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
  });
  await expect(authErrorClient.getHealth()).rejects.toMatchObject({
    status: 502,
    code: "gateway_auth_error",
  } satisfies Partial<GatewayError>);

  const nonJsonClient = new GatewayClient({
    baseUrl: "http://gateway.internal",
    tokens: { ops: "tok-ops" },
    fetchImpl: async () => new Response("<html>proxy ok</html>", { status: 200 }),
  });
  await expect(nonJsonClient.getHealth()).rejects.toMatchObject({
    status: 502,
    code: "gateway_invalid_response",
  } satisfies Partial<GatewayError>);
});

test("disabling webhook delivery leaves alert evaluation enabled by default", () => {
  const config = loadConsoleConfigFromEnv({ ...baseEnv, CONSOLE_ALERT_DELIVERY_INTERVAL_MS: "0" });
  expect(config.alertDeliveryIntervalMs).toBe(0);
  expect(config.alertEvaluationIntervalMs).toBeGreaterThan(0);
});

const pointsEnv = {
  ...baseEnv,
  CONSOLE_POINTS_CHECKOUT_URL: "https://checkout.example.test/points",
  CONSOLE_POINTS_PAYMENT_TOKEN: "points-payment-token-0123456789abcdef",
};

test("self-service sign-up defaults to USD and accepts POINTS only with a checkout and payment token", () => {
  expect(loadConsoleConfigFromEnv(baseEnv).selfServiceBillingUnit).toBe("USD");
  expect(
    loadConsoleConfigFromEnv({ ...pointsEnv, CONSOLE_SELF_SERVICE_BILLING_UNIT: "POINTS" })
      .selfServiceBillingUnit,
  ).toBe("POINTS");
  expect(() =>
    loadConsoleConfigFromEnv({ ...baseEnv, CONSOLE_SELF_SERVICE_BILLING_UNIT: "POINTS" }),
  ).toThrow(/CONSOLE_SELF_SERVICE_BILLING_UNIT=POINTS requires CONSOLE_POINTS_CHECKOUT_URL/);
  expect(() =>
    loadConsoleConfigFromEnv({ ...baseEnv, CONSOLE_SELF_SERVICE_BILLING_UNIT: "EUR" }),
  ).toThrow(/must be USD, CNY or POINTS/);
});

test.each([
  [
    "a plain HTTP checkout",
    { CONSOLE_POINTS_CHECKOUT_URL: "http://checkout.example.test/points" },
    /HTTPS URL/,
  ],
  [
    "checkout credentials",
    { CONSOLE_POINTS_CHECKOUT_URL: "https://user:pass@checkout.example.test/" },
    /HTTPS URL/,
  ],
  [
    "a checkout fragment",
    { CONSOLE_POINTS_CHECKOUT_URL: "https://checkout.example.test/#pay" },
    /HTTPS URL/,
  ],
  ["a short payment token", { CONSOLE_POINTS_PAYMENT_TOKEN: "short" }, /at least 32 characters/],
  [
    "a checkout without a payment token",
    { CONSOLE_POINTS_PAYMENT_TOKEN: undefined },
    /requires CONSOLE_POINTS_PAYMENT_TOKEN/,
  ],
])("points checkout configuration rejects %s", (_, overrides, message) => {
  expect(() =>
    loadConsoleConfigFromEnv({
      ...pointsEnv,
      CONSOLE_SELF_SERVICE_BILLING_UNIT: "POINTS",
      ...overrides,
    }),
  ).toThrow(message);
});
