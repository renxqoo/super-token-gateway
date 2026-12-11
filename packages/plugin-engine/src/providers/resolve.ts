import type { ConfigSnapshot, PluginRecord } from "@gateway/ledger";
import type {
  DeclarativeProvider,
  DeclarativeProviderConfig,
  WasmProvider,
  WasmProviderConfig,
} from "@gateway/ai";
import { getBuiltinProviderReadonly, type BuiltinProviderPreset } from "./builtins.ts";
import { deepseek } from "./builtins/deepseek.ts";

export type PinnedProvider =
  | (DeclarativeProvider & { source: "db_pinned"; plugin_id: string; plugin: PluginRecord })
  | (WasmProvider & { plugin: PluginRecord });

export type BuiltinProvider = DeclarativeProvider & {
  source: "builtin";
  plugin_id: null;
  preset: BuiltinProviderPreset;
};

export type ProviderPlugin = PinnedProvider | BuiltinProvider;

function resolveRegisteredProvider(plugin: PluginRecord | undefined): PinnedProvider | null {
  if (!plugin?.enabled || plugin.capability !== "PROVIDER" || !plugin.provider_config) return null;
  const revision = {
    source: "db_pinned" as const,
    name: plugin.name,
    version: plugin.version,
    plugin_id: plugin.id,
    plugin,
  };
  if (plugin.kind === "WASM") {
    return { ...revision, kind: "WASM", config: plugin.provider_config as WasmProviderConfig };
  }
  if (plugin.kind === "DECLARATIVE") {
    return {
      ...revision,
      kind: "DECLARATIVE",
      config: plugin.provider_config as DeclarativeProviderConfig,
      deepSeekMessages: plugin.builtin === true && plugin.name === deepseek.name,
    };
  }
  return null;
}

export function resolvePinnedProviderPlugin(
  providerPluginId: string | null | undefined,
  snapshot: Pick<ConfigSnapshot, "plugins"> | null,
): PinnedProvider | null {
  return providerPluginId
    ? resolveRegisteredProvider(snapshot?.plugins.get(providerPluginId))
    : null;
}

export function resolveProviderPlugin(
  channelKind: string,
  providerPluginId: string | null | undefined,
  snapshot: Pick<ConfigSnapshot, "plugins"> | null,
): ProviderPlugin | null {
  if (providerPluginId) return resolvePinnedProviderPlugin(providerPluginId, snapshot);

  const builtin = getBuiltinProviderReadonly(channelKind);
  if (!builtin) return null;
  return {
    source: "builtin",
    name: builtin.name,
    version: builtin.version,
    plugin_id: null,
    kind: "DECLARATIVE",
    config: builtin.provider_config,
    deepSeekMessages: builtin.name === deepseek.name,
    preset: builtin,
  };
}
