import { checkDbReadiness } from "@gateway/db";
import { clientAddress } from "@gateway/runtime";
import { Hono, type MiddlewareHandler } from "hono";
import {
  createConsoleDeps,
  type ConsoleDeps,
  type ConsoleEnv,
  type CreateConsoleDepsOptions,
} from "./deps.ts";
import { handleConsoleError } from "./http.ts";
import { registerAdminAnalyticsRoutes } from "./routes/admin-analytics.ts";
import { registerAdminApiKeyRoutes } from "./routes/admin-api-keys.ts";
import { registerAdminAuthRoutes } from "./routes/admin-auth.ts";
import { registerAdminBillingRoutes } from "./routes/admin-billing.ts";
import { registerAdminCatalogRoutes } from "./routes/admin-catalog.ts";
import { registerAdminChannelHealthRoutes } from "./routes/admin-channel-health.ts";
import { registerAdminChannelRoutes } from "./routes/admin-channels.ts";
import {
  registerAdminCurrencyRoutes,
  registerClientCurrencyRoutes,
} from "./routes/admin-currencies.ts";
import { registerAdminEnterpriseOpsRoutes } from "./routes/admin-enterprise-ops.ts";
import { registerAdminEnterpriseRoutes } from "./routes/admin-enterprise.ts";
import { registerAdminObservabilityRoutes } from "./routes/admin-observability.ts";
import { registerAdminOnboardingRoutes } from "./routes/admin-onboarding.ts";
import { registerAdminOpsActionsRoutes } from "./routes/admin-ops-actions.ts";
import { registerAdminOpsRoutes } from "./routes/admin-ops.ts";
import { registerAdminOrgRoutes } from "./routes/admin-orgs.ts";
import { registerAdminPricingRuleRoutes } from "./routes/admin-pricing-rules.ts";
import { registerAdminPricingRoutes } from "./routes/admin-pricing.ts";
import { registerAdminQuickstartRoutes } from "./routes/admin-quickstart.ts";
import { registerAdminSettingsRoutes } from "./routes/admin-settings.ts";
import { registerAdminUsageMonitorRoutes } from "./routes/admin-usage-monitor.ts";
import { registerClientAlertRoutes } from "./routes/client-alerts.ts";
import { registerClientAuthRoutes } from "./routes/client-auth.ts";
import { registerClientBillingRoutes } from "./routes/client-billing.ts";
import { registerClientCommerceRoutes } from "./routes/client-commerce.ts";
import { registerClientEnterpriseRoutes } from "./routes/client-enterprise.ts";
import { registerClientObservabilityRoutes } from "./routes/client-observability.ts";
import { registerClientOrgRoutes } from "./routes/client-orgs.ts";
import {
  registerAdminPlaygroundRoutes,
  registerClientPlaygroundRoutes,
} from "./routes/client-playground.ts";
import {
  registerAdminEnterpriseApplicationRoutes,
  registerClientEnterpriseApplicationRoutes,
} from "./routes/enterprise-applications.ts";
import {
  createOrgIpAllowlistMiddleware,
  registerAdminRiskControlRoutes,
  registerClientRiskControlRoutes,
} from "./routes/rate-limit-overrides.ts";
import { createCsrfMiddleware, PAYMENT_WEBHOOK_CSRF_EXEMPT_RE } from "./security.ts";

export type CreateConsoleAppsOptions = CreateConsoleDepsOptions;

export type ConsoleAppsInstance = {
  readonly clientApp: Hono<ConsoleEnv>;
  readonly adminApp: Hono<ConsoleEnv>;
  readonly deps: ConsoleDeps;
  start(): Promise<void>;
  close(): Promise<void>;
};

function createSecurityHeadersMiddleware(
  surface: "client" | "admin",
): MiddlewareHandler<ConsoleEnv> {
  const referrerPolicy = surface === "admin" ? "no-referrer" : "strict-origin-when-cross-origin";
  return async (c, next) => {
    await next();
    const path = c.req.path;
    const forceNoStore =
      surface === "admin" || path.startsWith("/api/v1/auth/") || path.startsWith("/api/v1/orgs/");
    const apply = (headers: Headers) => {
      if (!headers.has("x-content-type-options")) {
        headers.set("x-content-type-options", "nosniff");
      }
      if (!headers.has("x-frame-options")) {
        headers.set("x-frame-options", "DENY");
      }
      if (!headers.has("referrer-policy")) {
        headers.set("referrer-policy", referrerPolicy);
      }
      if (!headers.has("permissions-policy")) {
        headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
      }
      if (!headers.has("content-security-policy")) {
        headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
      }
      if (forceNoStore && !headers.has("cache-control")) {
        headers.set("cache-control", "no-store");
        headers.set("pragma", "no-cache");
      }
    };
    try {
      apply(c.res.headers);
    } catch {
      const cloned = new Headers(c.res.headers);
      apply(cloned);
      c.res = new Response(c.res.body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: cloned,
      });
    }
  };
}

function registerHealthEndpoints(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
  surface: "client" | "admin",
): void {
  app.get("/livez", (c) => c.json({ status: "ok", service: "console-api", surface }));

  app.get("/readyz", async (c) => {
    const [dbReady, redisOk] = await Promise.all([
      checkDbReadiness(deps.db),
      deps.config.redisUrl ? deps.quotaGuard.ping().catch(() => false) : Promise.resolve(true),
    ]);
    const ready = dbReady.ok && redisOk;
    return c.json(
      {
        status: ready ? "ready" : "not_ready",
        service: "console-api",
        surface,
        db: dbReady,
        redis_ok: redisOk,
      },
      ready ? 200 : 503,
    );
  });
}

