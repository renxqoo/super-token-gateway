import { isConversationalOperation, type Operation } from "@gateway/ai/values";
import {
  classifyUpstreamErrorSubcode,
  evaluateErrorRules,
  parseProviderJson,
  planChannelProbe,
  type PreparedProbe,
} from "@gateway/ai";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import { VertexTokens } from "@gateway/runtime";
import { createChannelSigner } from "./inference/ai.ts";
import type { InternalApiDeps } from "./internal-route-types.ts";

const probeExcerptLength = 500;
const probeBodyLimitBytes = 256 * 1024;

type ChannelProbeDeps = {
  config: Pick<InternalApiDeps["config"], "allowPrivateUpstreams" | "privateUpstreamCidrs">;
  snapshot: Pick<InternalApiDeps["snapshot"], "isLoaded" | "get" | "load" | "decryptChannelSecret">;
  transport?: Pick<NonNullable<InternalApiDeps["transport"]>, "fetch">;
  vertexTokens?: InternalApiDeps["vertexTokens"];
  router?: Pick<InternalApiDeps["router"], "probeRecoveryVersion" | "markProbeRecovered">;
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

async function readProbeBody(body: ReadableStream<Uint8Array> | null, signal: AbortSignal) {
  if (!body) return { text: "", complete: true };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    let remaining = probeBodyLimitBytes;
    let text = "";
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return { text: text + decoder.decode(), complete: true };
      if (value.byteLength > remaining) {
        return { text: text + decoder.decode(value.subarray(0, remaining)), complete: false };
      }
      remaining -= value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (text.length >= probeExcerptLength && !/^[{[]/.test(text.trimStart())) {
        return { text, complete: false };
      }
    }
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
    verify_connection?: boolean | undefined;
  },
  signal?: AbortSignal,
) {
  const snap = deps.snapshot.isLoaded() ? deps.snapshot.get() : await deps.snapshot.load();
  const channel = snap.channels.get(channelId);
  if (!channel) {
    return {
      status: 404 as const,
      body: { error: { code: "not_found", message: "Channel not found" } },
    };
  }
  const resolved = resolvePinnedProviderPlugin(channel.adapter_version_id, snap);
  if (!resolved) {
    return {
      status: 400 as const,
      body: {
        error: {
          code: "unknown_provider",
          message: "Channel has no enabled bound provider adapter",
        },
      },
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
  let effectiveUpstreamModel = effectiveMode === "models" ? undefined : body.upstream_model;
  let effectiveOperation = body.operation;
  if (effectiveMode === "chat_minimal") {
    if (!effectiveUpstreamModel && typeof policyProbe?.upstream_model === "string") {
      effectiveUpstreamModel = policyProbe.upstream_model;
    }
    if (!effectiveUpstreamModel) {
      for (const routeList of snap.routesByModel.values()) {
        const match = routeList.find(
          (route) =>
            route.channel_id === channelId &&
            route.enabled &&
            (effectiveOperation
              ? route.operations.includes(effectiveOperation)
              : route.operations.some(isConversationalOperation)),
        );
        if (match) {
          effectiveUpstreamModel = match.upstream_model;
          effectiveOperation ??= match.operations.find(isConversationalOperation);
          break;
        }
      }
    }
  }
  const secret = deps.snapshot.decryptChannelSecret(channel);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), body.timeout_ms);
  const probeSignal = signal ? AbortSignal.any([ac.signal, signal]) : ac.signal;
  const vertexTokens = deps.vertexTokens ?? new VertexTokens((url, init) => fetch(url, init));
  const started = performance.now();
  const recoveryVersion = deps.router?.probeRecoveryVersion(channelId);
  let probe: PreparedProbe | undefined;
  try {
    probe = await planChannelProbe(
      channel,
      resolved,
      effectiveUpstreamModel,
      effectiveOperation,
      modelListOverride(channel.base_url, resolved.config.auth),
      probeSignal,
    );
    const { method, url, headers, auth, payload } = probe;
    if (effectiveMode === "chat_minimal" && method !== "POST") {
      return {
        status: 400 as const,
        body: {
          error: {
            code: "validation_error",
            message: "chat_minimal requires a compatible inference model",
          },
        },
      };
    }
    const bodyBytes = payload ? new TextEncoder().encode(payload) : new Uint8Array();
    await createChannelSigner(secret, vertexTokens).sign(
      auth,
      { method, url, headers, body: bodyBytes },
      probeSignal,
    );
    probeSignal.throwIfAborted();
    const resp = deps.transport
      ? await deps.transport.fetch(
          url,
          {
            method,
            headers,
            ...(payload ? { body: payload } : {}),
            signal: probeSignal,
          },
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        )
      : await fetch(url, {
          method,
          headers,
          ...(payload ? { body: payload } : {}),
          signal: probeSignal,
        });
    const latencyMs = Math.round(performance.now() - started);
    const { text, complete } = await readProbeBody(resp.body, probeSignal);
    probeSignal.throwIfAborted();
    const reachable = resp.status < 500 && resp.status !== 401 && resp.status !== 403;
    let parsedProbeBody: unknown;
    let classified = complete;
    if (classified && (resp.ok || /^[{[]/.test(text.trimStart()))) {
      try {
        parsedProbeBody = parseProviderJson(text);
        classified = parsedProbeBody !== null && typeof parsedProbeBody === "object";
      } catch {
        classified = false;
      }
    }
    const declaredError =
      parsedProbeBody !== null &&
      typeof parsedProbeBody === "object" &&
      "error" in parsedProbeBody &&
      parsedProbeBody.error !== null &&
      parsedProbeBody.error !== undefined;
    const probeSubcode = classifyUpstreamErrorSubcode(resp.status, parsedProbeBody);
    const providerRejection = evaluateErrorRules(resp.status, parsedProbeBody, probe.errorRules);
    const accepted = resp.ok && classified && !declaredError && !probeSubcode && !providerRejection;
    const invalidEvidence =
      accepted && body.verify_connection && !probe.confirmsService(parsedProbeBody);
    const recoverable = accepted && !invalidEvidence;
    let recovered = false;
    if (
      body.recover_on_success &&
      recoverable &&
      recoveryVersion !== undefined &&
      deps.router?.probeRecoveryVersion(channelId) === recoveryVersion &&
      deps.snapshot.get().channels.get(channelId)?.config_revision === channel.config_revision
    ) {
      deps.router.markProbeRecovered(channelId, 60_000);
      recovered = true;
    }
    deps.healthCollector?.recordEvent({
      channel_id: channelId,
      event_type: recoverable ? "PROBE_SUCCEEDED" : "PROBE_FAILED",
      severity: recoverable ? "info" : "warn",
      reason: recoverable
        ? "probe_reachable"
        : (probeSubcode ??
          providerRejection?.retry_kind ??
          (invalidEvidence ? "probe_invalid_service_response" : `probe_http_${resp.status}`)),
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
      recoverable,
      body: {
        ok: recoverable,
        config_revision: channel.config_revision,
        connection_revision: channel.connection_revision,
        reachable,
        recovered,
        http_status: resp.status,
        latency_ms: latencyMs,
        probe_method: method,
        probe_path: url.pathname,
        ...(invalidEvidence && { error: "The upstream response did not confirm this service" }),
        response_excerpt: text.slice(0, probeExcerptLength),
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
      recoverable: false,
      body: {
        ok: false,
        config_revision: channel.config_revision,
        connection_revision: channel.connection_revision,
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
