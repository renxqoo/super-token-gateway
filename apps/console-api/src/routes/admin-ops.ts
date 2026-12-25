import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { registerAdminAuditLogRoutes } from "./admin-audit-logs.ts";
import { registerAdminOverviewRoutes } from "./admin-overview.ts";
import { registerAdminUserManagementRoutes } from "./admin-users.ts";

export function registerAdminOpsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  registerAdminUserManagementRoutes(app, deps);
  registerAdminOverviewRoutes(app, deps);
  registerAdminAuditLogRoutes(app, deps);
}
