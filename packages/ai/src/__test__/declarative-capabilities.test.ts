import { expect, test } from "bun:test";
import { compileProviderBinding } from "../binding.ts";
import {
  evaluateProbeResponse,
  planChannelProbe,
  planInferenceProbe,
  providerValidationSample,
} from "../probe.ts";
import { compactConversationMiddle } from "../protocol/conversation-text.ts";
import { parseClientJson, stringifyExact } from "../protocol/json.ts";
import {
  buildPlaygroundCurl,
  playgroundExampleBody,
  playgroundProtocolHeaders,
  preparePlaygroundForwardBody,
} from "../protocol/playground.ts";
import { decodeRequest, encodeRequest } from "../protocol/request.ts";
import {
  decodeProviderBinaryResponse,
  prepareProviderBinaryRequest,
} from "../provider/binary-response.ts";
import type { BinaryResponseConfig } from "../provider/config.ts";
import { applyBodyTransforms, mergeAdapterOverrides } from "../provider/declarative.ts";
import { mergeOverridesForResolved } from "../provider/request-config.ts";
import {
  applyProviderRequestRules,
  compileProviderRequestRules,
} from "../provider/request-rules.ts";
import { prepareProviderPayload } from "../provider/request.ts";
import type { DeclarativeProvider } from "../provider/resolved.ts";
import {
  observeProviderResponse,
  providerTaskQueryError,
} from "../provider/response-observation.ts";

const binaryConfig: BinaryResponseConfig = {
  operation: "speech",
  when_request_strings: ["input"],
  when_request_absent: ["text"],
  data_path: "data.audio",
  encoding: "hex",
  request_format_path: "response_format",
  default_format: "mp3",
  upstream_format_path: "audio_setting.format",
  upstream_encoding_path: "output_format",
  reported_format_path: "extra_info.audio_format",
  formats: { mp3: "audio/mpeg", wav: "audio/wav" },
};

test("prepareProviderBinaryRequest enforces format/encoding conflicts and skips unmatched requests", () => {
  const validPayload: Record<string, unknown> = { input: "hello", response_format: "WAV" };
  prepareProviderBinaryRequest(binaryConfig, "speech", validPayload);
  expect(validPayload).toEqual({
    input: "hello",
    response_format: "WAV",
    audio_setting: { format: "wav" },
    output_format: "hex",
  });

  const matchingExisting: Record<string, unknown> = {
    input: "hello",
    response_format: "mp3",
    audio_setting: { format: "mp3" },
    output_format: "hex",
  };
  prepareProviderBinaryRequest(binaryConfig, "speech", matchingExisting);
  expect(matchingExisting.output_format).toBe("hex");

  expect(() =>
    prepareProviderBinaryRequest(binaryConfig, "speech", {
      input: "hello",
      response_format: "ogg",
    }),
  ).toThrow("Provider does not support this binary response format");
  expect(() =>
    prepareProviderBinaryRequest(binaryConfig, "speech", {
      input: "hello",
      response_format: 123,
    }),
  ).toThrow("Provider does not support this binary response format");
  expect(() =>
    prepareProviderBinaryRequest(binaryConfig, "speech", {
      input: "hello",
      response_format: "mp3",
      audio_setting: { format: "wav" },
    }),
  ).toThrow("Provider response format settings conflict");
  expect(() =>
    prepareProviderBinaryRequest(binaryConfig, "speech", {
      input: "hello",
      response_format: "mp3",
      output_format: "url",
    }),
  ).toThrow("Provider response encoding settings conflict");

  const nonStringInput: Record<string, unknown> = { input: 42 };
  prepareProviderBinaryRequest(binaryConfig, "speech", nonStringInput);
  expect(nonStringInput).toEqual({ input: 42 });

  const nativePayload: Record<string, unknown> = { input: "hi", text: "already native" };
  prepareProviderBinaryRequest(binaryConfig, "speech", nativePayload);
  expect(nativePayload).toEqual({ input: "hi", text: "already native" });
});

