import { canonical, DomainError } from "@gateway/kernel";
import { plannedProtocol } from "@gateway/ai";
import type {
  ConfigSnapshot,
  RouteRecord,
  ValidateExpandedModelRoutes,
  ValidateRouteWrite,
} from "@gateway/ledger";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import { credentialValidator } from "./inference/ai.ts";
import {
  assertCompatibleProviderOverrides,
  compileRouteBinding,
  validateRouteBinding,
} from "./inference/provider-binding.ts";
import type { InternalApiDeps } from "./internal-route-types.ts";

async function catalogValidationSnapshot(deps: InternalApiDeps) {
  const stamp = await deps.catalog.getEpochStamp();
  await deps.snapshot.refreshTo(stamp.version);
  const snapshot = deps.snapshot.get();
  function confirmStamp() {
    if (snapshot.epoch !== stamp.version || snapshot.lineageToken !== stamp.lineageToken) {
      throw new DomainError("catalog_revision_changed", "Configuration epoch changed");
    }
    return stamp;
  }
  return { snapshot, confirmStamp };
}

function activeChannel(snapshot: ConfigSnapshot, route: RouteRecord) {
  const channel = snapshot.channels.get(route.channel_id);
  return channel?.state === "ACTIVE" &&
    snapshot.accounts.get(channel.account_id)?.state === "ACTIVE"
    ? channel
    : undefined;
}

function validateAdapter(deps: InternalApiDeps, snapshot: ConfigSnapshot, route: RouteRecord) {
  const channel = snapshot.channels.get(route.channel_id);
  if (!channel) throw new Error("Channel is unavailable");
  validateRouteBinding(snapshot, channel, route, {
    validateCredentials: credentialValidator(deps.snapshot.decryptChannelSecret(channel)),
    wasmExecutor: deps.wasmExecutor,
    signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem,
  });
}

function assertRouteAdapter(deps: InternalApiDeps, snapshot: ConfigSnapshot, route: RouteRecord) {
  try {
    validateAdapter(deps, snapshot, route);
  } catch {
    throw new DomainError(
      "invalid_route_operations",
      `Route ${route.id} cannot serve model operations ${route.operations.join(", ")}`,
    );
  }
}

export async function validateModelRouteExpansion(
  deps: InternalApiDeps,
): Promise<ValidateExpandedModelRoutes> {
  const { snapshot, confirmStamp } = await catalogValidationSnapshot(deps);
  return (routes, added) => {
    const stamp = confirmStamp();
    const uncovered = new Set(added);
    for (const route of routes) {
      const operations = added.filter((operation) => route.operations.includes(operation));
      if (!operations.length) continue;
      assertRouteAdapter(deps, snapshot, { ...route, operations });
      if (activeChannel(snapshot, route)) {
        for (const operation of operations) uncovered.delete(operation);
      }
    }
    if (uncovered.size) {
      throw new DomainError(
        "invalid_route_operations",
        `No active route supports model operations ${[...uncovered].join(", ")}`,
      );
    }
    return stamp;
  };
}

export async function upsertValidatedRoute(
  deps: InternalApiDeps,
  input: Parameters<InternalApiDeps["catalog"]["upsertRoute"]>[0],
) {
  for (let remaining = 2; ; remaining--) {
    try {
      return await deps.catalog.upsertRoute(input, await validateRouteOperations(deps));
    } catch (error) {
      if (
        remaining === 0 ||
        !(error instanceof DomainError) ||
        error.code !== "catalog_revision_changed"
      )
        throw error;
    }
  }
}

async function validateRouteOperations(deps: InternalApiDeps): Promise<ValidateRouteWrite> {
  const { snapshot, confirmStamp } = await catalogValidationSnapshot(deps);
  return (route, previous) => {
    const changedAdapter =
      !previous ||
      canonical(previous.operation_allowlist) !== canonical(route.operation_allowlist) ||
      previous.channel_id !== route.channel_id ||
      previous.upstream_model !== route.upstream_model ||
      canonical(previous.adapter_overrides) !== canonical(route.adapter_overrides) ||
      canonical(previous.request_policy) !== canonical(route.request_policy);
    const checkAdapter = route.enabled && (!previous?.enabled || changedAdapter);
    const model = snapshot.models.get(route.model_name);
    const wasEnabled = previous?.enabled && model?.enabled && (!route.enabled || changedAdapter);
    const binding = route.enabled ? route.adapter_overrides.tokenizer : undefined;
    if (!binding && !checkAdapter && !wasEnabled && !changedAdapter) return;
    const stamp = confirmStamp();
    if (changedAdapter) {
      const channel = snapshot.channels.get(route.channel_id);
      const resolved = channel
        ? resolvePinnedProviderPlugin(channel.adapter_version_id, snapshot)
        : undefined;
      if (resolved) assertCompatibleProviderOverrides(resolved, route.adapter_overrides);
    }
    if (checkAdapter) assertRouteAdapter(deps, snapshot, route);
    if (wasEnabled) assertRetainedCoverage(deps, snapshot, route);
    if (binding) {
      const channel = snapshot.channels.get(route.channel_id);
      const provider = channel && compileRouteBinding(snapshot, channel, route);
      const profile = snapshot.plugins.get(binding.plugin_id)?.manifest.tokenizer as
        { protocol?: unknown } | undefined;
      if (
        !provider ||
        !profile ||
        !route.operations.some(
          (operation) => plannedProtocol(provider, operation, true) === profile.protocol,
        )
      )
        throw new DomainError(
          "invalid_plugin_binding",
          "Route has no compatible tokenizer stream protocol",
        );
    }
    return stamp;
  };
}

function assertRetainedCoverage(
  deps: InternalApiDeps,
  snapshot: ConfigSnapshot,
  next: RouteRecord,
) {
  const current = snapshot.routesByModel.get(next.model_name) ?? [];
  const reachable = (route: RouteRecord) => {
    if (!route.enabled) return [];
    const channel = activeChannel(snapshot, route);
    if (!channel || deps.snapshot.pluginSignal(route, channel).aborted) return [];
    if (!snapshot.prices.has(route.billing_price_id) || !snapshot.prices.has(route.cost_version_id))
      return [];
    return route.operations.filter((operation) => {
      try {
        validateAdapter(deps, snapshot, { ...route, operations: [operation] });
        return true;
      } catch {
        return false;
      }
    });
  };
  const remaining = new Set(
    current.flatMap((route) => reachable(route.id === next.id ? next : route)),
  );
  const edited = current.find((route) => route.id === next.id);
  const lost = (edited ? reachable(edited) : []).filter((operation) => !remaining.has(operation));
  if (lost.length)
    throw new DomainError(
      "invalid_route_operations",
      `No remaining active route supports model operations ${lost.join(", ")}`,
    );
}
