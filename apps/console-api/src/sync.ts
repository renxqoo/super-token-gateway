import type { SQL } from "bun";
import { eq, sql } from "drizzle-orm";
import { channels, type ConsoleDrizzle } from "./db/schema.ts";
import type { GatewayClient } from "./gateway-client.ts";
import { createConsoleCatalogSync } from "./sync-catalog.ts";
import { createConsoleAdmissionSync } from "./sync-admission.ts";
import { createConsoleReconciler } from "./sync-reconciler.ts";
import { createConsoleRouteReleases } from "./route-releases.ts";
import { createEntityLocker, LOCK_NS } from "./sync-state.ts";

export function createConsoleSync(db: SQL, orm: ConsoleDrizzle, gateway: GatewayClient) {
  const withEntityLock = createEntityLocker(db);
  const admission = createConsoleAdmissionSync(orm, gateway, withEntityLock);
  const catalog = createConsoleCatalogSync(
    orm,
    gateway,
    withEntityLock,
    admission.ensureBillingAccountSynced,
  );
  const routeReleases = createConsoleRouteReleases(orm, gateway);
  async function refreshChannelBindings(channelIds: ReadonlySet<string>): Promise<void> {
    for (const id of channelIds) {
      await withEntityLock(LOCK_NS.channel, id, async (orm) => {
        const { items } = await gateway.listChannels();
        const binding = items.find((channel) => channel.id === id);
        if (!binding) return;
        await orm
          .update(channels)
          .set({ providerPluginId: binding.provider_plugin_id, updatedAt: sql`now()` })
          .where(eq(channels.id, id));
      });
    }
  }
  return {
    admission,
    routeReleases,
    catalog,
    refreshChannelBindings,
    reconcilePending: createConsoleReconciler(db, orm, admission, catalog),
  };
}

export type ConsoleSync = ReturnType<typeof createConsoleSync>;
