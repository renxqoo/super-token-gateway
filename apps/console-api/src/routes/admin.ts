import { Hono } from "hono";
import { createAdminCatalogRoutes } from "./admin-catalog.ts";
import { createAdminFinanceRoutes } from "./admin-finance.ts";
import { createAdminRouteReleaseRoutes } from "./admin-route-releases.ts";
import { createAdminOpsRoutes } from "./admin-ops.ts";
import { createAdminUsageMonitorRoutes } from "./admin-usage-monitor.ts";
import { requirePlatformAdmin, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

const PROTECTED_PREFIXES = [
  "/upstream-accounts",
  "/upstream-accounts/*",
  "/channels",
  "/channels/*",
  "/pricing-templates",
  "/pricing-templates/*",
  "/models",
  "/models/*",
  "/routes",
  "/routes/*",
  "/pricing-overrides",
  "/pricing-overrides/*",
  "/sync/*",
  "/finance/*",
  "/usage-monitor/*",
  "/plugins",
  "/plugins/*",
  "/plugin-releases",
  "/plugin-releases/*",
  "/providers/*",
  "/audit-logs",
  "/request-logs",
  "/users",
  "/users/*",
  "/orgs/*",
  "/billing-accounts",
  "/billing-accounts/*",
];

export function createAdminRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const adminOnly = requirePlatformAdmin(deps);
  for (const pattern of PROTECTED_PREFIXES) {
    app.use(pattern, adminOnly);
  }
  app.route("/", createAdminCatalogRoutes(deps));
  app.route("/", createAdminRouteReleaseRoutes(deps));
  app.route("/", createAdminFinanceRoutes(deps));
  app.route("/", createAdminOpsRoutes(deps));
  app.route("/", createAdminUsageMonitorRoutes(deps));
  return app;
}
