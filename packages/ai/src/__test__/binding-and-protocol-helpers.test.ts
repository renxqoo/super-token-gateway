import { expect, test } from "bun:test";
import {
  bindingEnforcesOutputBound,
  bindingExtractsHostedTool,
  bindingMinOutputTokens,
  bindingPartitionsCacheWrites,
  bindingUsesSharedConversion,
  compileProviderBinding,
  estimateTokensFromChars,
  hasAdaptedStreamContent,
  hasWasmProviderHook,
  parseGeminiActionPath,
  parseGeminiCountTokensModel,
  type DeclarativeProvider,
  type WasmProvider,
} from "../index.ts";
import { isImageOperation, modalitiesForOperations } from "../values/index.ts";

function makeDeclarativeProvider(
  overrides: Partial<DeclarativeProvider["config"]> = {},
): DeclarativeProvider {
  return {
    name: "fixture",
    version: "1.0.0",
    source: "builtin",
    plugin_id: null,
    kind: "DECLARATIVE",
    config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: { chat: { path: "/v1/chat/completions" } },
      ...overrides,
    },
  };
}

function makeWasmProvider(overrides: Partial<WasmProvider["config"]> = {}): WasmProvider {
  return {
    name: "fixture-wasm",
    version: "1.0.0",
    source: "db_pinned",
    plugin_id: "00000000-0000-4000-8000-000000000010",
    kind: "WASM",
    config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      hooks: ["adapt_request"],
      ...overrides,
    },
  };
}

test("bindingEnforcesOutputBound and bindingMinOutputTokens evaluate dialect, parameter ranges, transforms, and budget reasoning", () => {
  const passthrough = compileProviderBinding(
    makeDeclarativeProvider({ base_dialect: "passthrough" }),
    {
      baseUrl: "https://api.example.test",
      upstreamModel: "m1",
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy: undefined,
    },
  );
  expect(bindingEnforcesOutputBound(passthrough, "completions", false)).toBe(false);
  expect(bindingEnforcesOutputBound(passthrough, "chat", false)).toBe(false);
  expect(bindingEnforcesOutputBound(passthrough, "embeddings", false)).toBe(false);

  const messagesBinding = compileProviderBinding(
    makeDeclarativeProvider({
      base_dialect: "anthropic_messages",
      usage_dialect: "anthropic",
      endpoints: { messages: { path: "/v1/messages" } },
      model_profiles: {
        m1: {
          reasoning: { kind: "budget", minimum: 1024, can_disable: true },
          parameters: {
            messages: { parameter_ranges: { max_tokens: { minimum: 256 } } },
          },
        },
      },
    }),
    {
      baseUrl: "https://api.example.test",
      upstreamModel: "m1",
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy: {
        upstream: { messages: { parameter_ranges: { max_tokens: { minimum: 512 } } } },
      },
    },
  );
  expect(bindingEnforcesOutputBound(messagesBinding, "chat", false)).toBe(true);
  expect(bindingEnforcesOutputBound(messagesBinding, "completions", false)).toBe(true);
  expect(bindingMinOutputTokens(messagesBinding, "chat", false, {})).toBe(512);
  expect(bindingMinOutputTokens(messagesBinding, "chat", false, { reasoning_effort: "high" })).toBe(
    1025,
  );
  expect(bindingMinOutputTokens(messagesBinding, "embeddings", false, {})).toBe(0);
});

