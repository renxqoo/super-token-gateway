import type {
  DeclarativeProviderConfig,
  ProviderAdapterOverrides,
  ProviderModelProfile,
} from "./config.ts";
import type { ResolvedProvider } from "./resolved.ts";
import { mergeAdapterOverrides } from "./declarative.ts";
import { assertSafeFieldPath } from "./guards.ts";
import { isCompatibleBinaryResponse } from "./binary-response.ts";
import { resolveModelProfile } from "./model-profiles.ts";
import { compileProviderRequestRules } from "./request-rules.ts";
import { isChatReasoningField } from "../protocol/request-policy.ts";
import { ModelError } from "../values/errors.ts";

export type MergedProviderOverrides = ReturnType<typeof mergeAdapterOverrides> & {
  modelProfile?: ProviderModelProfile;
  chatReasoningPath?: readonly string[];
  textInputControls?: DeclarativeProviderConfig["text_input_controls"];
  requestRules?: ReturnType<typeof compileProviderRequestRules>;
  tokenCount?: DeclarativeProviderConfig["token_count"];
};

export function mergeOverridesForResolved(
  resolved: ResolvedProvider,
  upstreamModel: string,
  channelConfig?: ProviderAdapterOverrides,
  routeOverrides?: ProviderAdapterOverrides,
): MergedProviderOverrides {
  const base: DeclarativeProviderConfig =
    resolved.kind === "DECLARATIVE"
      ? resolved.config
      : {
          base_dialect: resolved.config.base_dialect,
          usage_dialect: resolved.config.usage_dialect,
          auth: resolved.config.auth,
          endpoints: {},
          ...(resolved.config.extra_headers
            ? { extra_headers: resolved.config.extra_headers }
            : {}),
          ...(resolved.config.error_diagnostics
            ? { error_diagnostics: resolved.config.error_diagnostics }
            : {}),
        };
  const merged: MergedProviderOverrides = mergeAdapterOverrides(
    base,
    channelConfig,
    routeOverrides,
    resolved.kind === "DECLARATIVE",
  );
  if (merged.binary_response && !isCompatibleBinaryResponse(merged.binary_response))
    throw new ModelError(502, "invalid_provider_config", "Incompatible binary response settings");
  const modelProfile = resolveModelProfile(resolved, upstreamModel, channelConfig, routeOverrides);
  if (modelProfile !== undefined) merged.modelProfile = modelProfile;
  if (resolved.kind === "DECLARATIVE") {
    merged.textInputControls =
      routeOverrides?.text_input_controls ??
      channelConfig?.text_input_controls ??
      base.text_input_controls;
    const rules = [
      ...(base.request_rules ?? []),
      ...(channelConfig?.request_rules ?? []),
      ...(routeOverrides?.request_rules ?? []),
    ];
    if (rules.length) merged.requestRules = compileProviderRequestRules(rules, base.auth);
    if (base.token_count || channelConfig?.token_count || routeOverrides?.token_count)
      merged.tokenCount = {
        ...base.token_count,
        ...channelConfig?.token_count,
        ...routeOverrides?.token_count,
      };
  }
  if (base.reasoning_field !== undefined) {
    merged.chatReasoningPath = assertSafeFieldPath(base.reasoning_field);
    if (merged.chatReasoningPath.length === 1 && !isChatReasoningField(base.reasoning_field))
      throw new ModelError(
        502,
        "invalid_provider_config",
        "Reasoning field conflicts with a Chat message field",
      );
  }
  return merged;
}
