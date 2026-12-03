import type { Operation } from "@gateway/kernel";
import { resolveProviderPlugin } from "@gateway/plugin-engine";
import { applyAuthToRequest, VertexTokens } from "@gateway/runtime";
import type { InternalApiDeps } from "./internal-route-types.ts";

export async function probeChannelConnectivity(
  deps: InternalApiDeps,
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
  const base = channel.base_url.replace(/\/+$/, "");
  const hasModel = Boolean(body.upstream_model);
  const op: Operation =
    body.operation ?? (resolved.config.base_dialect === "anthropic_messages" ? "messages" : "chat");
  let probeUrl: URL;
  let method: "GET" | "POST" = "GET";
  let payloadStr = "";
  if (hasModel) {
    method = "POST";
    const path =
      resolved.kind === "DECLARATIVE"
        ? (resolved.config.endpoints[op]?.path ??
          resolved.config.endpoints.default?.path ??
          (op === "messages" ? "/v1/messages" : "/v1/chat/completions"))
        : op === "messages"
          ? "/v1/messages"
          : "/v1/chat/completions";
    probeUrl = new URL(
      `${base}${path
        .replaceAll("${model}", body.upstream_model!)
        .replaceAll("${encoded_model}", encodeURIComponent(body.upstream_model!))}`,
    );
    payloadStr = JSON.stringify({
      model: body.upstream_model,
      max_tokens: 8,
      messages: [{ role: "user", content: "ping" }],
    });
  } else {
    probeUrl = new URL(`${base}/v1/models`);
  }
  const headers = new Headers(resolved.config.extra_headers ?? {});
  if (method === "POST") headers.set("content-type", "application/json");
  const bodyBytes = payloadStr ? new TextEncoder().encode(payloadStr) : new Uint8Array();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), body.timeout_ms);
  const vertexTokens = deps.vertexTokens ?? new VertexTokens((url, init) => fetch(url, init));
  const started = performance.now();
  try {
    await applyAuthToRequest({
      auth: resolved.config.auth,
      secret,
      url: probeUrl,
      headers,
      method,
      body: bodyBytes,
      vertexTokens,
      signal: ac.signal,
    });
    const resp = deps.transport
      ? await deps.transport.fetch(
          probeUrl,
          {
            method,
            headers,
            ...(method === "POST" ? { body: payloadStr } : {}),
            signal: ac.signal,
          },
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        )
      : await fetch(probeUrl, {
          method,
          headers,
          ...(method === "POST" ? { body: payloadStr } : {}),
          signal: ac.signal,
        });
    const latencyMs = Math.round(performance.now() - started);
    const text = (await resp.text().catch(() => "")).slice(0, 500);
    const reachable = resp.status < 500 && resp.status !== 401 && resp.status !== 403;
    return {
      status: 200 as const,
      body: {
        ok: resp.ok || (!hasModel && (resp.status === 404 || resp.status === 405)),
        reachable,
        http_status: resp.status,
        latency_ms: latencyMs,
        probe_method: method,
        probe_path: probeUrl.pathname,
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
        probe_method: method,
        probe_path: probeUrl.pathname,
        error: err instanceof Error ? err.message : String(err),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
