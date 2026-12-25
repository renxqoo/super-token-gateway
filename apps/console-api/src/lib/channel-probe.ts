import type { AuthSchemeConfig } from "@gateway/ai/values";
import {
  GatewayError,
  geminiModelRoutePrefixes,
  publicInferencePaths,
  readBounded,
  UpstreamPreDispatchError,
} from "@gateway/contracts";
import {
  resolveChannelProvider,
  testChannelConnection,
  type ChannelConnectionTestResult,
} from "@gateway/providers";
import { decryptWithKeyring, safeFetch, type VertexTokens } from "@gateway/runtime";
import type { SQL } from "bun";
import type { ConsoleDeps } from "../deps.ts";
import { parseJsonField } from "../http.ts";
import { applyConsoleUpstreamAuth, redactUrlSecrets } from "./upstream-auth.ts";

export type ChannelMetaRow = {
  id: string;
  name: string;
  provider_preset: string;
  base_url: string;
  routing_policy: Record<string, unknown> | string;
  enabled: boolean;
  auto_disabled_reason: string | null;
};

type ChannelKeySecretRow = {
  id: string;
  encrypted_secret: string;
  enabled: boolean;
};

const utf8Decoder = new TextDecoder();

export function sanitizeProbeErrorMessage(
  message: string,
  url: URL | string,
  auth?: AuthSchemeConfig | undefined,
  secret?: string | undefined,
): string {
  let redacted = redactUrlSecrets(message, url, auth);
  if (secret && secret.length >= 4) {
    redacted = redacted.replaceAll(secret, "[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 4) {
      redacted = redacted.replaceAll(encoded, "[REDACTED]");
    }
  }
  return redacted.slice(0, 1000);
}

export function joinChatProbeUrl(baseUrl: string, relPath: string): URL {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new UpstreamPreDispatchError("unsafe_upstream", "Invalid upstream URL");
  }
  const normalizedBase = base.pathname.replace(/\/+$/, "");
  const normalizedRel = relPath.startsWith("/") ? relPath : `/${relPath}`;
  if (normalizedBase && normalizedRel.startsWith(`${normalizedBase}/`)) {
    return new URL(normalizedRel, base.origin);
  }
  return new URL(`${normalizedBase}${normalizedRel}`, base.origin);
}

