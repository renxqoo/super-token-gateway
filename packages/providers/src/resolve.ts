import {
  sanitizeProviderHeaders,
  type DeclarativeProvider,
  type DeclarativeProviderConfig,
  type ProviderAdapterOverrides,
} from "@gateway/ai";
import { getProviderPresetReadonly } from "./presets/index.ts";
import type { ProviderPreset } from "./presets/types.ts";

export type ChannelProviderConfig = {
  readonly base_url?: string | undefined;
  readonly extra_headers?: Readonly<Record<string, string>> | undefined;
  readonly routing_policy?:
    | {
        readonly extra_headers?: Readonly<Record<string, string>> | undefined;
      }
    | undefined;
  readonly adapter_overrides?: ProviderAdapterOverrides | undefined;
};

export type ResolvedChannelProvider = {
  readonly preset: Readonly<ProviderPreset>;
  readonly baseUrl: string;
  readonly provider: DeclarativeProvider;
};

function mergeExtraHeaders(
  presetConfig: DeclarativeProviderConfig,
  channelConfig?: ChannelProviderConfig,
): DeclarativeProviderConfig {
  const routingHeaders = channelConfig?.routing_policy?.extra_headers;
  const directHeaders = channelConfig?.extra_headers;
  const overrideHeaders = channelConfig?.adapter_overrides?.extra_headers;
  if (!routingHeaders && !directHeaders && !overrideHeaders) {
    return presetConfig;
  }
  const combined = sanitizeProviderHeaders({
    ...presetConfig.extra_headers,
    ...routingHeaders,
    ...directHeaders,
    ...overrideHeaders,
  });
  return {
    ...presetConfig,
    ...(Object.keys(combined).length > 0 ? { extra_headers: combined } : {}),
  };
}

export function resolveProvider(
  presetKey: string,
  channelConfig?: ChannelProviderConfig,
): DeclarativeProvider | null {
  const preset = getProviderPresetReadonly(presetKey);
  if (!preset) return null;
  const config = mergeExtraHeaders(preset.config, channelConfig);
  return {
    name: preset.key,
    version: preset.version,
    source: "builtin",
    plugin_id: null,
    kind: "DECLARATIVE",
    config,
  };
}

export function resolveChannelProvider(
  presetKey: string,
  channelConfig?: ChannelProviderConfig,
): ResolvedChannelProvider | null {
  const preset = getProviderPresetReadonly(presetKey);
  if (!preset) return null;
  const config = mergeExtraHeaders(preset.config, channelConfig);
  const baseUrl = channelConfig?.base_url?.trim() || preset.default_base_url;
  return {
    preset,
    baseUrl,
    provider: {
      name: preset.key,
      version: preset.version,
      source: "builtin",
      plugin_id: null,
      kind: "DECLARATIVE",
      config,
    },
  };
}
