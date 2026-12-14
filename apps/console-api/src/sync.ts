import type { SQL } from "bun";
import type { ConsoleDrizzle } from "./db/schema.ts";
import {
  applyChannelBindings,
  applyChannelBindingSnapshots,
  readChannelBindings,
  readChannelBindingSnapshots,
} from "./channel-bindings.ts";
import type { GatewayClient } from "./gateway-client.ts";
import { createConsoleCatalogSync } from "./sync-catalog.ts";
import { createConsoleAdmissionSync } from "./sync-admission.ts";
import { createConsoleReconciler } from "./sync-reconciler.ts";
import { createCreditPolicySync } from "./sync-credit-policy.ts";
import { createConsoleRouteReleases } from "./route-releases.ts";
import { createEntityLocker } from "./sync-state.ts";

import { createCatalogProjection } from "./catalog-projection.ts";

export function createConsoleSync(
  db: SQL,
  orm: ConsoleDrizzle,
  gateway: GatewayClient,
  securityToken: string | undefined,
) {
  const withEntityLock = createEntityLocker(db);
  const admission = createConsoleAdmissionSync(orm, gateway, withEntityLock, securityToken);
  const creditPolicy = createCreditPolicySync(
    gateway,
    withEntityLock,
    admission.syncBillingAccountLocked,
  );
  const catalog = createConsoleCatalogSync(
    orm,
    gateway,
    withEntityLock,
    admission.ensureBillingAccountSynced,
  );
  const routeReleases = createConsoleRouteReleases(orm, gateway);
  return {
    refreshInventory: createCatalogProjection(db, gateway),
    admission,
    creditPolicy,
    routeReleases,
    catalog,
    refreshChannelBindings: (bindings: unknown) =>
      applyChannelBindings(db, readChannelBindings(bindings)),
    refreshChannelBindingSnapshots: (snapshots: unknown) =>
      applyChannelBindingSnapshots(db, readChannelBindingSnapshots(snapshots)),
    reconcilePending: createConsoleReconciler(db, orm, admission, catalog, creditPolicy),
  };
}

export type ConsoleSync = ReturnType<typeof createConsoleSync>;
