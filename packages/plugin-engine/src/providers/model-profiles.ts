import type { ProviderModelProfile } from "@gateway/kernel";
import type { AdapterOverrides } from "@gateway/ledger";
import type { ResolvedProvider } from "./executor.ts";

export function resolveModelProfile(
  provider: ResolvedProvider,
  model: string,
  channel?: AdapterOverrides,
  route?: AdapterOverrides,
): ProviderModelProfile | undefined {
  const declared = provider.config.model_profiles;
  const exact =
    declared && model !== "*" && Object.hasOwn(declared, model) ? declared[model] : undefined;
  const fallback = declared?.["*"];
  const channelProfile = channel?.model_profile;
  const routeProfile = route?.model_profile;
  if (!fallback && !channelProfile && !routeProfile) {
    const profile = exact;
    return profile?.reasoning || profile?.parameters || profile?.conditional_parameters
      ? profile
      : undefined;
  }
  const reasoning =
    routeProfile?.reasoning ?? channelProfile?.reasoning ?? exact?.reasoning ?? fallback?.reasoning;
  const profiles = [fallback, exact, channelProfile, routeProfile];
  const parameters = profiles
    .map((profile) => profile?.parameters)
    .filter((policy) => policy !== undefined);
  const conditional = profiles
    .map((profile) => profile?.conditional_parameters)
    .filter((rules) => rules !== undefined);
  if (!reasoning && parameters.length === 0 && conditional.length === 0) return undefined;
  return {
    ...(reasoning ? { reasoning } : {}),
    ...(parameters.length ? { parameters: Object.assign({}, ...parameters) } : {}),
    ...(conditional.length ? { conditional_parameters: Object.assign({}, ...conditional) } : {}),
  };
}
