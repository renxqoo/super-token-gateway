import {
  joinBase,
  sanitizeProviderHeaders,
  type AuthSchemeConfig,
  type DeclarativeProviderConfig,
} from "@gateway/ai";
import { GatewayError, readBounded, UpstreamPreDispatchError } from "@gateway/contracts";
import { safeFetch } from "@gateway/runtime";
import { resolveChannelProvider, type ChannelProviderConfig } from "./resolve.ts";

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const MAX_PROBE_BODY_BYTES = 8 * 1024 * 1024;
const utf8Decoder = new TextDecoder();

export type ChannelProbeInput = {
  readonly providerPreset: string;
  readonly baseUrl?: string | undefined;
  readonly routingPolicy?: ChannelProviderConfig["routing_policy"] & Record<string, unknown>;
  readonly secret: string;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type ChannelConnectionTestResult = {
  readonly ok: boolean;
  readonly http_status: number | null;
  readonly latency_ms: number;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly models_count: number | null;
  readonly tested_at: string;
};

export type DiscoveredChannelModel = {
  readonly upstream_model_id: string;
  readonly suggested_public_id: string;
  readonly display_name: string;
  readonly provider_family: string;
  readonly capabilities: readonly string[];
  readonly context_window: number;
  readonly max_output_tokens: number;
};

export type ProbeRequestSpec = {
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly providerFamily: string;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function redactProbeErrorMessage(
  message: string,
  auth: AuthSchemeConfig,
  secret: string,
): string {
  if (auth.scheme !== "query" || secret.length === 0) return message;
  const rawParam = escapeRegExp(auth.param_name);
  const encodedParam = escapeRegExp(encodeURIComponent(auth.param_name));
  const paramPattern = rawParam === encodedParam ? rawParam : `(?:${rawParam}|${encodedParam})`;
  const queryParamRe = new RegExp(`([?&])(${paramPattern})=[^&\\s"'<>#]*`, "g");
  let redacted = message.replace(queryParamRe, "$1$2=[REDACTED]");
  const searchEncoded = new URLSearchParams([["k", secret]]).toString().slice(2);
  const candidates = new Set([secret, encodeURIComponent(secret), searchEncoded]);
  for (const candidate of candidates) {
    if (candidate.length >= 4) {
      redacted = redacted.replaceAll(candidate, "[REDACTED]");
    }
  }
  return redacted;
}

export function joinProviderUrl(baseUrl: string, relPath: string, originRelative = false): URL {
  try {
    return joinBase(baseUrl, relPath, { originRelative });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid upstream URL";
    throw new UpstreamPreDispatchError("unsafe_upstream", message, error);
  }
}

export function applyProbeAuth(
  url: URL,
  headers: Record<string, string>,
  auth: AuthSchemeConfig,
  secret: string,
): boolean {
  switch (auth.scheme) {
    case "none":
      return true;
    case "bearer":
      if (secret) headers.authorization = `Bearer ${secret}`;
      return true;
    case "header":
      if (secret) headers[auth.header_name] = `${auth.prefix ?? ""}${secret}`;
      return true;
    case "query":
      if (secret) url.searchParams.set(auth.param_name, secret);
      return true;
    case "azure_key":
      if (secret && !secret.startsWith("{")) {
        headers["api-key"] = secret;
        if (auth.default_api_version) {
          url.searchParams.set("api-version", auth.default_api_version);
        }
        return true;
      }
      return false;
    default:
      return false;
  }
}

function finalizeDerivedModelListPath(
  config: DeclarativeProviderConfig,
  derivedPath: string,
): string {
  if (!derivedPath.includes("${")) return derivedPath;
  if (config.auth.scheme === "azure_key" || derivedPath.startsWith("/openai/")) {
    return "/openai/models";
  }
  return "/v1/models";
}

function deriveModelListPath(config: DeclarativeProviderConfig): {
  path: string;
  originRelative: boolean;
} {
  if (config.model_list_probe?.path) {
    return {
      path: config.model_list_probe.path,
      originRelative: config.model_list_probe.origin_relative === true,
    };
  }
  if (config.base_dialect === "gemini") {
    const defaultPath =
      config.endpoints.default?.path ?? "/v1beta/models/${encoded_model}:generateContent";
    const idx = defaultPath.indexOf("/models/");
    if (idx >= 0) {
      return {
        path: finalizeDerivedModelListPath(config, `${defaultPath.slice(0, idx)}/models`),
        originRelative: false,
      };
    }
    return { path: "/v1beta/models", originRelative: false };
  }
  const chatPath = config.endpoints.chat?.path ?? config.endpoints.default?.path ?? "";
  if (chatPath.endsWith("/chat/completions")) {
    return {
      path: finalizeDerivedModelListPath(
        config,
        `${chatPath.slice(0, -"/chat/completions".length)}/models`,
      ),
      originRelative: false,
    };
  }
  return { path: "/v1/models", originRelative: false };
}

type ChannelProbeContext = ProbeRequestSpec & {
  readonly auth: AuthSchemeConfig;
};

function buildChannelProbeContext(input: ChannelProbeInput): ChannelProbeContext | null {
  const resolved = resolveChannelProvider(input.providerPreset, {
    base_url: input.baseUrl,
    routing_policy: input.routingPolicy,
  });
  if (!resolved) return null;
  const config = resolved.provider.config;
  const derived = deriveModelListPath(config);
  const url = joinProviderUrl(resolved.baseUrl, derived.path, derived.originRelative);
  const headers: Record<string, string> = {
    accept: "application/json",
    ...sanitizeProviderHeaders(config.extra_headers),
  };
  const auth = config.model_list_probe?.auth ?? config.auth;
  if (!applyProbeAuth(url, headers, auth, input.secret)) {
    return null;
  }
  return { url, headers, providerFamily: resolved.preset.key, auth };
}

export function buildChannelProbeSpec(input: ChannelProbeInput): ProbeRequestSpec | null {
  const context = buildChannelProbeContext(input);
  if (!context) return null;
  return {
    url: context.url,
    headers: context.headers,
    providerFamily: context.providerFamily,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readPositiveInt(value: unknown, min: number, max: number): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const rounded = Math.trunc(value);
    if (rounded >= min && rounded <= max) return rounded;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= min && parsed <= max) return parsed;
  }
  return null;
}

function inferModelCapabilities(id: string, raw: Record<string, unknown>): string[] {
  if (Array.isArray(raw.capabilities)) {
    const explicit = raw.capabilities
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim().toLowerCase());
    if (explicit.length > 0) return [...new Set(explicit)];
  }
  const lower = id.toLowerCase();
  const caps = new Set<string>();
  if (/(?:^|[/_-])embed(?:ding)?/.test(lower)) {
    caps.add("embeddings");
  } else if (lower.includes("rerank")) {
    caps.add("rerank");
  } else if (/(?:dall-e|imagen|flux|midjourney|image-gen|gpt-image)/.test(lower)) {
    caps.add("images");
  } else if (/(?:sora|veo|video|kling|runway|seedance)/.test(lower)) {
    caps.add("videos");
  } else if (/(?:whisper|transcrib|stt)/.test(lower)) {
    caps.add("transcription");
  } else if (/(?:tts|speech|voice)/.test(lower)) {
    caps.add("speech");
  } else if (lower.includes("moderation")) {
    caps.add("moderations");
  } else {
    caps.add("chat");
  }
  if (
    /(?:reasoner|thinking|deepseek-r1|(?:^|[/_-])o[134](?:$|[._-]))/.test(lower) ||
    raw.reasoning === true
  ) {
    caps.add("thinking");
  }
  const methods = raw.supportedGenerationMethods;
  if (Array.isArray(methods)) {
    if (methods.includes("embedContent")) caps.add("embeddings");
    if (methods.includes("generateContent")) caps.add("chat");
  }
  return [...caps];
}

