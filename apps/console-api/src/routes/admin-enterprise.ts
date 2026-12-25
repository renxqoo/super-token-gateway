import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { registerAdminMailAndArchivesRoutes } from "./admin-mail-and-archives.ts";
import { registerAdminOrgDetailRoutes } from "./admin-org-detail.ts";

export function registerAdminEnterpriseRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  registerAdminOrgDetailRoutes(app, deps);
  registerAdminMailAndArchivesRoutes(app, deps);
}