export function createConsoleApps(options: CreateConsoleAppsOptions): ConsoleAppsInstance {
  const deps = createConsoleDeps(options);

  const clientApp = new Hono<ConsoleEnv>();
  clientApp.onError((error, c) => handleConsoleError(c, error));
  clientApp.use("*", createSecurityHeadersMiddleware("client"));
  clientApp.use("*", async (c, next) => {
    deps.metrics.clientRequests += 1;
    const resolvedIp = clientAddress(
      c.env?.peerIp,
      c.req.header("x-forwarded-for") ?? null,
      deps.config.trustedProxyCidrs,
      c.req.header("x-real-ip") ?? null,
    );
    if (resolvedIp) c.set("clientIp", resolvedIp);
    await next();
  });
  clientApp.use(
    "/api/v1/*",
    createCsrfMiddleware({
      allowedOrigins: deps.config.clientOrigins,
      exemptPathPatterns: [PAYMENT_WEBHOOK_CSRF_EXEMPT_RE],
    }),
  );
  const orgIpGuard = createOrgIpAllowlistMiddleware(deps);
  clientApp.use("/api/v1/orgs/:orgId", orgIpGuard);
  clientApp.use("/api/v1/orgs/:orgId/*", orgIpGuard);
  registerHealthEndpoints(clientApp, deps, "client");
  registerClientAuthRoutes(clientApp, deps);
  registerClientCurrencyRoutes(clientApp, deps);
  registerClientOrgRoutes(clientApp, deps);
  registerClientEnterpriseApplicationRoutes(clientApp, deps);
  registerClientRiskControlRoutes(clientApp, deps);
  registerClientEnterpriseRoutes(clientApp, deps);
  registerClientAlertRoutes(clientApp, deps);
  registerClientBillingRoutes(clientApp, deps);
  registerClientObservabilityRoutes(clientApp, deps);
  registerClientCommerceRoutes(clientApp, deps);
  registerClientPlaygroundRoutes(clientApp, deps);
  clientApp.notFound((c) =>
    c.json({ error: { code: "not_found", message: "Route not found" } }, 404),
  );

  const adminApp = new Hono<ConsoleEnv>();
  adminApp.onError((error, c) => handleConsoleError(c, error));
  adminApp.use("*", createSecurityHeadersMiddleware("admin"));
  adminApp.use("*", async (c, next) => {
    deps.metrics.adminRequests += 1;
    const resolvedIp = clientAddress(
      c.env?.peerIp,
      c.req.header("x-forwarded-for") ?? null,
      deps.config.trustedProxyCidrs,
      c.req.header("x-real-ip") ?? null,
    );
    if (resolvedIp) c.set("clientIp", resolvedIp);
    await next();
  });
  adminApp.use(
    "/admin/v1/*",
    createCsrfMiddleware({
      allowedOrigins: deps.config.adminOrigins,
    }),
  );
  registerHealthEndpoints(adminApp, deps, "admin");
  adminApp.get(
    "/metrics",
    () =>
      new Response(deps.metrics.renderPrometheus(), {
        status: 200,
        headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
      }),
  );
  registerAdminAuthRoutes(adminApp, deps);
  registerAdminQuickstartRoutes(adminApp, deps);
  registerAdminCurrencyRoutes(adminApp, deps);
  registerAdminChannelHealthRoutes(adminApp, deps);
  registerAdminChannelRoutes(adminApp, deps);
  registerAdminCatalogRoutes(adminApp, deps);
  registerAdminOnboardingRoutes(adminApp, deps);
  registerAdminPricingRoutes(adminApp, deps);
  registerAdminPricingRuleRoutes(adminApp, deps);
  registerAdminBillingRoutes(adminApp, deps);
  registerAdminObservabilityRoutes(adminApp, deps);
  registerAdminApiKeyRoutes(adminApp, deps);
  registerAdminAnalyticsRoutes(adminApp, deps);
  registerAdminUsageMonitorRoutes(adminApp, deps);
  registerAdminEnterpriseRoutes(adminApp, deps);
  registerAdminEnterpriseApplicationRoutes(adminApp, deps);
  registerAdminEnterpriseOpsRoutes(adminApp, deps);
  registerAdminOpsActionsRoutes(adminApp, deps);
  registerAdminOpsRoutes(adminApp, deps);
  registerAdminOrgRoutes(adminApp, deps);
  registerAdminRiskControlRoutes(adminApp, deps);
  registerAdminSettingsRoutes(adminApp, deps);
  registerAdminPlaygroundRoutes(adminApp, deps);
  adminApp.notFound((c) =>
    c.json({ error: { code: "not_found", message: "Route not found" } }, 404),
  );

  let closed = false;
  return {
    clientApp,
    adminApp,
    deps,
    async start() {
      closed = false;
    },
    async close() {
      if (closed) return;
      closed = true;
      await deps.invalidator.close().catch(() => undefined);
      await deps.authRateLimiter.close().catch(() => undefined);
      await deps.oauthStateStore.close().catch(() => undefined);
      if (deps.ownsQuotaGuard) {
        await deps.quotaGuard.close().catch(() => undefined);
      }
      if (deps.ownsDb) {
        await deps.db.close({ timeout: 5 }).catch(() => undefined);
      }
    },
  };
}