function parseDiscoveredModelsPayload(
  payload: unknown,
  defaultFamily: string,
): DiscoveredChannelModel[] {
  const root = asRecord(payload);
  let rawEntries: unknown[] = [];
  if (Array.isArray(payload)) {
    rawEntries = payload;
  } else if (root && Array.isArray(root.data)) {
    rawEntries = root.data;
  } else if (root && Array.isArray(root.models)) {
    rawEntries = root.models;
  }

  const seen = new Set<string>();
  const out: DiscoveredChannelModel[] = [];

  for (const item of rawEntries) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawId =
      typeof rec.id === "string" && rec.id.trim().length > 0
        ? rec.id.trim()
        : typeof rec.name === "string" && rec.name.trim().length > 0
          ? rec.name.trim()
          : null;
    if (!rawId) continue;

    const normalizedId = rawId.startsWith("models/") ? rawId.slice("models/".length) : rawId;
    if (!normalizedId || normalizedId.length > 200 || seen.has(normalizedId)) continue;
    seen.add(normalizedId);

    const suggestedPublicId = normalizedId.slice(0, 150);
    const displayNameRaw =
      (typeof rec.display_name === "string" && rec.display_name.trim()) ||
      (typeof rec.displayName === "string" && rec.displayName.trim()) ||
      (typeof rec.name === "string" && !rec.name.startsWith("models/") && rec.name.trim()) ||
      suggestedPublicId;
    const displayName = displayNameRaw.slice(0, 150);

    const ownedBy =
      typeof rec.owned_by === "string" && rec.owned_by.trim().length > 0
        ? rec.owned_by.trim()
        : null;
    const slashPrefix = normalizedId.includes("/") ? normalizedId.split("/", 1)[0]?.trim() : null;
    const providerFamily = (ownedBy || slashPrefix || defaultFamily).slice(0, 64);

    const topProvider = asRecord(rec.top_provider);
    const contextWindow =
      readPositiveInt(rec.context_window, 1, 100_000_000) ??
      readPositiveInt(rec.context_length, 1, 100_000_000) ??
      readPositiveInt(rec.inputTokenLimit, 1, 100_000_000) ??
      readPositiveInt(rec.max_context_length, 1, 100_000_000) ??
      128_000;
    const maxOutputTokens =
      readPositiveInt(rec.max_output_tokens, 1, 10_000_000) ??
      readPositiveInt(rec.outputTokenLimit, 1, 10_000_000) ??
      readPositiveInt(topProvider?.max_completion_tokens, 1, 10_000_000) ??
      readPositiveInt(rec.max_completion_tokens, 1, 10_000_000) ??
      8_192;

    out.push({
      upstream_model_id: normalizedId,
      suggested_public_id: suggestedPublicId,
      display_name: displayName,
      provider_family: providerFamily,
      capabilities: inferModelCapabilities(normalizedId, rec),
      context_window: contextWindow,
      max_output_tokens: maxOutputTokens,
    });
  }

  return out;
}

