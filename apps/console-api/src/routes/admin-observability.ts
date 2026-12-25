import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { registerAdminAsyncTaskRoutes } from "./admin-async-tasks.ts";
import { registerAdminChargeRoutes } from "./admin-charges.ts";
import { registerAdminRequestLogRoutes } from "./admin-request-logs.ts";

export function registerAdminObservabilityRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  registerAdminRequestLogRoutes(app, deps);
  registerAdminChargeRoutes(app, deps);
  registerAdminAsyncTaskRoutes(app, deps);
}