test("decodeProviderBinaryResponse validates hex, base64, and reported_format_path", () => {
  expect(
    decodeProviderBinaryResponse(
      binaryConfig,
      "speech",
      { input: "hi", response_format: "mp3" },
      { data: { audio: "49443303" }, extra_info: { audio_format: "MP3" } },
    ),
  ).toEqual({ bytes: Buffer.from("49443303", "hex"), contentType: "audio/mpeg" });

  for (const invalidResponse of [
    { data: { audio: "49443303" }, extra_info: { audio_format: "wav" } },
    { data: { audio: "494" } },
    { data: { audio: "zzzz" } },
    { data: { audio: "   " } },
    { data: { audio: 1234 } },
  ]) {
    expect(() =>
      decodeProviderBinaryResponse(
        binaryConfig,
        "speech",
        { input: "hi", response_format: "mp3" },
        invalidResponse,
      ),
    ).toThrow("Upstream returned invalid or mismatched binary response");
  }

  const b64Config: BinaryResponseConfig = {
    operation: "speech",
    when_request_present: ["input"],
    data_path: "audio",
    encoding: "base64",
    default_format: "wav",
    formats: { wav: "audio/wav" },
  };
  expect(
    decodeProviderBinaryResponse(
      b64Config,
      "speech",
      { input: "hi" },
      { audio: Buffer.from("RIFF").toString("base64") },
    ),
  ).toEqual({ bytes: Buffer.from("RIFF"), contentType: "audio/wav" });

  for (const invalidBase64 of ["abc", "!!!!", "", "===="]) {
    expect(() =>
      decodeProviderBinaryResponse(b64Config, "speech", { input: "hi" }, { audio: invalidBase64 }),
    ).toThrow("Upstream returned invalid or mismatched binary response");
  }
});

test("prepareProviderPayload preserves original clientBody when request_transforms drop fields needed by binary_response", () => {
  const provider: DeclarativeProvider = {
    source: "builtin",
    plugin_id: null,
    name: "binary-echo",
    version: "1.0.0",
    kind: "DECLARATIVE",
    config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: {
        speech: { path: "/v1/speech" },
      },
      request_transforms: [{ op: "drop", path: "response_format" }],
      binary_response: {
        operation: "speech",
        when_request_present: ["input"],
        data_path: "audio",
        encoding: "hex",
        request_format_path: "response_format",
        default_format: "mp3",
        upstream_format_path: "audio_setting.format",
        reported_format_path: "audio_format",
        formats: { mp3: "audio/mpeg", wav: "audio/wav" },
      },
    },
  };
  const merged = mergeOverridesForResolved(provider, "m1");
  const speechClientBody: Record<string, unknown> = {
    model: "m1",
    input: "hello",
    response_format: "wav",
  };
  const prepared = prepareProviderPayload({
    resolved: provider,
    merged,
    operation: "speech",
    upstreamProtocol: "chat",
    upstreamModel: "m1",
    clientBody: speechClientBody,
    isStream: false,
    canMutateClientBody: true,
  });
  expect(prepared.payload.response_format).toBeUndefined();
  expect(prepared.payload.audio_setting).toEqual({ format: "wav" });
  expect(speechClientBody.response_format).toBe("wav");
  expect(
    decodeProviderBinaryResponse(provider.config.binary_response, "speech", speechClientBody, {
      audio: "52494646",
      audio_format: "wav",
    }),
  ).toEqual({ bytes: Buffer.from("RIFF"), contentType: "audio/wav" });
});

test("planInferenceProbe confirmsService handles binary_response match and falls back to hasProbeResult on non-match", async () => {
  const speechProvider: DeclarativeProvider = {
    source: "builtin",
    plugin_id: null,
    name: "binary-speech",
    version: "1.0.0",
    kind: "DECLARATIVE",
    config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: { speech: { path: "/v1/speech" } },
      binary_response: binaryConfig,
    },
  };
  const binding = compileProviderBinding(speechProvider, {
    baseUrl: "https://provider.example",
    upstreamModel: "speech-1",
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });

  const binaryProbe = await planInferenceProbe(binding, "speech", new AbortController().signal, {
    sample: { input: "ping", response_format: "mp3" },
  });
  expect(
    await binaryProbe.confirmsService({
      data: { audio: "49443303" },
      extra_info: { audio_format: "mp3" },
    }),
  ).toBe(true);
  expect(await binaryProbe.confirmsService({ data: { audio: "not-hex!" } })).toBe(false);

  const nativeProbe = await planInferenceProbe(binding, "speech", new AbortController().signal, {
    sample: { text: "native ping" },
  });
  expect(await nativeProbe.confirmsService({ text: "ok" })).toBe(true);
  expect(await nativeProbe.confirmsService({ text: "" })).toBe(false);
});