function extractUpstreamErrorMessage(payload: unknown, rawText: string): string | null {
  const rec = asRecord(payload);
  const errObj = asRecord(rec?.error);
  if (typeof errObj?.message === "string" && errObj.message.trim().length > 0) {
    return errObj.message.trim().slice(0, 1000);
  }
  if (typeof rec?.message === "string" && rec.message.trim().length > 0) {
    return rec.message.trim().slice(0, 1000);
  }
  const trimmed = rawText.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1000) : null;
}

function countModelsInPayload(payload: unknown): number | null {
  if (Array.isArray(payload)) return payload.length;
  const rec = asRecord(payload);
  if (!rec) return null;
  if (Array.isArray(rec.data)) return rec.data.length;
  if (Array.isArray(rec.models)) return rec.models.length;
  return null;
}

export async function testChannelConnection(
  input: ChannelProbeInput,
): Promise<ChannelConnectionTestResult> {
  const testedAt = new Date().toISOString();
  const target = buildChannelProbeContext(input);
  if (!target) {
    return {
      ok: false,
      http_status: null,
      latency_ms: 0,
      error_code: "unsupported_probe_auth",
      error_message: `Provider preset ${input.providerPreset} does not support model-list probing`,
      models_count: null,
      tested_at: testedAt,
    };
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("probe_timeout")), timeoutMs);
  timer.unref?.();
  const startedAt = performance.now();
  const send = input.fetchImpl;

  try {
    const response = await safeFetch(
      target.url,
      {
        method: "GET",
        headers: target.headers,
        signal: controller.signal,
      },
      input.allowPrivateUpstream ?? false,
      input.privateUpstreamCidrs ?? [],
      send ? (url, init) => send(url, init) : fetch,
    );
    const bytes = await readBounded(response.body, MAX_PROBE_BODY_BYTES, controller.signal);
    const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
    const text = bytes.byteLength > 0 ? utf8Decoder.decode(bytes) : "";
    let parsed: unknown;
    try {
      parsed = text.trim() ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (response.status >= 200 && response.status < 300) {
      return {
        ok: true,
        http_status: response.status,
        latency_ms: latencyMs,
        error_code: null,
        error_message: null,
        models_count: countModelsInPayload(parsed),
        tested_at: testedAt,
      };
    }

    const rawErrorMessage =
      extractUpstreamErrorMessage(parsed, text) ?? `Upstream returned HTTP ${response.status}`;
    return {
      ok: false,
      http_status: response.status,
      latency_ms: latencyMs,
      error_code: `upstream_http_${response.status}`,
      error_message: redactProbeErrorMessage(rawErrorMessage, target.auth, input.secret).slice(
        0,
        1000,
      ),
      models_count: null,
      tested_at: testedAt,
    };
  } catch (error) {
    if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
      throw error;
    }
    const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
    const code = controller.signal.aborted
      ? "probe_timeout"
      : error instanceof GatewayError
        ? error.code
        : "probe_network_error";
    const rawMessage = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      http_status: null,
      latency_ms: latencyMs,
      error_code: code,
      error_message: redactProbeErrorMessage(rawMessage, target.auth, input.secret).slice(0, 1000),
      models_count: null,
      tested_at: testedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverChannelModels(
  input: ChannelProbeInput,
): Promise<DiscoveredChannelModel[]> {
  const target = buildChannelProbeContext(input);
  if (!target) {
    throw new GatewayError(
      400,
      "unsupported_discovery_provider",
      `Provider preset ${input.providerPreset} does not support model discovery`,
    );
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("discovery_timeout")), timeoutMs);
  timer.unref?.();
  const send = input.fetchImpl;

  try {
    const response = await safeFetch(
      target.url,
      {
        method: "GET",
        headers: target.headers,
        signal: controller.signal,
      },
      input.allowPrivateUpstream ?? false,
      input.privateUpstreamCidrs ?? [],
      send ? (url, init) => send(url, init) : fetch,
    );
    const bytes = await readBounded(response.body, MAX_PROBE_BODY_BYTES, controller.signal);
    const text = bytes.byteLength > 0 ? utf8Decoder.decode(bytes) : "";
    if (response.status < 200 || response.status >= 300) {
      let parsedErr: unknown;
      try {
        parsedErr = text.trim() ? JSON.parse(text) : null;
      } catch {
        parsedErr = null;
      }
      const rawErrorMessage =
        extractUpstreamErrorMessage(parsedErr, text) ??
        `Upstream model discovery failed with HTTP ${response.status}`;
      throw new GatewayError(
        502,
        "upstream_discovery_failed",
        redactProbeErrorMessage(rawErrorMessage, target.auth, input.secret),
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new GatewayError(
        502,
        "upstream_discovery_invalid_json",
        "Upstream model list response was not valid JSON",
      );
    }
    return parseDiscoveredModelsPayload(parsed, target.providerFamily);
  } catch (error) {
    if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
      throw error;
    }
    if (error instanceof GatewayError) throw error;
    const rawMessage = error instanceof Error ? error.message : String(error);
    throw new GatewayError(
      502,
      "upstream_discovery_failed",
      redactProbeErrorMessage(rawMessage, target.auth, input.secret),
    );
  } finally {
    clearTimeout(timer);
  }
}
