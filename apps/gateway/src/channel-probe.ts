import type { Operation } from "@gateway/kernel";
import type { ChannelRecord } from "@gateway/ledger";
import {
  isConversationalOperation,
  mergeOverridesForResolved,
  prepareProviderPayload,
  providerProbeSample,
  renderEndpointUrl,
  resolveProviderPlugin,
  sanitizeProviderHeaders,
  upstreamProtocolFor,
  type ResolvedProvider,
} from "@gateway/plugin-engine";
import { applyAuthToRequest, VertexTokens } from "@gateway/runtime";
import type { InternalApiDeps } from "./internal-route-types.ts";

const probeExcerptLength = 500;
const probeExcerptByteLimit = probeExcerptLength * 4 + 3;

type ChannelProbeDeps = {
  config: Pick<InternalApiDeps["config"], "allowPrivateUpstreams" | "privateUpstreamCidrs">;
  snapshot: Pick<InternalApiDeps["snapshot"], "isLoaded" | "get" | "load" | "decryptChannelSecret">;
  transport?: Pick<NonNullable<InternalApiDeps["transport"]>, "fetch">;
  vertexTokens?: InternalApiDeps["vertexTokens"];
};

type PreparedProbe = {
  method: "GET" | "POST";
  url: URL;
  headers: Headers;
  auth: ResolvedProvider["config"]["auth"];
  payload?: string;
};

function prepareProbe(
  channel: ChannelRecord,
  resolved: ResolvedProvider,
  upstreamModel: string | undefined,
  requestedOperation: Operation | undefined,
): PreparedProbe {
  const merged = mergeOverridesForResolved(resolved, upstreamModel ?? "", channel.adapter_config);
  const headers = new Headers(sanitizeProviderHeaders(merged.extra_headers));
  const auth = resolved.config.auth;
  if (upstreamModel && resolved.kind === "DECLARATIVE") {
    const operation =
      requestedOperation ?? upstreamProtocolFor(resolved, "chat", upstreamModel) ?? "chat";
    if (
      isConversationalOperation(operation) &&
      (resolved.config.endpoints[operation] ||
        resolved.config.endpoints.default ||
        merged.path_override)
    ) {
      const upstreamProtocol = upstreamProtocolFor(
        resolved,
        operation,
        upstreamModel,
        false,
        merged.path_override,
        merged.query_params,
        merged.upstream_protocol,
      );
      if (upstreamProtocol) {
        const { payload } = prepareProviderPayload({
          resolved,
          merged,
          operation,
          upstreamProtocol,
          upstreamModel,
          isStream: false,
          ...providerProbeSample(operation, upstreamModel),
        });
        const url = renderEndpointUrl({
          baseUrl: channel.base_url,
          config: resolved.config,
          operation,
          upstreamModel,
          isStream: false,
          ...(merged.path_override ? { pathOverride: merged.path_override } : {}),
          extraQuery: merged.query_params,
        });
        headers.set("content-type", "application/json");
        return { method: "POST", url, headers, auth, payload: JSON.stringify(payload) };
      }
    }
  }
  const baseUrl = new URL(channel.base_url);
  if (
    baseUrl.origin === "https://api.deepseek.com" &&
    baseUrl.pathname.replace(/\/+$/, "") === "/anthropic"
  ) {
    return {
      method: "GET",
      url: new URL("/models", baseUrl),
      headers,
      auth:
        auth.scheme === "header" && auth.header_name.toLowerCase() === "x-api-key"
          ? { scheme: "bearer" }
          : auth,
    };
  }
  return {
    method: "GET",
    url: new URL(`${channel.base_url.replace(/\/+$/, "")}/v1/models`),
    headers,
    auth,
  };
}

async function readProbeExcerpt(body: ReadableStream<Uint8Array> | null, signal: AbortSignal) {
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    let remainingBytes = probeExcerptByteLimit;
    let excerpt = "";
    while (remainingBytes > 0 && excerpt.length < probeExcerptLength) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        excerpt += decoder.decode();
        break;
      }
      const fragment = value.subarray(0, remainingBytes);
      remainingBytes -= fragment.byteLength;
      excerpt += decoder.decode(fragment, { stream: true });
    }
    return excerpt.slice(0, probeExcerptLength);
  } catch {
    return "";
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function probeChannelConnectivity(
  deps: ChannelProbeDeps,
  channelId: string,
  body: {
    upstream_model?: string | undefined;
    operation?: Operation | undefined;
    timeout_ms: number;
  },
) {
  const snap = deps.snapshot.isLoaded() ? deps.snapshot.get() : await deps.snapshot.load();
  const channel = snap.channels.get(channelId);
  if (!channel) {
    return {
      status: 404 as const,
      body: { error: { code: "not_found", message: "Channel not found" } },
    };
  }
  const resolved = resolveProviderPlugin(channel.kind, channel.provider_plugin_id, snap);
  if (!resolved) {
    return {
      status: 400 as const,
      body: { error: { code: "unknown_provider", message: `Unknown provider: ${channel.kind}` } },
    };
  }
  const secret = deps.snapshot.decryptChannelSecret(channel);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), body.timeout_ms);
  const vertexTokens = deps.vertexTokens ?? new VertexTokens((url, init) => fetch(url, init));
  const started = performance.now();
  let probe: PreparedProbe | undefined;
  try {
    probe = prepareProbe(channel, resolved, body.upstream_model, body.operation);
    const { method, url, headers, auth, payload } = probe;
    const bodyBytes = payload ? new TextEncoder().encode(payload) : new Uint8Array();
    await applyAuthToRequest({
      auth,
      secret,
      url,
      headers,
      method,
      body: bodyBytes,
      vertexTokens,
      signal: ac.signal,
    });
    const resp = deps.transport
      ? await deps.transport.fetch(
          url,
          {
            method,
            headers,
            ...(payload ? { body: payload } : {}),
            signal: ac.signal,
          },
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        )
      : await fetch(url, {
          method,
          headers,
          ...(payload ? { body: payload } : {}),
          signal: ac.signal,
        });
    const latencyMs = Math.round(performance.now() - started);
    const text = await readProbeExcerpt(resp.body, ac.signal);
    const reachable = resp.status < 500 && resp.status !== 401 && resp.status !== 403;
    return {
      status: 200 as const,
      body: {
        ok: resp.ok,
        reachable,
        http_status: resp.status,
        latency_ms: latencyMs,
        probe_method: method,
        probe_path: url.pathname,
        response_excerpt: text,
      },
    };
  } catch (err) {
    return {
      status: 200 as const,
      body: {
        ok: false,
        reachable: false,
        http_status: null,
        latency_ms: Math.round(performance.now() - started),
        ...(probe ? { probe_method: probe.method, probe_path: probe.url.pathname } : {}),
        error: err instanceof Error ? err.message : String(err),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