test("applyBodyTransforms covers map_value, coerce_integer, build_array, and clamp edge cases", () => {
  expect(
    applyBodyTransforms({ a: "  Nova ", b: "CustomVoice", c: "   ", d: 99, existing: "keep" }, [
      {
        op: "map_value",
        from: "a",
        to: "out_a",
        case_insensitive: true,
        map: { nova: "v1" },
      },
      {
        op: "map_value",
        from: "a",
        to: "out_case_sensitive",
        case_insensitive: false,
        fallback: "default",
        default: "fallback_v",
        map: { nova: "v1" },
      },
      {
        op: "map_value",
        from: "b",
        to: "out_source",
        fallback: "source",
        default: "default_v",
        map: { nova: "v1" },
      },
      {
        op: "map_value",
        from: "c",
        to: "out_blank_source",
        fallback: "source",
        default: "default_v",
        map: { nova: "v1" },
      },
      {
        op: "map_value",
        from: "d",
        to: "out_non_string",
        fallback: "default",
        default: "default_v",
        map: { nova: "v1" },
      },
      {
        op: "map_value",
        from: "b",
        to: "out_none",
        fallback: "none",
        default: "unused",
        map: { nova: "v1" },
      },
      {
        op: "map_value",
        from: "a",
        to: "existing",
        case_insensitive: true,
        overwrite: false,
        map: { nova: "v1" },
      },
    ]),
  ).toMatchObject({
    out_a: "v1",
    out_case_sensitive: "fallback_v",
    out_source: "CustomVoice",
    out_blank_source: "default_v",
    out_non_string: "default_v",
    existing: "keep",
  });
  expect(
    applyBodyTransforms({ b: "unmapped" }, [
      { op: "map_value", from: "b", to: "out_none", fallback: "none", map: { a: "1" } },
    ]).out_none,
  ).toBeUndefined();

  expect(
    applyBodyTransforms({ s1: "4.6", s2: 4.6, blank: "  ", low: "0", high: "99", keep: 7 }, [
      { op: "coerce_integer", from: "s1", to: "rounded", min: 1, max: 10 },
      { op: "coerce_integer", from: "s2", to: "truncated", round: false, min: 1, max: 10 },
      { op: "coerce_integer", from: "blank", to: "out_blank", min: 0 },
      { op: "coerce_integer", from: "low", to: "out_low", min: 1 },
      { op: "coerce_integer", from: "high", to: "out_high", max: 10 },
      { op: "coerce_integer", from: "s1", to: "keep", overwrite: false },
    ]),
  ).toEqual({
    s1: "4.6",
    s2: 4.6,
    blank: "  ",
    low: "0",
    high: "99",
    keep: 7,
    rounded: 5,
    truncated: 4,
  });

  const buildRule = [
    {
      op: "build_array" as const,
      to: "content",
      overwrite: false,
      items: [
        { from: "prompt", template: { type: "text" }, value_path: "text" },
        {
          from: "ref",
          template: { type: "image_url" },
          value_path: "image_url.url",
          trim: true,
          optional: true,
        },
      ],
    },
  ];
  expect(applyBodyTransforms({ prompt: "dog", ref: "  https://img  " }, buildRule).content).toEqual(
    [
      { type: "text", text: "dog" },
      { type: "image_url", image_url: { url: "https://img" } },
    ],
  );
  expect(applyBodyTransforms({ prompt: "dog", ref: "   " }, buildRule).content).toEqual([
    { type: "text", text: "dog" },
  ]);
  expect(applyBodyTransforms({ ref: "https://img" }, buildRule).content).toBeUndefined();

  expect(
    applyBodyTransforms({ other: 1 }, [
      { op: "clamp", path: "speed", min: 0.5, max: 2, default: 1 },
    ]),
  ).toEqual({ other: 1, speed: 1 });
  const exactInput = parseClientJson('{"speed":1.25000000000000001}') as Record<string, unknown>;
  const clamped = applyBodyTransforms(exactInput, [
    { op: "clamp", path: "speed", to: "voice_setting.speed", min: 0.5, max: 2 },
  ]);
  expect(stringifyExact(clamped)).toContain('"speed":1.25000000000000001');
});

