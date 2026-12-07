import { isConversationalOperation } from "./values/vocabulary.ts";
import type { Operation } from "./values/vocabulary.ts";
import type { ProviderAdapterOverrides } from "./provider/config.ts";
import { providerProbeSample } from "./provider/request.ts";
import type { ResolvedProvider } from "./provider/resolved.ts";
import { compileProviderBinding, plannedProtocol } from "./binding.ts";
import { prepareUpstreamRequest } from "./plan.ts";
import type { RequestSigner } from "./signer.ts";

export type PreparedProbe = {
  method: "GET" | "POST";
  url: URL;
  headers: Headers;
  auth: ResolvedProvider["config"]["auth"];
  payload?: string;
};

const unsignedProbe: RequestSigner = {
  staticHeader: () => null,
  async sign() {},
};

export async function planChannelProbe(
  channel: { base_url: string; adapter_config: ProviderAdapterOverrides | undefined },
  resolved: ResolvedProvider,
  upstreamModel: string | undefined,
  requestedOperation: Operation | undefined,
  modelListOverride?: { url: URL; auth: PreparedProbe["auth"] },
  signal = new AbortController().signal,
  outputBound?: number,
): Promise<PreparedProbe> {
  const binding = compileProviderBinding(resolved, {
    baseUrl: channel.base_url,
    upstreamModel: upstreamModel ?? "",
    channelAdapterConfig: channel.adapter_config,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  const auth = resolved.config.auth;
  if (upstreamModel && resolved.kind === "DECLARATIVE") {
    const operation = requestedOperation ?? plannedProtocol(binding, "chat", false) ?? "chat";
    if (
      isConversationalOperation(operation) &&
      (resolved.config.endpoints[operation] ||
        resolved.config.endpoints.default ||
        binding.overrides.path_override) &&
      plannedProtocol(binding, operation, false)
    ) {
      const { url, headers, body } = await prepareUpstreamRequest({
        binding,
        signer: unsignedProbe,
        operation,
        isStream: false,
        signal,
        ...providerProbeSample(operation, upstreamModel, outputBound),
      });
      return {
        method: "POST",
        url,
        headers: new Headers(headers),
        auth,
        payload: typeof body === "string" ? body : new TextDecoder().decode(body),
      };
    }
  }
  const headers = new Headers(Object.fromEntries(binding.extraHeaderEntries));
  if (modelListOverride) return { method: "GET", headers, ...modelListOverride };
  return {
    method: "GET",
    url: new URL(`${channel.base_url.replace(/\/+$/, "")}/v1/models`),
    headers,
    auth,
  };
}