test("bindingExtractsHostedTool, bindingPartitionsCacheWrites, bindingUsesSharedConversion, and hasWasmProviderHook classify capabilities", () => {
  const anthropic = compileProviderBinding(
    makeDeclarativeProvider({
      base_dialect: "anthropic_messages",
      usage_dialect: "anthropic",
      endpoints: { messages: { path: "/v1/messages" } },
    }),
    {
      baseUrl: "https://api.example.test",
      upstreamModel: "m1",
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy: undefined,
    },
  );
  expect(bindingExtractsHostedTool(anthropic, "chat", "web_search_calls", false)).toBe(true);
  expect(bindingExtractsHostedTool(anthropic, "chat", "file_search_calls", false)).toBe(false);
  expect(bindingPartitionsCacheWrites(anthropic)).toBe(true);
  expect(bindingUsesSharedConversion(anthropic, "chat", false)).toBe(true);
  expect(bindingUsesSharedConversion(anthropic, "messages", false)).toBe(false);

  const openaiPartitioned = compileProviderBinding(
    makeDeclarativeProvider({
      base_dialect: "openai_responses",
      usage_dialect: "openai",
      endpoints: { responses: { path: "/v1/responses" } },
      usage_cache_partition: {
        hit_field: "input_tokens_details.cached_tokens",
        writes: { total_fields: ["input_tokens_details.cache_write_tokens"] },
      },
    }),
    {
      baseUrl: "https://api.example.test",
      upstreamModel: "m1",
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy: undefined,
    },
  );
  expect(bindingExtractsHostedTool(openaiPartitioned, "responses", "file_search_calls", true)).toBe(
    true,
  );
  expect(bindingPartitionsCacheWrites(openaiPartitioned)).toBe(true);

  const openaiPlain = compileProviderBinding(makeDeclarativeProvider(), {
    baseUrl: "https://api.example.test",
    upstreamModel: "m1",
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  expect(bindingPartitionsCacheWrites(openaiPlain)).toBe(false);
  expect(bindingExtractsHostedTool(openaiPlain, "chat", "web_search_calls", false)).toBe(false);

  const wasmProvider = makeWasmProvider({
    grants: ["extract_usage"],
    hooks: ["adapt_request", "adapt_response"],
    request_input: "client",
  });
  expect(hasWasmProviderHook(wasmProvider, "adapt_response")).toBe(true);
  expect(hasWasmProviderHook(wasmProvider, "adapt_stream_event")).toBe(false);
  expect(hasWasmProviderHook(anthropic.resolved, "adapt_response")).toBe(false);

  const wasmBinding = compileProviderBinding(wasmProvider, {
    baseUrl: "https://api.example.test",
    upstreamModel: "m1",
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  expect(bindingExtractsHostedTool(wasmBinding, "chat", "web_search_calls", false)).toBe(true);
  expect(bindingExtractsHostedTool(wasmBinding, "chat", "web_search_calls", true)).toBe(false);
  expect(bindingExtractsHostedTool(wasmBinding, "chat", "web_search_calls")).toBe(false);
  expect(bindingUsesSharedConversion(wasmBinding, "messages", false)).toBe(false);
});

test("parseGeminiActionPath and parseGeminiCountTokensModel decode valid actions and reject malformed input", () => {
  expect(parseGeminiActionPath("model-a:generateContent")).toEqual({
    model: "model-a",
    stream: false,
  });
  expect(parseGeminiActionPath("ns%2Fmodel-b:thinking:streamGenerateContent")).toEqual({
    model: "ns/model-b:thinking",
    stream: true,
  });
  expect(parseGeminiActionPath(":generateContent")).toBeNull();
  expect(parseGeminiActionPath("model-a:unknown")).toBeNull();
  expect(parseGeminiActionPath("%E0%A4%A:generateContent")).toBeNull();

  expect(parseGeminiCountTokensModel("ns%2Fmodel-c:countTokens")).toBe("ns/model-c");
  expect(parseGeminiCountTokensModel("model-c:generateContent")).toBeNull();
  expect(parseGeminiCountTokensModel("%ZZ:countTokens")).toBeNull();
});

test("hasAdaptedStreamContent, estimateTokensFromChars, isImageOperation, and modalitiesForOperations preserve contracts", () => {
  expect(
    hasAdaptedStreamContent({ choices: [{ delta: { content: "hi" } }] }, "chat", undefined),
  ).toBe(true);
  expect(
    hasAdaptedStreamContent({ choices: [{ delta: { role: "assistant" } }] }, "chat", undefined),
  ).toBe(false);
  expect(
    hasAdaptedStreamContent(
      { type: "response.output_text.delta", delta: "hi" },
      "responses",
      undefined,
    ),
  ).toBe(true);

  expect(estimateTokensFromChars(0)).toBe(1);
  expect(estimateTokensFromChars(1)).toBe(1);
  expect(estimateTokensFromChars(4)).toBe(1);
  expect(estimateTokensFromChars(5)).toBe(2);

  expect(isImageOperation("images")).toBe(true);
  expect(isImageOperation("image_edits")).toBe(true);
  expect(isImageOperation("chat")).toBe(false);

  expect(modalitiesForOperations(["chat"])).toEqual({
    input: ["text", "image"],
    output: ["text"],
  });
  expect(modalitiesForOperations(["images", "transcription", "speech", "videos"])).toEqual({
    input: ["text", "audio"],
    output: ["image", "text", "audio", "video"],
  });
});
