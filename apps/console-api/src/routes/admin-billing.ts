import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { registerAdminBillingCommerceRoutes } from "./admin-billing-commerce.ts";
import { registerAdminBillingWalletRoutes } from "./admin-billing-wallets.ts";

export function registerAdminBillingRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  registerAdminBillingWalletRoutes(app, deps);
  registerAdminBillingCommerceRoutes(app, deps);
}
