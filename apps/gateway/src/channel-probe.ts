import { isConversationalOperation, type Operation } from "@gateway/ai/values";
import {
  evaluateProbeResponse,
  planChannelProbe,
  planInferenceProbe,
  type PreparedProbe,
} from "@gateway/ai";
import type { RouteRecord } from "@gateway/ledger";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import { VertexTokens } from "@gateway/runtime";
import { routeBinding, providerHooks } from "./inference/provider-binding.ts";
import { createChannelSigner } from "./inference/ai.ts";
import type { InternalApiDeps } from "./internal-route-types.ts";

const probeExcerptLength = 500;
const probeBodyLimitBytes = 256 * 1024;

type ChannelProbeDeps = {
  config: Pick<
    InternalApiDeps["config"],
    "allowPrivateUpstreams" | "privateUpstreamCidrs" | "pluginSigningPublicKeyPem"
  >;
  snapshot: Pick<InternalApiDeps["snapshot"], "isLoaded" | "get" | "load" | "decryptChannelSecret">;
  transport?: Pick<NonNullable<InternalApiDeps["transport"]>, "fetch">;
  vertexTokens?: InternalApiDeps["vertexTokens"];
  router?: Pick<InternalApiDeps["router"], "probeRecoveryVersion" | "markProbeRecovered">;
  healthCollector?: InternalApiDeps["healthCollector"];
  wasmExecutor?: InternalApiDeps["wasmExecutor"];
};

async function readProbeBody(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  stream = false,
) {
  if (!body) return { bytes: new Uint8Array(), complete: true };
  const reader = body.getReader();
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const bytes = new Uint8Array(probeBodyLimitBytes);
    let length = 0;
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return { bytes: bytes.subarray(0, length), complete: true };
      const remaining = bytes.byteLength - length;
      bytes.set(value.subarray(0, remaining), length);
      if (value.byteLength > remaining) return { bytes, complete: false };
      const previous = length;
      length += value.byteLength;
      if (
        !stream &&
        previous < probeExcerptLength &&
        length >= probeExcerptLength &&
        !/^[{[]/.test(new TextDecoder().decode(bytes.subarray(0, length)).trimStart())
      )
        return { bytes: bytes.subarray(0, length), complete: false };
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
    execution_sample?: Record<string, unknown> | undefined;
    execution_stream?: boolean | undefined;
  },
  signal?: AbortSignal,
  route?: RouteRecord,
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
    const binding = route ? routeBinding(snap, channel, route) : undefined;
    if (route && (!binding || !effectiveOperation))
      throw new Error("The configured route cannot be probed");
    probe =
      binding && effectiveOperation
        ? await planInferenceProbe(binding, effectiveOperation, probeSignal, {
            sample: body.execution_sample,
            stream: body.execution_stream,
            wasmHooks: providerHooks(resolved, {
              executor: deps.wasmExecutor ?? null,
              ...(deps.config.pluginSigningPublicKeyPem
                ? { signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem }
                : {}),
            }),
          })
        : await planChannelProbe(
            channel,
            resolved,
            effectiveUpstreamModel,
            effectiveOperation,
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
    const bodyBytes =
      typeof payload === "string"
        ? new TextEncoder().encode(payload)
        : (payload ?? new Uint8Array());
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
            ...(payload ? { body: payload as BodyInit } : {}),
            signal: probeSignal,
          },
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        )
      : await fetch(url, {
          method,
          headers,
          ...(payload ? { body: payload as BodyInit } : {}),
          signal: probeSignal,
        });
    const latencyMs = Math.round(performance.now() - started);
    const contentType = resp.headers.get("content-type") ?? "";
    const { bytes, complete } = await readProbeBody(
      resp.body,
      probeSignal,
      Boolean(probe.confirmsStream || probe.confirmsAudio),
    );
    const reachable = resp.status < 500 && resp.status !== 401 && resp.status !== 403;
    const evaluation = await evaluateProbeResponse(probe, {
      status: resp.status,
      ok: resp.ok,
      contentType,
      headers: resp.headers,
      bytes,
      complete,
      verifyConnection: body.verify_connection,
      excerptLength: probeExcerptLength,
      signal: probeSignal,
    });
    const { recoverable, invalidEvidence, failureReason, responseExcerpt } = evaluation;
    let recovered = false;
    if (
      body.recover_on_success &&
      method === "POST" &&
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
        ? method === "POST"
          ? "probe_execution_verified"
          : "probe_reachable"
        : (failureReason ?? `probe_http_${resp.status}`),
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
        ...(responseExcerpt !== undefined ? { response_excerpt: responseExcerpt } : {}),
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