test("applyProviderRequestRules evaluates present, string_fields, absent (null/undefined), and array_all", () => {
  const rules = compileProviderRequestRules(
    [
      {
        match: {
          operation: "videos",
          string_fields: ["prompt"],
          present: ["meta"],
          absent: ["content"],
        },
        body_transforms: [{ op: "force_set", path: "matched_text", value: true }],
      },
      {
        match: {
          operation: "videos",
          absent: ["ratio"],
          array_all: { path: "items", field: "kind", equals: "text" },
        },
        body_transforms: [{ op: "set_default", path: "ratio", value: "16:9" }],
      },
    ],
    { scheme: "bearer" },
  );

  expect(
    applyProviderRequestRules(
      { prompt: "hello", meta: {}, content: null, items: [{ kind: "text" }] },
      rules,
      "videos",
      "m1",
    ).payload,
  ).toMatchObject({ matched_text: true, ratio: "16:9" });

  expect(
    applyProviderRequestRules(
      {
        prompt: 123,
        meta: null,
        items: [{ kind: "text" }, { kind: "image" }],
      },
      rules,
      "videos",
      "m1",
    ).payload,
  ).toEqual({ prompt: 123, meta: null, items: [{ kind: "text" }, { kind: "image" }] });
});

test("decodeRequest messagesCompat uses own properties only and toggles prefixReasoningHistory", () => {
  const baseBody = {
    model: "m1",
    max_tokens: 64,
    acme_packages: { version: 1, packages: [{ name: "cli" }] },
    thinking: { type: "enabled" },
    output_config: { effort: "high" },
    messages: [
      { role: "user", content: "Hi" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Answer" },
          { type: "thinking", thinking: "Trailing thought" },
        ],
      },
      { role: "user", content: "Follow up" },
    ],
  };
  const nonPrefix = decodeRequest(baseBody, "messages", {
    mode: "strict",
    messagesCompat: {
      envelope_field: "acme_packages",
      effort_values: ["high"],
      prefix_reasoning_history: false,
    },
  });
  expect(nonPrefix.droppedFields).toEqual(["acme_packages"]);
  expect(nonPrefix.prefixReasoningHistory).toBeUndefined();
  const nonPrefixEncoded = encodeRequest(nonPrefix, "chat", "m1", {
    mode: "strict",
    reasoningField: "reasoning_content",
  });
  expect((nonPrefixEncoded.messages as Record<string, unknown>[])[1]).toMatchObject({
    role: "assistant",
    reasoning_content: "Trailing thought",
  });

  const prefixOnly = decodeRequest(baseBody, "messages", {
    mode: "strict",
    messagesCompat: {
      envelope_field: "acme_packages",
      effort_values: ["high"],
      prefix_reasoning_history: true,
    },
  });
  expect(prefixOnly.prefixReasoningHistory).toBe(true);
  expect(() =>
    encodeRequest(prefixOnly, "chat", "m1", {
      mode: "strict",
      reasoningField: "reasoning_content",
    }),
  ).toThrow("Cross-protocol conversion cannot preserve reasoning_history");

  const protoCarrier = Object.create({
    acme_packages: { version: 1, packages: [{ name: "cli" }] },
  }) as Record<string, unknown>;
  protoCarrier.model = "m1";
  protoCarrier.max_tokens = 64;
  protoCarrier.messages = [{ role: "user", content: "Hi" }];
  const inherited = decodeRequest(protoCarrier, "messages", {
    mode: "strict",
    messagesCompat: {
      envelope_field: "acme_packages",
      effort_values: ["high"],
      prefix_reasoning_history: false,
    },
  });
  expect(inherited.droppedFields).toBeUndefined();
});

test("providerTaskQueryError and observeProviderResponse honor ok_values without shadowing task failures", () => {
  const diagnostics = { code_path: "meta.status", ok_values: [0, "OK"] };
  expect(providerTaskQueryError({ meta: { status: 0 } }, "task.err", diagnostics)).toBeUndefined();
  expect(
    providerTaskQueryError({ meta: { status: "OK" } }, "task.err", diagnostics),
  ).toBeUndefined();
  expect(providerTaskQueryError({ meta: { status: 42 } }, "task.err", diagnostics)).toEqual({
    code: "42",
  });
  expect(
    providerTaskQueryError({ meta: { status: 42 } }, "meta.status", diagnostics),
  ).toBeUndefined();

  expect(
    observeProviderResponse(
      "videos",
      { meta: { status: 0 }, task: { err: "E_GPU" } },
      undefined,
      {
        code_path: "task.err",
      },
      undefined,
      true,
    ).provider_error,
  ).toEqual({ code: "E_GPU", source: "body" });
  expect(
    observeProviderResponse(
      "chat",
      { meta: { status: 0 } },
      undefined,
      diagnostics,
      undefined,
      false,
    ).provider_error,
  ).toBeUndefined();
});

