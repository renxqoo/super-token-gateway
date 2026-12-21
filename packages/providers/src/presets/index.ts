import type { DeclarativeProviderConfig } from "@gateway/ai";
import { CHINA_FRONTIER_PRESETS } from "./china-frontier.ts";
import { CLOUD_ENTERPRISE_PRESETS } from "./cloud-enterprise.ts";
import { GENERIC_PRESETS } from "./generic.ts";
import { GLOBAL_FRONTIER_PRESETS } from "./global-frontier.ts";
import { INFERENCE_CLOUD_PRESETS } from "./inference-clouds.ts";
import type { ProviderPreset, ProviderPresetDefinition } from "./types.ts";

const RAW_PRESETS: readonly ProviderPresetDefinition[] = [
  ...GLOBAL_FRONTIER_PRESETS,
  ...CLOUD_ENTERPRISE_PRESETS,
  ...CHINA_FRONTIER_PRESETS,
  ...INFERENCE_CLOUD_PRESETS,
  ...GENERIC_PRESETS,
];

function computePresetDigest(
  key: string,
  version: string,
  config: DeclarativeProviderConfig,
): string {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify({ key, version, kind: "DECLARATIVE", config }))
    .digest("hex");
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = RAW_PRESETS.map((preset) => ({
  ...preset,
  digest: computePresetDigest(preset.key, preset.version, preset.config),
}));

const PRESET_ALIASES: Readonly<Record<string, string>> = {
  "openai-compatible": "openai_compatible",
};

const PRESET_MAP = new Map<string, ProviderPreset>(
  PROVIDER_PRESETS.map((preset) => [preset.key, preset]),
);

function normalizePresetKey(key: string): string {
  const lowered = key.trim().toLowerCase();
  return PRESET_ALIASES[lowered] ?? lowered;
}

export function listProviderPresets(): ProviderPreset[] {
  return PROVIDER_PRESETS.map((preset) => ({
    ...preset,
    config: structuredClone(preset.config),
  }));
}

export function getProviderPreset(key: string): ProviderPreset | null {
  const hit = PRESET_MAP.get(normalizePresetKey(key));
  return hit ? { ...hit, config: structuredClone(hit.config) } : null;
}

export function getProviderPresetReadonly(key: string): Readonly<ProviderPreset> | null {
  return PRESET_MAP.get(normalizePresetKey(key)) ?? null;
}

export function hasProviderPreset(key: string): boolean {
  return PRESET_MAP.has(normalizePresetKey(key));
}
