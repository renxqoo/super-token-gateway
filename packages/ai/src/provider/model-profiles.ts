import type { ProviderModelProfile, ProviderAdapterOverrides } from "./config.ts";
import type { ResolvedProvider } from "./resolved.ts";

export function resolveModelProfile(
  provider: ResolvedProvider,
  model: string,
  channel?: ProviderAdapterOverrides,
  route?: ProviderAdapterOverrides,
): ProviderModelProfile | undefined {
  const declared = provider.config.model_profiles;
  const exact =
    declared && model !== "*" && Object.hasOwn(declared, model) ? declared[model] : undefined;
  const fallback = declared?.["*"];
  const channelProfile = channel?.model_profile;
  const routeProfile = route?.model_profile;
  if (!fallback && !channelProfile && !routeProfile) {
    const profile = exact;
    return profile && Object.keys(profile).length > 0 ? profile : undefined;
  }
  const reasoning =
    routeProfile?.reasoning ?? channelProfile?.reasoning ?? exact?.reasoning ?? fallback?.reasoning;
  const profiles = [fallback, exact, channelProfile, routeProfile];
  const imageTokens = profiles.flatMap((profile) => profile?.input_image_tokens ?? []);
  const audioFormats = profiles.flatMap((profile) => profile?.input_audio_formats ?? []);
  const parameters = profiles
    .map((profile) => profile?.parameters)
    .filter((policy) => policy !== undefined);
  const aliases = profiles.flatMap((profile) => profile?.request_aliases ?? []);
  let reasoningByProtocol: ProviderModelProfile["reasoning_by_protocol"];
  for (const profile of profiles) {
    if (profile?.reasoning) reasoningByProtocol = undefined;
    if (profile?.reasoning_by_protocol)
      reasoningByProtocol = { ...reasoningByProtocol, ...profile.reasoning_by_protocol };
  }
  const conditional = profiles
    .map((profile) => profile?.conditional_parameters)
    .filter((rules) => rules !== undefined);
  if (
    !reasoning &&
    !reasoningByProtocol &&
    !aliases.length &&
    !imageTokens.length &&
    !audioFormats.length &&
    !parameters.length &&
    !conditional.length
  )
    return undefined;
  return {
    ...(reasoning ? { reasoning } : {}),
    ...(reasoningByProtocol && { reasoning_by_protocol: reasoningByProtocol }),
    ...(imageTokens.length ? { input_image_tokens: Object.assign({}, ...imageTokens) } : {}),
    ...(audioFormats.length ? { input_audio_formats: Object.assign({}, ...audioFormats) } : {}),
    ...(aliases.length ? { request_aliases: Object.assign({}, ...aliases) } : {}),
    ...(parameters.length ? { parameters: Object.assign({}, ...parameters) } : {}),
    ...(conditional.length ? { conditional_parameters: Object.assign({}, ...conditional) } : {}),
  };
}