export async function runMinimalChatProbe(input: {
  readonly providerPreset: string;
  readonly baseUrl: string;
  readonly routingPolicy: Record<string, unknown>;
  readonly secret: string;
  readonly upstreamModel: string;
  readonly vertexTokens: VertexTokens;
  readonly allowPrivateUpstream: boolean;
  readonly privateUpstreamCidrs: readonly string[];
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<ChannelConnectionTestResult> {
  const testedAt = new Date().toISOString();
  const resolved = resolveChannelProvider(input.providerPreset, {
    base_url: input.baseUrl,
    routing_policy: input.routingPolicy,
  });
  if (!resolved) {
    return {
      ok: false,
      http_status: null,
      latency_ms: 0,
      error_code: "unsupported_probe_provider",
      error_message: `Unknown provider preset: ${input.providerPreset}`,
      models_count: null,
      tested_at: testedAt,
    };
  }

  const config = resolved.provider.config;
  const rawPath =
    config.base_dialect === "anthropic_messages"
      ? (config.endpoints.messages?.path ??
        config.endpoints.chat?.path ??
        config.endpoints.default?.path ??
        publicInferencePaths.messages)
      : config.base_dialect === "openai_responses"
        ? (config.endpoints.responses?.path ??
          config.endpoints.chat?.path ??
          config.endpoints.default?.path ??
          publicInferencePaths.responses)
        : config.base_dialect === "gemini"
          ? (config.endpoints.gemini?.path ??
            config.endpoints.default?.path ??
            `${geminiModelRoutePrefixes[0]}${encodeURIComponent(input.upstreamModel)}:generateContent`)
          : (config.endpoints.chat?.path ??
            config.endpoints.default?.path ??
            publicInferencePaths.chat);
  const encodedModel = encodeURIComponent(input.upstreamModel);
  const relPath = rawPath
    .replaceAll("${encoded_model}", encodedModel)
    .replaceAll("${model}", encodedModel);
  const url = joinChatProbeUrl(resolved.baseUrl, relPath);

  const payload =
    config.base_dialect === "gemini"
      ? { contents: [{ role: "user", parts: [{ text: "ping" }] }] }
      : config.base_dialect === "openai_responses"
        ? { model: input.upstreamModel, max_output_tokens: 1, input: "ping" }
        : {
            model: input.upstreamModel,
            max_tokens: 1,
            messages: [{ role: "user", content: "ping" }],
          };
  const bodyText = JSON.stringify(payload);
  const headers = new Headers({
    accept: "application/json",
    "content-type": "application/json",
    ...config.extra_headers,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("probe_timeout")), 10_000);
  timer.unref?.();
  const startedAt = performance.now();

  try {
    try {
      await applyConsoleUpstreamAuth({
        url,
        headers,
        method: "POST",
        body: bodyText,
        auth: config.auth,
        secret: input.secret,
        vertexTokens: input.vertexTokens,
        signal: controller.signal,
      });
    } catch (authError) {
      const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
      const rawMsg = authError instanceof Error ? authError.message : String(authError);
      return {
        ok: false,
        http_status: null,
        latency_ms: latencyMs,
        error_code:
          authError instanceof UpstreamPreDispatchError ? authError.code : "unsupported_probe_auth",
        error_message: sanitizeProbeErrorMessage(rawMsg, url, config.auth, input.secret),
        models_count: null,
        tested_at: testedAt,
      };
    }

    const send = input.fetchImpl;
    const response = await safeFetch(
      url,
      {
        method: "POST",
        headers,
        body: bodyText,
        signal: controller.signal,
      },
      input.allowPrivateUpstream,
      input.privateUpstreamCidrs,
      send ? (targetUrl, init) => send(targetUrl, init) : fetch,
    );
    const bytes = await readBounded(response.body, 1024 * 1024, controller.signal).catch(
      () => new Uint8Array(0),
    );
    const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
    const text = bytes.byteLength > 0 ? utf8Decoder.decode(bytes) : "";
    let parsed: Record<string, unknown> | null = null;
    try {
      const raw = text.trim() ? (JSON.parse(text) as unknown) : null;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
    const errRec =
      parsed?.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
        ? (parsed.error as Record<string, unknown>)
        : null;
    if (response.status >= 200 && response.status < 300 && !errRec) {
      return {
        ok: true,
        http_status: response.status,
        latency_ms: latencyMs,
        error_code: null,
        error_message: null,
        models_count: null,
        tested_at: testedAt,
      };
    }
    const errMsg =
      (typeof errRec?.message === "string" && errRec.message.trim()) ||
      (typeof parsed?.message === "string" && parsed.message.trim()) ||
      text.trim().slice(0, 1000) ||
      `Upstream returned HTTP ${response.status}`;
    return {
      ok: false,
      http_status: response.status,
      latency_ms: latencyMs,
      error_code: `upstream_http_${response.status}`,
      error_message: sanitizeProbeErrorMessage(errMsg, url, config.auth, input.secret),
      models_count: null,
      tested_at: testedAt,
    };
  } catch (error) {
    if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
      throw error;
    }
    const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
    const code =
      error instanceof UpstreamPreDispatchError
        ? error.code
        : controller.signal.aborted
          ? "probe_timeout"
          : "probe_network_error";
    const rawMsg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      http_status: null,
      latency_ms: latencyMs,
      error_code: code,
      error_message: sanitizeProbeErrorMessage(rawMsg, url, config.auth, input.secret),
      models_count: null,
      tested_at: testedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function loadChannelAndSecret(
  db: SQL,
  deps: ConsoleDeps,
  channelId: string,
  options: {
    readonly channelKeyId?: string | undefined;
    readonly explicitSecret?: string | undefined;
    readonly allowMissingKey?: boolean | undefined;
  } = {},
): Promise<{
  readonly channel: ChannelMetaRow;
  readonly routingPolicy: Record<string, unknown>;
  readonly secret: string;
  readonly keyId: string | null;
}> {
  const [channel] = await db<ChannelMetaRow[]>`
    SELECT id, name, provider_preset, base_url, routing_policy, enabled, auto_disabled_reason
    FROM public.channels
    WHERE id = ${channelId}::uuid
  `;
  if (!channel) {
    throw new GatewayError(404, "channel_not_found", "Channel not found");
  }
  const routingPolicy = parseJsonField<Record<string, unknown>>(channel.routing_policy, {});

  if (options.explicitSecret !== undefined) {
    return { channel, routingPolicy, secret: options.explicitSecret, keyId: null };
  }

  let keyRow: ChannelKeySecretRow | undefined;
  if (options.channelKeyId) {
    const [found] = await db<ChannelKeySecretRow[]>`
      SELECT id, encrypted_secret, enabled
      FROM public.channel_keys
      WHERE id = ${options.channelKeyId}::uuid AND channel_id = ${channelId}::uuid
    `;
    if (!found) {
      throw new GatewayError(404, "channel_key_not_found", "Channel key not found");
    }
    keyRow = found;
  } else {
    const [found] = await db<ChannelKeySecretRow[]>`
      SELECT id, encrypted_secret, enabled
      FROM public.channel_keys
      WHERE channel_id = ${channelId}::uuid
      ORDER BY enabled DESC, weight DESC, created_at ASC
      LIMIT 1
    `;
    keyRow = found;
  }

  if (!keyRow) {
    const resolved = resolveChannelProvider(channel.provider_preset, {
      base_url: channel.base_url,
      routing_policy: routingPolicy,
    });
    const authScheme = resolved?.provider.config.auth.scheme;
    if (options.allowMissingKey || authScheme === "none") {
      return { channel, routingPolicy, secret: "", keyId: null };
    }
    throw new GatewayError(400, "no_channel_key", "Channel has no configured API key");
  }

  const secret = decryptWithKeyring(
    keyRow.encrypted_secret,
    deps.config.encryptionKeyring,
    `channel_key:${channelId}:${keyRow.id}`,
  );
  return { channel, routingPolicy, secret, keyId: keyRow.id };
}

export async function executeChannelTestProbe(input: {
  readonly mode: "models" | "chat_minimal";
  readonly channel: ChannelMetaRow;
  readonly routingPolicy: Record<string, unknown>;
  readonly secret: string;
  readonly upstreamModel?: string | undefined;
  readonly deps: ConsoleDeps;
}): Promise<ChannelConnectionTestResult> {
  let result =
    input.mode === "chat_minimal"
      ? await runMinimalChatProbe({
          providerPreset: input.channel.provider_preset,
          baseUrl: input.channel.base_url,
          routingPolicy: input.routingPolicy,
          secret: input.secret,
          upstreamModel: input.upstreamModel!,
          vertexTokens: input.deps.vertexTokens,
          allowPrivateUpstream: input.deps.config.allowPrivateUpstream,
          privateUpstreamCidrs: input.deps.config.privateUpstreamCidrs,
          fetchImpl: input.deps.upstreamFetch,
        })
      : await testChannelConnection({
          providerPreset: input.channel.provider_preset,
          baseUrl: input.channel.base_url,
          routingPolicy: input.routingPolicy,
          secret: input.secret,
          allowPrivateUpstream: input.deps.config.allowPrivateUpstream,
          privateUpstreamCidrs: input.deps.config.privateUpstreamCidrs,
          fetchImpl: input.deps.upstreamFetch,
        });
  if (result.error_message) {
    const resolved = resolveChannelProvider(input.channel.provider_preset, {
      base_url: input.channel.base_url,
      routing_policy: input.routingPolicy,
    });
    result = {
      ...result,
      error_message: sanitizeProbeErrorMessage(
        result.error_message,
        resolved?.baseUrl ?? input.channel.base_url,
        resolved?.provider.config.auth,
        input.secret,
      ),
    };
  }
  return result;
}
