import { isMultipartOperation, type PreparedUpstreamRequest } from "./payload.ts";
import { adaptMinimaxSpeechResponse } from "./provider/compatibility.ts";
import { isPlainObject, ModelError } from "./values/errors.ts";
import { hasGeneratedResponseOutput } from "./protocol/review-response.ts";
import { hasSseSubstantiveContent, type SSEEvent } from "./protocol/sse.ts";
import { countImageArtifacts } from "./provider/media.ts";
import { createProviderRelayStream } from "./provider/relay-stream.ts";
import { isProviderFailureResponse } from "./protocol/response.ts";
import { createProviderStream } from "./provider/stream.ts";
import { wasmProviderError } from "./provider/declarative.ts";
import { extractUpstreamTaskId, interpretAsyncTaskPoll } from "./provider/async-tasks.ts";
import {
  createProviderUnaryBody,
  inspectProviderUnaryResponse,
} from "./provider/unary-response.ts";
import { joinBase } from "./provider/endpoint-url.ts";
import { isConversationalOperation } from "./values/vocabulary.ts";
import type { Operation } from "./values/vocabulary.ts";
import type { ProviderAdapterOverrides } from "./provider/config.ts";
import { providerProbeSample } from "./provider/request.ts";
import type { MergedProviderOverrides } from "./provider/request-config.ts";
import type { ResolvedProvider, WasmProviderHooks } from "./provider/resolved.ts";
import { compileProviderBinding, plannedProtocol, type ProviderBinding } from "./binding.ts";
import { prepareUpstreamRequest } from "./plan.ts";
import type { RequestSigner } from "./signer.ts";

export type PreparedProbe = {
  method: "GET" | "POST";
  url: URL;
  headers: Headers;
  auth: ResolvedProvider["config"]["auth"];
  errorRules: MergedProviderOverrides["error_rules"];
  payload?: string | Uint8Array;
  confirmsAudio?: (prefix: Uint8Array, contentType: string) => boolean;
  confirmsStream?: (bytes: Uint8Array, status: number, contentType: string) => Promise<boolean>;
  confirmsService: (
    body: unknown,
    status?: number,
    headers?: Headers,
  ) => boolean | Promise<boolean>;
};