test("planChannelProbe and evaluateProbeResponse handle declarative model_list_probe and binary stream suppression", async () => {
  const provider: DeclarativeProvider = {
    source: "builtin",
    plugin_id: null,
    name: "custom-messages",
    version: "1.0.0",
    kind: "DECLARATIVE",
    config: {
      base_dialect: "anthropic_messages",
      usage_dialect: "anthropic",
      auth: { scheme: "header", header_name: "x-api-key" },
      endpoints: { messages: { path: "/v1/messages" } },
    },
  };
  const probe = await planChannelProbe(
    {
      base_url: "https://provider.example/compat/",
      adapter_config: {
        model_list_probe: {
          path: "/models",
          origin_relative: true,
          auth: { scheme: "bearer" },
        },
      },
    },
    provider,
    undefined,
    undefined,
  );
  expect(probe.url.href).toBe("https://provider.example/models");
  expect(probe.auth).toEqual({ scheme: "bearer" });

  const okEval = await evaluateProbeResponse(probe, {
    status: 200,
    ok: true,
    contentType: "application/json",
    headers: new Headers(),
    bytes: new TextEncoder().encode(JSON.stringify({ data: [{ id: "m1" }] })),
    complete: true,
    verifyConnection: true,
  });
  expect(okEval.recoverable).toBe(true);
  expect(okEval.invalidEvidence).toBe(false);

  const binaryEval = await evaluateProbeResponse(probe, {
    status: 500,
    ok: false,
    contentType: "application/vnd.amazon.eventstream",
    headers: new Headers(),
    bytes: new Uint8Array([0, 1, 2, 3]),
    complete: true,
  });
  expect(binaryEval.recoverable).toBe(false);
  expect(binaryEval.responseExcerpt).toBeUndefined();

  for (const escapePath of ["/\t/evil.example/x", "/\\evil.example/x"]) {
    await expect(
      planChannelProbe(
        {
          base_url: "https://provider.example/compat/",
          adapter_config: {
            model_list_probe: { path: escapePath, origin_relative: true },
          },
        },
        provider,
        undefined,
        undefined,
      ),
    ).rejects.toThrow("Unsafe provider relative path");
  }
});

test("compactConversationMiddle trims middle turns while preserving system prefix, first user turn, and tool_result boundaries", () => {
  const body = {
    model: "m1",
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "first-user" },
      { role: "assistant", content: "x".repeat(400) },
      { role: "user", content: [{ type: "tool_result", content: "y".repeat(400) }] },
      { role: "user", content: "latest-user" },
      { role: "assistant", content: "latest-answer" },
    ],
  };
  const compacted = compactConversationMiddle("messages", body, 220);
  expect(compacted.messages).toEqual([
    { role: "system", content: "sys" },
    { role: "user", content: "first-user" },
    { role: "user", content: "latest-user" },
    { role: "assistant", content: "latest-answer" },
  ]);
  expect(compactConversationMiddle("responses", body, 10)).toBe(body);
});

test("providerValidationSample produces valid protocol samples for conversational and non-conversational operations", () => {
  expect(providerValidationSample("responses")).toEqual({ input: "plugin validation" });
  expect(providerValidationSample("gemini")).toEqual({
    contents: [{ role: "user", parts: [{ text: "plugin validation" }] }],
  });
  expect(providerValidationSample("messages")).toEqual({
    messages: [{ role: "user", content: "plugin validation" }],
    max_tokens: 16,
  });
  expect(providerValidationSample("messages", 1024)).toEqual({
    messages: [{ role: "user", content: "plugin validation" }],
  });
  expect(providerValidationSample("speech")).toEqual({
    input: "plugin validation",
  });
  expect(providerValidationSample("images")).toEqual({ prompt: "plugin validation" });
  expect(providerValidationSample("embeddings")).toEqual({ input: "ping" });
  expect(providerValidationSample("rerank")).toEqual({
    query: "ping",
    documents: ["ping"],
    top_n: 1,
  });
});

