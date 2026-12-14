import {
  assertSafeRelativePath,
  parseProviderJson,
  sanitizeProviderHeaders,
  stringifyExact,
  trackExactChild,
  type ProviderHealthScope,
  type ProviderRetryKind,
  type WasmProviderConfig,
  type WasmProviderHooks,
  type WasmProviderRequestInput,
  type WasmProviderRequestOutput,
  type WasmProviderResponseInput,
  type WasmProviderResponseOutput,
  type WasmProviderStreamInput,
  type WasmProviderStreamOutput,
} from "@gateway/ai";
import { providerHealthScopes, providerRetryKinds } from "@gateway/ai/values";
import type { PluginRecord } from "@gateway/ledger";
import type { ProviderHook, WasmRuntimeExecutor } from "../types.ts";
import { verifyCachedPluginIntegrity } from "../wasm-integrity.ts";
import { WasmCapacityError, WasmPluginFaultError } from "../wasm-host.ts";

export type WasmProviderRuntime = {
  executor: WasmRuntimeExecutor | null;
  signingPublicKeyPem?: string | undefined;
};

export function createWasmProviderHooks(
  provider: { plugin: PluginRecord; config: WasmProviderConfig },
  runtime: WasmProviderRuntime,
): WasmProviderHooks {
  const base = {
    executor: runtime.executor,
    plugin: provider.plugin,
    config: provider.config,
    ...(runtime.signingPublicKeyPem ? { signingPublicKeyPem: runtime.signingPublicKeyPem } : {}),
  };
  return {
    adaptRequest: (input, context) => invokeWasmProviderRequest({ ...base, ...context, input }),
    adaptResponse: (input, context) => invokeWasmProviderResponse({ ...base, ...context, input }),
    adaptStreamEvent: (input, context) =>
      invokeWasmProviderStreamEvent({ ...base, ...context, input }),
  };
}

const MAX_WASM_STREAM_STATE_BYTES = 4096;

const encoder = new TextEncoder();

const decoder = new TextDecoder();

async function invokeWasmProviderRequest(options: {
  executor: WasmRuntimeExecutor | null;
  plugin: PluginRecord;
  config: WasmProviderConfig;
  input: WasmProviderRequestInput;
  signingPublicKeyPem?: string;
  signal?: AbortSignal;
  tenantId?: string;
}): Promise<WasmProviderRequestOutput> {
  const raw = await invokeWasmProviderRaw(options, "adapt_request", options.input);
  if (typeof raw.path !== "string") {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      "WASM adapt_request reply missing path",
    );
  }
  let safePath: string;
  try {
    safePath = assertSafeRelativePath(raw.path);
  } catch (err) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      err instanceof Error ? err.message : "WASM adapt_request returned unsafe path",
    );
  }
  if (raw.body === null || typeof raw.body !== "object" || Array.isArray(raw.body)) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      "WASM adapt_request reply missing object body",
    );
  }
  const query: Record<string, string> = {};
  if (raw.query && typeof raw.query === "object" && !Array.isArray(raw.query)) {
    for (const [k, v] of Object.entries(raw.query as Record<string, unknown>)) {
      if (typeof v === "string") query[k] = v;
    }
  }
  const rawHeaders: Record<string, string> = {};
  if (raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)) {
    for (const [k, v] of Object.entries(raw.headers as Record<string, unknown>)) {
      if (typeof v === "string") rawHeaders[k] = v;
    }
  }
  return {
    path: safePath,
    ...(Object.keys(query).length > 0 ? { query } : {}),
    headers: sanitizeProviderHeaders(rawHeaders),
    body: raw.body as Record<string, unknown>,
  };
}

async function invokeWasmProviderResponse(options: {
  executor: WasmRuntimeExecutor | null;
  plugin: PluginRecord;
  config: WasmProviderConfig;
  input: WasmProviderResponseInput;
  signingPublicKeyPem?: string;
  signal?: AbortSignal;
  tenantId?: string;
}): Promise<WasmProviderResponseOutput> {
  const raw = await invokeWasmProviderRaw(options, "adapt_response", options.input);
  const canExtractUsage = Boolean(options.config.grants?.includes("extract_usage"));
  if (raw.usage !== undefined && !canExtractUsage) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      "WASM provider plugin lacks extract_usage grant",
    );
  }
  return {
    ...(typeof raw.status === "number" &&
    Number.isInteger(raw.status) &&
    raw.status >= 100 &&
    raw.status <= 599
      ? { status: raw.status }
      : {}),
    ...(raw.body && typeof raw.body === "object" && !Array.isArray(raw.body)
      ? { body: raw.body as Record<string, unknown> }
      : {}),
    ...(raw.usage && typeof raw.usage === "object" && !Array.isArray(raw.usage)
      ? { usage: raw.usage as Record<string, unknown> }
      : {}),
    ...(isRetryKind(raw.retry_kind) ? { retry_kind: raw.retry_kind } : {}),
    ...(isHealthScope(raw.health_scope) ? { health_scope: raw.health_scope } : {}),
    ...(typeof raw.retry_after_ms === "number" ? { retry_after_ms: raw.retry_after_ms } : {}),
    ...(typeof raw.error_message === "string" ? { error_message: raw.error_message } : {}),
  };
}

