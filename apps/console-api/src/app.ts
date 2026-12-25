import { checkDbReadiness } from "@gateway/db";
import { applyApiSecurityHeaders, clientAddress, inCidrs } from "@gateway/runtime";
import { Hono, type MiddlewareHandler } from "hono";
import {
  createConsoleDeps,
  type ConsoleDeps,
  type ConsoleEnv,
  type CreateConsoleDepsOptions,
} from "./deps.ts";
import { errorJson, handleConsoleError } from "./http.ts";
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
import { registerAdminPricingLifecycleRoutes } from "./routes/admin-pricing-lifecycle.ts";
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
import {
  createCsrfMiddleware,
  createSessionMiddleware,
  isPublicAdminRoute,
  isPublicClientRoute,
  PAYMENT_WEBHOOK_CSRF_EXEMPT_RE,
  resolveSessionFromRequest,
} from "./security.ts";

const LOOPBACK_CIDRS = ["127.0.0.0/8", "::1/128"] as const;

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
  const options = {
    referrerPolicy: surface === "admin" ? "no-referrer" : "strict-origin-when-cross-origin",
    frameDeny: true,
    strictCsp: true,
    permissionsPolicy: true,
    defaultNoStore: true,
  } as const;
  return async (c, next) => {
    await next();
    try {
      applyApiSecurityHeaders(c.res.headers, options);
    } catch {
      const cloned = new Headers(c.res.headers);
      applyApiSecurityHeaders(cloned, options);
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
    if (surface === "client" && dbReady.error) {
      console.error(
        JSON.stringify({
          service: "console-api",
          event: "readyz_db_error",
          surface,
          error: dbReady.error,
        }),
      );
    }
    const dbPayload =
      surface === "client"
        ? {
            ok: dbReady.ok,
            schemaVersion: dbReady.schemaVersion,
            currentMonthPartitionReady: dbReady.currentMonthPartitionReady,
            nextMonthPartitionReady: dbReady.nextMonthPartitionReady,
          }
        : dbReady;
    return c.json(
      {
        status: ready ? "ready" : "not_ready",
        service: "console-api",
        surface,
        db: dbPayload,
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
  const requireClientSession = createSessionMiddleware(deps.db, deps.config, "client");
  clientApp.use("/api/v1/*", async (c, next) => {
    if (isPublicClientRoute(c.req.method, c.req.path)) {
      await next();
      return;
    }
    return requireClientSession(c, next);
  });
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
  const requireAdminSession = createSessionMiddleware(deps.db, deps.config, "admin");
  adminApp.use("/admin/v1/*", async (c, next) => {
    if (isPublicAdminRoute(c.req.method, c.req.path)) {
      await next();
      return;
    }
    return requireAdminSession(c, next);
  });
  registerHealthEndpoints(adminApp, deps, "admin");
  adminApp.get("/metrics", async (c) => {
    const peerIp = c.env?.peerIp?.trim() ?? "";
    const resolvedIp = c.get("clientIp")?.trim() ?? "";
    const hasForwardedHeader = Boolean(
      c.req.header("x-forwarded-for")?.trim() || c.req.header("x-real-ip")?.trim(),
    );
    const isDirectLoopback =
      peerIp.length > 0 &&
      inCidrs(peerIp, LOOPBACK_CIDRS) &&
      (resolvedIp.length === 0 || inCidrs(resolvedIp, LOOPBACK_CIDRS)) &&
      !(hasForwardedHeader && deps.config.trustedProxyCidrs.length === 0);
    if (!isDirectLoopback) {
      const resolved = await resolveSessionFromRequest({
        db: deps.db,
        config: deps.config,
        audience: "admin",
        cookieHeader: c.req.header("cookie"),
      });
      if (!resolved.ok) {
        return errorJson(c, resolved.status, resolved.code, resolved.message);
      }
    }
    return new Response(deps.metrics.renderPrometheus(), {
      status: 200,
      headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  });
  registerAdminAuthRoutes(adminApp, deps);
  registerAdminQuickstartRoutes(adminApp, deps);
  registerAdminCurrencyRoutes(adminApp, deps);
  registerAdminChannelHealthRoutes(adminApp, deps);
  registerAdminChannelRoutes(adminApp, deps);
  registerAdminCatalogRoutes(adminApp, deps);
  registerAdminOnboardingRoutes(adminApp, deps);
  registerAdminPricingRoutes(adminApp, deps);
  registerAdminPricingLifecycleRoutes(adminApp, deps);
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
      await deps.redis?.close().catch(() => undefined);
      if (deps.ownsQuotaGuard) {
        await deps.quotaGuard.close().catch(() => undefined);
      }
      if (deps.ownsDb) {
        await deps.db.close({ timeout: 5 }).catch(() => undefined);
      }
    },
  };
}
