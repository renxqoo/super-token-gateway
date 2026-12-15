import { Hono } from "hono";
import { createAdminCatalogRoutes } from "./admin-catalog.ts";
import { createAdminCurrencyRoutes } from "./admin-currencies.ts";
import { createAdminFinanceRoutes } from "./admin-finance.ts";
import { createAdminRouteReleaseRoutes } from "./admin-route-releases.ts";
import { createAdminOpsRoutes } from "./admin-ops.ts";
import { createAdminUsageMonitorRoutes } from "./admin-usage-monitor.ts";
import { createAdminParityRoutes } from "./admin-parity.ts";
import { createAdminSystemSettingsRoutes } from "./admin-system-settings.ts";
import { createAdminInvoiceRoutes } from "./invoices.ts";
import { createAdminSupportRoutes } from "./support.ts";
import { createAdminPointPurchaseRoutes } from "./point-purchases.ts";
import { requirePlatformAdmin, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

const PROTECTED_PREFIXES = [
  "/upstream-accounts",
  "/upstream-accounts/*",
  "/channels",
  "/channels/*",
  "/pricing-templates",
  "/pricing-templates/*",
  "/pricing-modifiers",
  "/pricing-modifiers/*",
  "/fx-rates",
  "/fx-rates/*",
  "/currencies",
  "/currencies/*",
  "/pricing/*",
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
  "/releases",
  "/releases/*",
  "/overview/*",
  "/providers/*",
  "/gateway/*",
  "/analytics/*",
  "/playground/*",
  "/api-keys",
  "/api-keys/*",
  "/enterprise-openings",
  "/audit-logs",
  "/request-logs",
  "/users",
  "/users/*",
  "/orgs",
  "/orgs/*",
  "/billing-accounts",
  "/billing-accounts/*",
  "/system-settings",
  "/system-settings/*",
  "/invoices",
  "/invoices/*",
  "/support/*",
];

export function createAdminRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const adminOnly = requirePlatformAdmin(deps);
  for (const pattern of PROTECTED_PREFIXES) {
    app.use(pattern, adminOnly);
  }
  for (const path of [
    "/channels/*",
    "/upstream-accounts",
    "/models",
    "/routes",
    "/sync/reconcile",
  ]) {
    app.use(path, async (c, next) => {
      if (!c.req.path.includes("/channels/health")) {
        const { stale } = await deps.sync.refreshInventory(c.req.method === "GET");
        c.set("catalogStale", stale);
      }
      return next();
    });
  }
  app.route("/", createAdminCatalogRoutes(deps));
  app.route("/", createAdminCurrencyRoutes(deps));
  app.route("/", createAdminRouteReleaseRoutes(deps));
  app.route("/", createAdminFinanceRoutes(deps));
  app.route("/", createAdminPointPurchaseRoutes(deps));
  app.route("/", createAdminOpsRoutes(deps));
  app.route("/", createAdminUsageMonitorRoutes(deps));
  app.route("/", createAdminParityRoutes(deps));
  app.route("/", createAdminSystemSettingsRoutes(deps));
  app.route("/", createAdminInvoiceRoutes(deps));
  app.route("/", createAdminSupportRoutes(deps));
  return app;
}