async function invokeWasmProviderStreamEvent(options: {
  executor: WasmRuntimeExecutor | null;
  plugin: PluginRecord;
  config: WasmProviderConfig;
  input: WasmProviderStreamInput;
  signingPublicKeyPem?: string;
  signal?: AbortSignal;
  tenantId?: string;
}): Promise<WasmProviderStreamOutput> {
  if (encoder.encode(options.input.state).byteLength > MAX_WASM_STREAM_STATE_BYTES) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      "WASM stream state exceeds 4096 bytes limit",
    );
  }
  const raw = await invokeWasmProviderRaw(options, "adapt_stream_event", options.input);
  const canExtractUsage = Boolean(options.config.grants?.includes("extract_usage"));
  if (raw.usage !== undefined && !canExtractUsage) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      "WASM provider plugin lacks extract_usage grant",
    );
  }
  if (
    typeof raw.state === "string" &&
    encoder.encode(raw.state).byteLength > MAX_WASM_STREAM_STATE_BYTES
  ) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      "WASM returned stream state exceeding 4096 bytes limit",
    );
  }
  const chunks = Array.isArray(raw.chunks)
    ? raw.chunks.filter(
        (c): c is Record<string, unknown> =>
          c !== null && typeof c === "object" && !Array.isArray(c),
      )
    : undefined;
  return {
    ...(chunks ? { chunks } : {}),
    ...(raw.usage && typeof raw.usage === "object" && !Array.isArray(raw.usage)
      ? { usage: raw.usage as Record<string, unknown> }
      : {}),
    ...(typeof raw.done === "boolean" ? { done: raw.done } : {}),
    ...(typeof raw.state === "string" ? { state: raw.state } : {}),
    ...(isRetryKind(raw.retry_kind) ? { retry_kind: raw.retry_kind } : {}),
    ...(isHealthScope(raw.health_scope) ? { health_scope: raw.health_scope } : {}),
    ...(typeof raw.retry_after_ms === "number" ? { retry_after_ms: raw.retry_after_ms } : {}),
    ...(typeof raw.error_message === "string" ? { error_message: raw.error_message } : {}),
  };
}

const retryKindSet = new Set<string>(providerRetryKinds);
const healthScopeSet = new Set<string>(providerHealthScopes);

function isRetryKind(value: unknown): value is ProviderRetryKind {
  return typeof value === "string" && retryKindSet.has(value);
}

function isHealthScope(value: unknown): value is ProviderHealthScope {
  return typeof value === "string" && healthScopeSet.has(value);
}

async function invokeWasmProviderRaw(
  options: {
    executor: WasmRuntimeExecutor | null;
    plugin: PluginRecord;
    config: WasmProviderConfig;
    signingPublicKeyPem?: string;
    signal?: AbortSignal;
    tenantId?: string;
  },
  hook: ProviderHook,
  payload: WasmProviderRequestInput | WasmProviderResponseInput | WasmProviderStreamInput,
): Promise<Record<string, unknown>> {
  const { executor, plugin, config, signingPublicKeyPem, signal, tenantId } = options;
  signal?.throwIfAborted();
  const integrity = verifyCachedPluginIntegrity(plugin, signingPublicKeyPem);
  if (!integrity.ok) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      integrity.reason === "digest_mismatch"
        ? "Provider WASM plugin digest verification failed"
        : "Provider WASM plugin signature verification failed",
    );
  }
  if (!executor || !plugin.wasm_bytes) {
    throw new WasmCapacityError("wasm_queue_full", "WASM runtime unavailable for provider plugin");
  }
  if (!config.hooks.includes(hook)) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      `Provider WASM plugin does not declare hook ${hook}`,
    );
  }
  executor.compile(plugin.id, plugin.digest, plugin.wasm_bytes);
  const input =
    "body" in payload && payload.body && typeof payload.body === "object"
      ? trackExactChild(payload, payload.body)
      : payload;
  const inputBytes = encoder.encode(stringifyExact(input));
  const rawOut = await executor.invoke(plugin.id, hook, inputBytes, {
    fuelBudget: config.fuel_budget ?? 5_000_000,
    maxMemoryBytes: config.max_memory_bytes ?? 16 * 1024 * 1024,
    priority: hook === "adapt_request" ? "ingress" : "egress",
    transferInput: true,
    ...(tenantId ? { tenantId } : {}),
    ...(signal ? { signal } : {}),
  });
  signal?.throwIfAborted();
  let parsed: unknown;
  try {
    parsed = parseProviderJson(decoder.decode(rawOut));
  } catch (err) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      `Provider WASM hook ${hook} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new WasmPluginFaultError(
      "wasm_execution_failed",
      `Provider WASM hook ${hook} returned non-object JSON`,
    );
  }
  return parsed as Record<string, unknown>;
}