test("playground helpers build protocol-accurate headers, forwarding bodies, example bodies, and cURL commands", () => {
  expect(playgroundProtocolHeaders("messages")).toEqual({ "anthropic-version": "2023-06-01" });
  expect(playgroundProtocolHeaders("chat")).toEqual({});

  expect(
    preparePlaygroundForwardBody(
      "gemini",
      "m1",
      { model: "ignored", stream: true, contents: [{ role: "user", parts: [{ text: "hi" }] }] },
      true,
    ),
  ).toEqual({ contents: [{ role: "user", parts: [{ text: "hi" }] }] });
  expect(
    preparePlaygroundForwardBody(
      "messages",
      "m1",
      { messages: [{ role: "user", content: "hi" }] },
      false,
    ),
  ).toEqual({ model: "m1", stream: false, messages: [{ role: "user", content: "hi" }] });

  expect(playgroundExampleBody("videos")).toMatchObject({ ratio: "16:9" });
  expect(playgroundExampleBody("rerank")).toMatchObject({ query: "你好" });

  const messagesCurl = buildPlaygroundCurl({
    url: "https://gw.example/v1/messages",
    authHeaders: { "x-api-key": "YOUR_API_KEY" },
    operation: "messages",
    model: "m1",
    systemPrompt: "be brief",
    userPrompt: "hello",
    maxTokens: 128,
    temperature: 0.5,
    stream: true,
  });
  expect(messagesCurl).toContain('-H "x-api-key: YOUR_API_KEY"');
  expect(messagesCurl).toContain('-H "anthropic-version: 2023-06-01"');
  expect(messagesCurl).toContain('"max_tokens":128');

  const geminiCurl = buildPlaygroundCurl({
    url: "https://gw.example/v1beta/models/m1:streamGenerateContent?alt=sse",
    authHeaders: { "x-goog-api-key": "YOUR_API_KEY" },
    operation: "gemini",
    model: "m1",
    userPrompt: "hello",
    stream: true,
  });
  expect(geminiCurl).toContain('-H "x-goog-api-key: YOUR_API_KEY"');
  expect(geminiCurl).toContain('"contents":');
  expect(geminiCurl).not.toContain('"model":');

  const speechCurl = buildPlaygroundCurl({
    url: "https://gw.example/v1/audio/speech",
    authHeaders: { authorization: "Bearer YOUR_API_KEY" },
    operation: "speech",
    model: "tts-1",
    userPrompt: "say hi",
    outputFile: "speech.mp3",
  });
  expect(speechCurl).toContain('-H "Authorization: Bearer YOUR_API_KEY"');
  expect(speechCurl).toContain("--output 'speech.mp3'");

  const hardenedCurl = buildPlaygroundCurl({
    url: "https://gw.example/v1/chat/completions?q=$(id)&x='1'",
    authHeaders: {
      authorization: "Bearer $GATEWAY_API_KEY",
      "x-test": 'a"b`id`$(whoami)\nX-Injected: 1',
    },
    operation: "chat",
    model: "m1",
    userPrompt: "hi",
    outputFile: "out;rm -rf /",
  });
  expect(hardenedCurl).toContain(
    "curl -X POST 'https://gw.example/v1/chat/completions?q=$(id)&x='\\''1'\\'''",
  );
  expect(hardenedCurl).toContain('-H "Authorization: Bearer $GATEWAY_API_KEY"');
  expect(hardenedCurl).toContain('-H "x-test: a\\"b\\`id\\`\\$(whoami)X-Injected: 1"');
  expect(hardenedCurl).toContain("--output 'out;rm -rf /'");
});

test("symptom: mergeAdapterOverrides drops base pricing_attribute_paths when override contains explicit undefined", () => {
  const merged = mergeAdapterOverrides(
    {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: { chat: { path: "/v1/chat/completions" } },
      pricing_attribute_paths: {
        voice: "voice_setting.voice_id",
        aspect_ratio: "ratio",
      },
    },
    {
      pricing_attribute_paths: {
        voice: undefined,
        quality: "quality_tier",
      } as unknown as Record<"voice" | "quality", string>,
    },
    {
      pricing_attribute_paths: {
        aspect_ratio: "video.aspect",
      },
    },
  );
  expect(merged.pricing_attribute_paths).toEqual({
    voice: ["voice_setting", "voice_id"],
    aspect_ratio: ["video", "aspect"],
    quality: ["quality_tier"],
  });
});
