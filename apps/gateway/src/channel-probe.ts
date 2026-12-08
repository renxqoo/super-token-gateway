import { channelHealthProbeConfigSchema } from "@gateway/contracts";
import type { ChannelHealthSnapshot, ProbeRecoveryScope } from "@gateway/runtime";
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

export type ChannelProbeDeps = {
  config: Pick<InternalApiDeps["config"], "allowPrivateUpstreams" | "privateUpstreamCidrs">;
  snapshot: Pick<InternalApiDeps["snapshot"], "isLoaded" | "get" | "load" | "decryptChannelSecret">;
  transport?: Pick<NonNullable<InternalApiDeps["transport"]>, "fetch">;
  vertexTokens?: InternalApiDeps["vertexTokens"];
  router?: Pick<
    InternalApiDeps["router"],
    "snapshotChannelById" | "markProbeRecovered" | "watchProbeRecovery"
  >;
  healthCollector?: InternalApiDeps["healthCollector"];
};

export function channelHealthProbePolicy(routingPolicy: Record<string, unknown> | undefined) {
  const config = channelHealthProbeConfigSchema.safeParse(routingPolicy?.health_probe);
  return config.success ? config.data : undefined;
}

export function needsChannelRecovery(
  health: ChannelHealthSnapshot,
  scope: ProbeRecoveryScope,
): boolean {
  const authQuarantined = health.active_tracks.some(({ track }) => track === "auth_quarantine");
  if (scope === "credentials") return authQuarantined;
  return (
    authQuarantined ||
    health.state === "OPEN" ||
    health.state === "HALF_OPEN" ||
    health.active_tracks.some(({ track }) => track === "quota_quarantine")
  );
}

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
  options?: { signal: AbortSignal; onRecoverable: () => boolean },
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
  const policyProbe = channelHealthProbePolicy(channel.routing_policy);
  const effectiveMode = body.mode ?? policyProbe?.mode;
  let effectiveUpstreamModel = effectiveMode === "models" ? undefined : body.upstream_model;
  let effectiveOperation = body.operation;
  if (effectiveMode === "chat_minimal") {
    effectiveUpstreamModel ??= policyProbe?.upstream_model;
    if (!effectiveUpstreamModel) {
      const targetOp = effectiveOperation ?? "chat";
      let fallbackModel: string | undefined;
      for (const routeList of snap.routesByModel.values()) {
        for (const r of routeList) {
          if (r.channel_id !== channelId || !r.enabled) continue;
          if (r.operations.includes(targetOp)) {
            effectiveUpstreamModel = r.upstream_model;
            break;
          }
          fallbackModel ??= r.upstream_model;
        }
        if (effectiveUpstreamModel) break;
      }
      effectiveUpstreamModel ??= fallbackModel;
    }
  }
  const recoveryIsCurrent =
    body.recover_on_success || options ? deps.router?.watchProbeRecovery(channelId) : undefined;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), body.timeout_ms);
  const signal = options ? AbortSignal.any([timeout.signal, options.signal]) : timeout.signal;
  const vertexTokens = deps.vertexTokens ?? new VertexTokens((url, init) => fetch(url, init));
  const started = performance.now();
  let probe: PreparedProbe | undefined;
  try {
    const secret = deps.snapshot.decryptChannelSecret(channel);
    probe = await planChannelProbe(
      channel,
      resolved,
      effectiveUpstreamModel,
      effectiveOperation,
      modelListOverride(channel.base_url, resolved.config.auth),
      signal,
      effectiveMode === "chat_minimal" ? 1 : undefined,
    );
    const { method, url, headers, auth, payload } = probe;
    const bodyBytes = payload ? new TextEncoder().encode(payload) : new Uint8Array();
    await createChannelSigner(secret, vertexTokens).sign(
      auth,
      { method, url, headers, body: bodyBytes },
      signal,
    );
    const resp = deps.transport
      ? await deps.transport.fetch(
          url,
          {
            method,
            headers,
            ...(payload ? { body: payload } : {}),
            signal: signal,
          },
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        )
      : await fetch(url, {
          method,
          headers,
          ...(payload ? { body: payload } : {}),
          signal: signal,
        });
    const latencyMs = Math.round(performance.now() - started);
    const text = await readProbeExcerpt(resp.body, signal);
    signal.throwIfAborted();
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
    const hasLogicalError =
      parsedProbeBody !== null &&
      typeof parsedProbeBody === "object" &&
      !Array.isArray(parsedProbeBody) &&
      (Boolean((parsedProbeBody as Record<string, unknown>).error) ||
        (parsedProbeBody as Record<string, unknown>).type === "error");
    const recoverable = resp.ok && probeSubcode === null && !hasLogicalError;
    const scope: ProbeRecoveryScope = payload ? "inference" : "credentials";
    let recovered = false;
    if (recoverable && deps.router && recoveryIsCurrent?.()) {
      const current = deps.router.snapshotChannelById(channelId);
      if (
        current &&
        needsChannelRecovery(current, scope) &&
        (options ? options.onRecoverable() : body.recover_on_success)
      ) {
        deps.router.markProbeRecovered(channelId, scope);
        recovered = true;
      }
    }
    deps.healthCollector?.recordEvent({
      channel_id: channelId,
      event_type: recoverable ? "PROBE_SUCCEEDED" : "PROBE_FAILED",
      severity: recoverable ? "info" : "warn",
      reason: recoverable
        ? "probe_reachable"
        : (probeSubcode ?? (hasLogicalError ? "probe_logical_error" : `probe_http_${resp.status}`)),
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
        ok: recoverable,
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