function confirmsModelList(body: unknown): boolean {
  if (!isPlainObject(body)) return false;
  if (Array.isArray(body.data)) {
    return body.data.every(
      (model) => isPlainObject(model) && typeof model.id === "string" && model.id.trim().length > 0,
    );
  }
  return (
    Array.isArray(body.models) &&
    body.models.every(
      (model) =>
        isPlainObject(model) && typeof model.name === "string" && model.name.trim().length > 0,
    )
  );
}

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
): Promise<PreparedProbe> {
  const binding = compileProviderBinding(resolved, {
    baseUrl: channel.base_url,
    upstreamModel: upstreamModel ?? "",
    channelAdapterConfig: channel.adapter_config,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  const auth = resolved.config.auth;
  const errorRules = binding.overrides.error_rules;
  if (upstreamModel && resolved.kind === "DECLARATIVE") {
    const operation = requestedOperation ?? plannedProtocol(binding, "chat", false) ?? "chat";
    if (
      isConversationalOperation(operation) &&
      plannedProtocol(binding, operation, false) &&
      (resolved.config.endpoints[operation] ||
        resolved.config.endpoints.default ||
        binding.overrides.path_override)
    ) {
      return planInferenceProbe(binding, operation, signal);
    }
  }
  const headers = new Headers(Object.fromEntries(binding.extraHeaderEntries));
  if (modelListOverride)
    return {
      method: "GET",
      headers,
      errorRules,
      confirmsService: confirmsModelList,
      ...modelListOverride,
    };
  return {
    method: "GET",
    confirmsService: confirmsModelList,
    url: joinBase(channel.base_url, "/v1/models"),
    headers,
    auth,
    errorRules,
  };
}

const smallSamples: Partial<Record<Operation, Record<string, unknown>>> = {
  completions: { prompt: "ping", max_tokens: 16 },
  embeddings: { input: "ping" },
  moderations: { input: "ping" },
  rerank: { query: "ping", documents: ["ping"], top_n: 1 },
};

export function supportsInferenceProbe(
  operation: Operation,
  sample?: Record<string, unknown>,
): boolean {
  return (
    isConversationalOperation(operation) ||
    smallSamples[operation] !== undefined ||
    (sample !== undefined &&
      [
        "images",
        "image_edits",
        "videos",
        "music",
        "speech",
        "transcription",
        "translation",
        "files",
        "batches",
      ].includes(operation))
  );
}

function hasProbeResult(
  operation: Operation,
  body: Record<string, unknown>,
  binding: ProviderBinding,
) {
  if (isConversationalOperation(operation) || operation === "completions")
    return hasGeneratedResponseOutput(body, operation);
  if (operation === "embeddings")
    return (
      Array.isArray(body.data) &&
      body.data.some(
        (item) =>
          isPlainObject(item) &&
          Array.isArray(item.embedding) &&
          item.embedding.length > 0 &&
          item.embedding.every((value) => typeof value === "number" && Number.isFinite(value)),
      )
    );
  if (operation === "moderations")
    return (
      Array.isArray(body.results) &&
      body.results.some((item) => isPlainObject(item) && typeof item.flagged === "boolean")
    );
  if (operation === "rerank")
    return (
      Array.isArray(body.results) &&
      body.results.some(
        (item) =>
          isPlainObject(item) &&
          Number.isInteger(item.index) &&
          typeof item.relevance_score === "number",
      )
    );
  if (operation === "videos") {
    const config = binding.resolved.config.async_task_config;
    return (
      extractUpstreamTaskId(body, config ?? null) !== null &&
      (!config || interpretAsyncTaskPoll(body, config).status !== "FAILED")
    );
  }
  if (operation === "files" || operation === "batches")
    return (
      typeof body.id === "string" &&
      body.id.length > 0 &&
      (operation === "files"
        ? body.object === "file"
        : body.object === "batch" && body.status !== "failed" && body.status !== "expired")
    );
  if (operation === "music")
    return (
      Array.isArray(body.data) &&
      body.data.some((item) => isPlainObject(item) && (Boolean(item.url) || Boolean(item.b64_json)))
    );
  return typeof body.text === "string" && body.text.trim().length > 0;
}

function probeMultipartEntries(
  sample: Record<string, unknown>,
  streamed: boolean,
): [string, string | File][] {
  const input = sample.multipart;
  if (!isPlainObject(input) || !Object.keys(input).length || Object.keys(input).length > 16)
    throw new ModelError(
      400,
      "invalid_probe_sample",
      "The operation requires a small multipart sample",
    );
  return Object.entries(streamed ? { ...input, stream: "true" } : input).map(([name, value]) => {
    if (typeof value === "string") return [name, value];
    if (
      !isPlainObject(value) ||
      typeof value.name !== "string" ||
      typeof value.type !== "string" ||
      typeof value.base64 !== "string" ||
      value.base64.length > 5_500 ||
      !/^[a-z0-9+/=]+$/i.test(value.base64)
    )
      throw new ModelError(
        400,
        "invalid_probe_sample",
        "The operation requires a bounded sample file",
      );
    const bytes = Uint8Array.from(atob(value.base64), (character) => character.charCodeAt(0));
    return [name, new File([bytes], value.name, { type: value.type })];
  });
}

function confirmsAudio(prefix: Uint8Array, contentType: string) {
  if (!contentType.toLowerCase().startsWith("audio/") || prefix.length < 12) return false;
  const signature = new TextDecoder().decode(prefix.subarray(0, 12));
  return (
    (signature.startsWith("RIFF") && signature.endsWith("WAVE")) ||
    signature.startsWith("OggS") ||
    signature.startsWith("ID3") ||
    signature.startsWith("fLaC") ||
    signature.slice(4, 8) === "ftyp" ||
    (prefix[0] === 255 && (prefix[1]! & 224) === 224)
  );
}

function confirmsImages(
  sample: Record<string, unknown>,
  count: number | undefined,
  reported: string | undefined,
) {
  const params = isPlainObject(sample.multipart) ? sample.multipart : sample;
  return (
    count !== undefined &&
    count > 0 &&
    count <= Number(params.n ?? 1) &&
    (reported === undefined || String(count) === reported)
  );
}

function confirmsRelayStream(
  operation: Operation,
  prepared: PreparedUpstreamRequest,
  binding: ProviderBinding,
  sample: Record<string, unknown>,
  status: number,
  signal: AbortSignal,
  events: readonly SSEEvent[],
) {
  const relay = createProviderRelayStream(
    operation,
    prepared.usageDialect,
    prepared.mergedOverrides,
    status,
  );
  let output = false;
  for (const event of events) {
    signal.throwIfAborted();
    const { parsed } = relay.observe(event);
    if (!parsed) continue;
    if (operation === "speech") {
      const audio = parsed.audio;
      output ||= typeof audio === "string" && audio.length > 0 && atob(audio).length > 0;
    } else if (
      operation !== "images" &&
      operation !== "image_edits" &&
      operation !== "completions"
    ) {
      output ||= hasProbeResult(operation, parsed, binding);
    }
  }
  relay.assertComplete(false);
  if (operation === "images" || operation === "image_edits")
    return confirmsImages(sample, relay.media.imageCount, relay.media.usage?.images);
  if (operation === "completions") return relay.outputStats.chunks > 0;
  return output;
}

export async function planInferenceProbe(
  binding: ProviderBinding,
  operation: Operation,
  signal: AbortSignal,
  options: {
    wasmHooks?: WasmProviderHooks | undefined;
    stream?: boolean | undefined;
    sample?: Record<string, unknown> | undefined;
  } = {},
): Promise<PreparedProbe> {
  if (!supportsInferenceProbe(operation, options.sample))
    throw new ModelError(
      400,
      "unsupported_probe_operation",
      "This operation has no bounded execution probe",
    );
  const model = binding.upstreamModel;
  const streamed = options.stream === true;
  if (streamed && operation === "videos")
    throw new ModelError(
      400,
      "unsupported_probe_operation",
      "Video task creation does not support streaming",
    );
  const sample =
    options.sample ??
    (isConversationalOperation(operation)
      ? providerProbeSample(operation, model, streamed).clientBody
      : smallSamples[operation]!);
  const prepared = await prepareUpstreamRequest({
    binding,
    signer: unsignedProbe,
    operation,
    isStream: streamed,
    signal,
    ...(options.wasmHooks ? { wasmHooks: options.wasmHooks } : {}),
    clientBody:
      streamed && !isConversationalOperation(operation)
        ? { ...sample, ...(operation === "speech" ? { stream_format: "sse" } : { stream: true }) }
        : sample,
    ...(isMultipartOperation(operation)
      ? { multipartEntries: probeMultipartEntries(sample, streamed) }
      : {}),
    outputBound: 16,
  });
  const { url, headers, body } = prepared;
  const byteLength =
    typeof body === "string" ? new TextEncoder().encode(body).byteLength : body.byteLength;
  if (
    byteLength > 4096 ||
    ((isConversationalOperation(operation) || operation === "completions") &&
      (!prepared.outputLimit || Number(prepared.outputLimit) > 16))
  )
    throw new ModelError(
      400,
      "unbounded_probe_request",
      "The adapted probe exceeds the configured request limit",
    );
  return {
    method: "POST",
    url,
    headers: new Headers(headers),
    auth: binding.resolved.config.auth,
    errorRules: prepared.mergedOverrides.error_rules,
    ...(operation === "speech" ? { confirmsAudio } : {}),
    ...(streamed && {
      async confirmsStream(bytes: Uint8Array, status: number, contentType: string) {
        const framing = prepared.streamFraming;
        if (contentType.split(";", 1)[0]?.trim().toLowerCase() !== framing.accept) return false;
        const parser = framing.createDecoder();
        const events = parser.feed(bytes, true);
        if (parser.incomplete) return false;
        if (!isConversationalOperation(operation))
          return confirmsRelayStream(operation, prepared, binding, sample, status, signal, events);
        const source = prepared.upstreamProtocol ?? operation;
        const plugin = Boolean(
          options.wasmHooks &&
          binding.resolved.kind === "WASM" &&
          binding.resolved.config.hooks.includes("adapt_stream_event"),
        );
        const translator = createProviderStream({
          source: plugin ? operation : source,
          target: operation,
          model,
          upstreamStatus: status,
          usageDialect: prepared.usageDialect,
          overrides: prepared.mergedOverrides,
          pluginUsage: plugin,
          includeChatUsage: false,
        });
        let state = "";
        let receivedContent = false;
        for (const event of events) {
          signal.throwIfAborted();
          if (!plugin) {
            const frame = translator.consume(event, true);
            receivedContent ||= frame.hasNewOutput === true;
            continue;
          }
          const output = await options.wasmHooks!.adaptStreamEvent(
            {
              operation,
              upstream_model: model,
              client_protocol: operation,
              event: event.event,
              data: event.data,
              state,
            },
            { signal },
          );
          if (wasmProviderError(output)) return false;
          state = output.state ?? state;
          for (const chunk of output.chunks ?? []) {
            const frame = translator.consumePluginChunk(chunk, true);
            receivedContent ||=
              frame.hasNewOutput === true ||
              hasSseSubstantiveContent({ ...event, data: JSON.stringify(chunk) }, operation);
          }
          translator.reportPluginUsage(output.usage, output.done === true);
        }
        translator.assertComplete();
        translator.billingEvidence();
        return receivedContent && translator.protocolComplete && !translator.failed;
      },
    }),
    async confirmsService(response, status = 200, responseHeaders) {
      if (!isPlainObject(response)) return false;
      try {
        const inspected = await inspectProviderUnaryResponse(
          prepared,
          operation,
          model,
          { status, headers: responseHeaders, body: response },
          () => ({ signal }),
        );
        const source = prepared.upstreamProtocol ?? operation;
        if (inspected.error || isProviderFailureResponse(response, source)) return false;
        const unary = createProviderUnaryBody(prepared, response, inspected.wasm);
        if (
          unary.adaptedBody !== response &&
          isProviderFailureResponse(unary.adaptedBody, inspected.wasm?.body ? operation : source)
        )
          return false;
        const usage = unary.readUsage();
        const { body: rendered } = unary.render(operation, model, usage);
        if (operation === "images" || operation === "image_edits")
          return confirmsImages(sample, countImageArtifacts(rendered.data), usage?.images);
        if (operation === "speech" && prepared.mergedOverrides.media_dialect === "minimax")
          return (adaptMinimaxSpeechResponse(sample, rendered)?.bytes.byteLength ?? 0) > 0;
        return hasProbeResult(operation, rendered, binding);
      } catch {
        return false;
      }
    },
    payload: body,
  };
}
