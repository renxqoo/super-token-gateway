import { and, asc, eq, inArray } from "drizzle-orm";
import type { Operation } from "@gateway/ai/values";
import { DomainError } from "@gateway/kernel";
import { routeConfiguration } from "./catalog-records.ts";
import { channels, plugins, routes, type LedgerDrizzle } from "./schema.ts";
import type {
  AdapterOverrides,
  EpochStamp,
  PluginPipelineStep,
  RouteConfiguration,
  RouteRecord,
} from "./types.ts";

export type ValidateExpandedModelRoutes = (
  routes: RouteRecord[],
  added: readonly Operation[],
) => EpochStamp;
export type ValidateRouteWrite = (
  route: RouteRecord,
  previous: RouteConfiguration | null,
) => EpochStamp | undefined;

export function assertRouteOperationAllowlist(
  allowlist: Operation[] | null,
  model: readonly Operation[],
) {
  if (
    allowlist &&
    (!allowlist.length ||
      new Set(allowlist).size !== allowlist.length ||
      allowlist.some((operation) => !model.includes(operation)))
  )
    throw new DomainError(
      "invalid_route_operations",
      "Route operations must be a nonempty subset of the model",
    );
}

export async function validateModelRouteChange(
  tx: Pick<LedgerDrizzle, "select">,
  name: string,
  previous: { operations: Operation[]; enabled: boolean },
  next: { operations: Operation[]; enabled: boolean },
  validate?: ValidateExpandedModelRoutes,
) {
  const removed = previous.operations.some((operation) => !next.operations.includes(operation));
  const added = next.enabled
    ? next.operations.filter(
        (operation) => !previous.enabled || !previous.operations.includes(operation),
      )
    : [];
  if (!removed && (!added.length || !validate)) return;
  const bound = await tx.select().from(routes).where(eq(routes.modelName, name));
  if (removed)
    for (const route of bound)
      assertRouteOperationAllowlist(route.operationAllowlist, next.operations);
  const active = bound
    .filter((route) => route.enabled)
    .map((route) => ({
      ...routeConfiguration(route),
      operations: route.operationAllowlist ?? next.operations,
    }));
  if (added.length && active.length) return validate?.(active, added);
}

export async function assertRoutePluginBindings(
  tx: Pick<LedgerDrizzle, "select">,
  channelId: string,
  upstreamModel: string,
  pluginPipeline: PluginPipelineStep[],
  adapterOverrides: AdapterOverrides,
) {
  const contentIds = new Set(
    pluginPipeline.filter((step) => step.enabled !== false).map((step) => step.plugin_id),
  );
  const tokenizerId = adapterOverrides.tokenizer?.plugin_id;
  const ids = tokenizerId ? [...contentIds, tokenizerId] : [...contentIds];
  const available = ids.length
    ? await tx
        .select({
          id: plugins.id,
          capability: plugins.capability,
          manifest: plugins.manifest,
        })
        .from(plugins)
        .where(and(inArray(plugins.id, ids), eq(plugins.enabled, true)))
        .orderBy(asc(plugins.id))
        .for("share")
    : [];
  for (const plugin of available) {
    if (plugin.capability === "CONTENT") contentIds.delete(plugin.id);
  }
  if (contentIds.size) {
    throw new DomainError("invalid_plugin_binding", "Route requires an enabled content plugin");
  }
  if (tokenizerId) {
    const tokenizer = available.find(
      (plugin) => plugin.id === tokenizerId && plugin.capability === "TOKENIZER",
    );
    const profile = tokenizer?.manifest.tokenizer as
      { upstream_model?: unknown; provider?: unknown } | undefined;
    const [provider] = await tx
      .select({ name: plugins.name })
      .from(channels)
      .innerJoin(plugins, eq(channels.adapterVersionId, plugins.id))
      .where(eq(channels.id, channelId));
    if (
      !provider ||
      profile?.provider !== provider.name ||
      profile?.upstream_model !== upstreamModel
    ) {
      throw new DomainError(
        "invalid_plugin_binding",
        "Route tokenizer must match the enabled provider and upstream model",
      );
    }
  }
}
