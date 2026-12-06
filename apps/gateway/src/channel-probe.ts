import type { Operation } from "@gateway/ai/values";
import {
  classifyUpstreamErrorSubcode,
  parseProviderJson,
  planChannelProbe,
  type PreparedProbe,
} from "@gateway/ai";
import { resolveProviderPlugin } from "@gateway/plugin-engine";
import { VertexTokens } from "@gateway/runtime";
import { createChannelSigner } from "./inference/ai.ts";
import type { InternalApiDeps } from "./internal-route-types.ts";

const probeExcerptLength = 500;
const probeExcerptByteLimit = probeExcerptLength * 4 + 3;

type ChannelProbeDeps = {
  config: Pick<InternalApiDeps["config"], "allowPrivateUpstreams" | "privateUpstreamCidrs">;
  snapshot: Pick<InternalApiDeps["snapshot"], "isLoaded" | "get" | "load" | "decryptChannelSecret">;
  transport?: Pick<NonNullable<InternalApiDeps["transport"]>, "fetch">;
  vertexTokens?: InternalApiDeps["vertexTokens"];
  router?: Pick<InternalApiDeps["router"], "snapshotChannelById" | "markProbeRecovered">;
  healthCollector?: InternalApiDeps["healthCollector"];
};

function modelListOverride(baseUrl: string, auth: PreparedProbe["auth"]) {
  const base = new URL(baseUrl);
  if (
    base.origin !== "https://api.deepseek.com" ||
    base.pathname.replace(/\/+$/, "") !== "/anthropic"
  )
    return undefined;
  return {
    url: new URL("/models", base),
    auth:
      auth.scheme === "header" && auth.header_name.toLowerCase() === "x-api-key"
        ? { scheme: "bearer" as const }
        : auth,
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
    mode?: "models" | "chat_minimal" | undefined;
    upstream_model?: string | undefined;
    operation?: Operation | undefined;
    timeout_ms: number;
    recover_on_success?: boolean | undefined;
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
  const policyProbe =
    channel.routing_policy?.health_probe &&
    typeof channel.routing_policy.health_probe === "object" &&
    !Array.isArray(channel.routing_policy.health_probe)
      ? (channel.routing_policy.health_probe as Record<string, unknown>)
      : undefined;
  const effectiveMode =
    body.mode ??
    (policyProbe?.mode === "chat_minimal" || policyProbe?.mode === "models"
      ? policyProbe.mode
      : undefined);
  let effectiveUpstreamModel = body.upstream_model;
  let effectiveOperation = body.operation;
  if (effectiveMode === "chat_minimal") {
    effectiveOperation ??= "chat";
    if (!effectiveUpstreamModel && typeof policyProbe?.upstream_model === "string") {
      effectiveUpstreamModel = policyProbe.upstream_model;
    }
    if (!effectiveUpstreamModel) {
      for (const routeList of snap.routesByModel.values()) {
        const match = routeList.find((r) => r.channel_id === channelId && r.enabled);
        if (match) {
          effectiveUpstreamModel = match.upstream_model;
          break;
        }
      }
    }
  }
  const secret = deps.snapshot.decryptChannelSecret(channel);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), body.timeout_ms);
  const vertexTokens = deps.vertexTokens ?? new VertexTokens((url, init) => fetch(url, init));
  const started = performance.now();
  let probe: PreparedProbe | undefined;
  try {
    probe = await planChannelProbe(
      channel,
      resolved,
      effectiveUpstreamModel,
      effectiveOperation,
      modelListOverride(channel.base_url, resolved.config.auth),
      ac.signal,
    );
    const { method, url, headers, auth, payload } = probe;
    const bodyBytes = payload ? new TextEncoder().encode(payload) : new Uint8Array();
    await createChannelSigner(secret, vertexTokens).sign(
      auth,
      { method, url, headers, body: bodyBytes },
      ac.signal,
    );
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
    let parsedProbeBody: unknown;
    if (text.trimStart().startsWith("{")) {
      try {
        parsedProbeBody = parseProviderJson(text);
      } catch {
        parsedProbeBody = undefined;
      }
    }
    const probeSubcode = classifyUpstreamErrorSubcode(resp.status, parsedProbeBody);
    const recoverable =
      reachable && resp.status !== 402 && resp.status !== 429 && probeSubcode === null;
    let recovered = false;
    if (body.recover_on_success && recoverable && deps.router) {
      const current = deps.router.snapshotChannelById(channelId);
      if (
        current &&
        (current.state === "OPEN" ||
          current.state === "HALF_OPEN" ||
          current.cooldown_reason === "auth_quarantine" ||
          current.cooldown_reason === "quota_quarantine")
      ) {
        deps.router.markProbeRecovered(channelId, 60_000);
        recovered = true;
      }
    }
    deps.healthCollector?.recordEvent({
      channel_id: channelId,
      event_type: recoverable ? "PROBE_SUCCEEDED" : "PROBE_FAILED",
      severity: recoverable ? "info" : "warn",
      reason: recoverable ? "probe_reachable" : (probeSubcode ?? `probe_http_${resp.status}`),
      detail: {
        http_status: resp.status,
        latency_ms: latencyMs,
        probe_method: method,
        probe_path: url.pathname,
        recovered,
      },
    });
    return {
      status: 200 as const,
      body: {
        ok: resp.ok,
        reachable,
        recovered,
        http_status: resp.status,
        latency_ms: latencyMs,
        probe_method: method,
        probe_path: url.pathname,
        response_excerpt: text,
      },
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const message = err instanceof Error ? err.message : String(err);
    deps.healthCollector?.recordEvent({
      channel_id: channelId,
      event_type: "PROBE_FAILED",
      severity: "warn",
      reason: "probe_exception",
      detail: {
        latency_ms: latencyMs,
        error: message,
        ...(probe ? { probe_method: probe.method, probe_path: probe.url.pathname } : {}),
      },
    });
    return {
      status: 200 as const,
      body: {
        ok: false,
        reachable: false,
        recovered: false,
        http_status: null,
        latency_ms: latencyMs,
        ...(probe ? { probe_method: probe.method, probe_path: probe.url.pathname } : {}),
        error: message,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
