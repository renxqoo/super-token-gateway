import { binaryResponseOperations, operations } from "@gateway/ai/values";
import { expect, test } from "bun:test";
import {
  channelAdapterConfigSchema,
  completeDeclarativeProviderConfigSchema,
  declarativeProviderConfigSchema,
  previewProviderSchema,
  routeAdapterOverridesSchema,
  wasmProviderConfigSchema,
} from "../index.ts";
import {
  binaryResponseSchema,
  bodyTransformRuleSchema,
  messagesCompatSchema,
  providerErrorDiagnosticsSchema,
  requestRuleSchema,
} from "../provider-rule-schemas.ts";

const minimalProvider = {
  base_dialect: "openai_chat" as const,
  usage_dialect: "openai" as const,
  auth: { scheme: "bearer" as const },
  endpoints: { chat: { path: "/v1/chat/completions" } },
};

const sampleUuid = "00000000-0000-4000-8000-000000000001";

test("messagesCompatSchema accepts valid custom envelopes and rejects prototype or standard protocol fields", () => {
  expect(
    messagesCompatSchema.safeParse({
      envelope_field: "acme_client_packages",
      effort_values: ["low", "high", "max"],
      prefix_reasoning_history: true,
    }).success,
  ).toBe(true);

  for (const forbidden of [
    "__proto__",
    "constructor",
    "prototype",
    "messages",
    "metadata",
    "model",
    "tools",
    "thinking",
    "system",
  ]) {
    expect(
      messagesCompatSchema.safeParse({
        envelope_field: forbidden,
        effort_values: ["high"],
        prefix_reasoning_history: false,
      }).success,
      forbidden,
    ).toBe(false);
  }

  expect(
    messagesCompatSchema.safeParse({
      envelope_field: "acme_packages",
      effort_values: [],
      prefix_reasoning_history: true,
    }).success,
  ).toBe(false);
});

test.each(["speech", "music"])(
  "binary %s must be readable as audio with distinct settings",
  (operation) => {
    const config = {
      operation,
      data_path: "result.bytes",
      reported_format_path: "result.format",
      encoding: "hex",
      default_format: "wav",
      upstream_format_path: "audio.format",
      upstream_encoding_path: "audio.encoding",
      formats: { wav: "audio/wav", pcm: "application/octet-stream" },
    };
    expect(binaryResponseSchema.safeParse(config).success).toBe(true);
    for (const conflict of [
      { formats: { wav: "application/json" } },
      { formats: { wav: "audio/wav", pcm: "text/plain" } },
      { upstream_format_path: "audio" },
      { upstream_encoding_path: "audio" },
      { upstream_format_path: "audio.encoding" },
      { reported_format_path: "result" },
      { reported_format_path: "result.bytes.format" },
    ]) {
      expect(
        binaryResponseSchema.safeParse({ ...config, ...conflict }).success,
        JSON.stringify(conflict),
      ).toBe(false);
    }
  },
);

test("binaryResponseSchema enforces formats membership, MIME format, and safe paths", () => {
  const valid = {
    operation: "speech" as const,
    when_request_strings: ["input"],
    when_request_absent: ["text"],
    data_path: "data.audio",
    encoding: "hex" as const,
    request_format_path: "response_format",
    default_format: "mp3",
    upstream_format_path: "audio_setting.format",
    upstream_encoding_path: "output_format",
    reported_format_path: "extra_info.audio_format",
    formats: { mp3: "audio/mpeg", wav: "audio/wav" },
  };
  expect(binaryResponseSchema.safeParse(valid).success).toBe(true);

  expect(binaryResponseSchema.safeParse({ ...valid, default_format: "ogg" }).success).toBe(false);
  expect(
    binaryResponseSchema.safeParse({
      ...valid,
      formats: { mp3: "audio/mpeg; charset=utf-8" },
    }).success,
  ).toBe(false);
  expect(binaryResponseSchema.safeParse({ ...valid, formats: { mp3: "invalid" } }).success).toBe(
    false,
  );
  expect(binaryResponseSchema.safeParse({ ...valid, formats: {} }).success).toBe(false);
  expect(binaryResponseSchema.safeParse({ ...valid, data_path: "__proto__.audio" }).success).toBe(
    false,
  );
});

test("providerErrorDiagnosticsSchema requires code_path whenever ok_values is declared", () => {
  expect(
    providerErrorDiagnosticsSchema.safeParse({
      code_path: "base_resp.status_code",
      ok_values: [0, "0"],
    }).success,
  ).toBe(true);
  expect(
    providerErrorDiagnosticsSchema.safeParse({
      request_id_header: "x-request-id",
      ok_values: [0],
    }).success,
  ).toBe(false);
  expect(
    providerErrorDiagnosticsSchema.safeParse({
      code_path: "status.code",
      ok_values: [],
    }).success,
  ).toBe(false);
});

test("bodyTransformRuleSchema validates bounds on clamp/coerce_integer and safe templates on build_array", () => {
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "clamp",
      path: "speed",
      to: "voice_setting.speed",
      min: 0.5,
      max: 2,
      default: 1,
      overwrite: false,
    }).success,
  ).toBe(true);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "clamp",
      path: "speed",
      min: 2,
      max: 0.5,
    }).success,
  ).toBe(false);

  expect(
    bodyTransformRuleSchema.safeParse({
      op: "coerce_integer",
      from: "seconds",
      to: "duration",
      min: 10,
      max: 5,
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "coerce_integer",
      from: "seconds",
      to: "duration",
      min: 1,
      max: 10,
      round: false,
    }).success,
  ).toBe(true);

  expect(
    bodyTransformRuleSchema.safeParse({
      op: "map_value",
      from: "size",
      to: "ratio",
      map: {},
    }).success,
  ).toBe(false);

  expect(
    bodyTransformRuleSchema.safeParse({
      op: "build_array",
      to: "content",
      items: [
        {
          from: "prompt",
          template: { type: "text" },
          value_path: "text",
        },
      ],
    }).success,
  ).toBe(true);

  const prototypeTemplate = JSON.parse('{"nested":{"constructor":{"polluted":true}}}');
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "build_array",
      to: "content",
      items: [
        {
          from: "prompt",
          template: prototypeTemplate,
          value_path: "text",
        },
      ],
    }).success,
  ).toBe(false);

  expect(
    bodyTransformRuleSchema.safeParse({
      op: "build_array",
      to: "content",
      items: [
        {
          from: "prompt",
          template: { a: { b: { c: { d: { e: "too-deep" } } } } },
          value_path: "text",
        },
      ],
    }).success,
  ).toBe(false);
});

test("requestRuleSchema and provider schemas support new match predicates, allow 32 rules, and reject legacy media_dialect", () => {
  expect(
    requestRuleSchema.safeParse({
      match: {},
      body_transforms: [{ op: "drop", path: "unused" }],
    }).success,
  ).toBe(false);

  for (const match of [
    { present: ["input"] },
    { string_fields: ["prompt"] },
    { absent: ["content"] },
    { array_all: { path: "content", field: "type", equals: "text" } },
  ]) {
    expect(
      requestRuleSchema.safeParse({
        match,
        body_transforms: [{ op: "set_default", path: "flag", value: true }],
      }).success,
    ).toBe(true);
  }

  const rule = {
    match: { operation: "speech" as const, string_fields: ["input"] },
    body_transforms: [{ op: "drop" as const, path: "instructions" }],
  };
  expect(
    declarativeProviderConfigSchema.safeParse({
      ...minimalProvider,
      request_rules: Array.from({ length: 32 }, () => rule),
    }).success,
  ).toBe(true);
  expect(
    declarativeProviderConfigSchema.safeParse({
      ...minimalProvider,
      request_rules: Array.from({ length: 33 }, () => rule),
    }).success,
  ).toBe(false);

  expect(
    declarativeProviderConfigSchema.safeParse({
      ...minimalProvider,
      media_dialect: "minimax",
    }).success,
  ).toBe(false);
  expect(
    channelAdapterConfigSchema.safeParse({
      media_dialect: "minimax",
    }).success,
  ).toBe(false);

  expect(
    channelAdapterConfigSchema.safeParse({
      model_list_probe: {
        path: "/models",
        origin_relative: true,
        auth: { scheme: "bearer" },
      },
    }).success,
  ).toBe(true);
  for (const unsafePath of [
    "https://evil.test/models",
    "//evil.test/models",
    "/../secret",
    "/models#frag",
    "/\t/evil.test/models",
    "/\\evil.test/models",
  ]) {
    expect(
      channelAdapterConfigSchema.safeParse({
        model_list_probe: { path: unsafePath },
      }).success,
      unsafePath,
    ).toBe(false);
  }
});

test("completeDeclarativeProviderConfigSchema blocks conditional request rules that override auth headers", () => {
  const headerAuthProvider = {
    ...minimalProvider,
    auth: { scheme: "header" as const, header_name: "X-Vendor-Token" },
  };
  expect(
    completeDeclarativeProviderConfigSchema.safeParse({
      ...headerAuthProvider,
      request_rules: [
        {
          match: { operation: "chat" },
          headers: { "x-vendor-feature": "beta" },
        },
      ],
    }).success,
  ).toBe(true);
  expect(
    completeDeclarativeProviderConfigSchema.safeParse({
      ...headerAuthProvider,
      request_rules: [
        {
          match: { operation: "chat" },
          headers: { "x-vendor-token": "forged" },
        },
      ],
    }).success,
  ).toBe(false);
});

test("wasmProviderConfigSchema enforces adapt_request and dialect requirements for client request_input", () => {
  const baseWasm = {
    base_dialect: "openai_chat" as const,
    usage_dialect: "openai" as const,
    auth: { scheme: "bearer" as const },
    hooks: ["adapt_request" as const],
  };
  expect(wasmProviderConfigSchema.safeParse(baseWasm).success).toBe(true);
  expect(
    wasmProviderConfigSchema.safeParse({
      ...baseWasm,
      hooks: ["adapt_response"],
    }).success,
  ).toBe(false);
  expect(
    wasmProviderConfigSchema.safeParse({
      ...baseWasm,
      base_dialect: "passthrough",
      request_input: "client",
    }).success,
  ).toBe(false);
});

test("model list probes belong to channels and providers and cannot be silently ignored on a route", () => {
  for (const probe of [{ path: "/models" }, { path: "/catalog", auth: { scheme: "bearer" } }]) {
    const overrides = { model_list_probe: probe };
    expect(channelAdapterConfigSchema.safeParse(overrides).success).toBe(true);
    expect(
      completeDeclarativeProviderConfigSchema.safeParse({ ...minimalProvider, ...overrides })
        .success,
    ).toBe(true);
    expect(routeAdapterOverridesSchema.safeParse(overrides).success).toBe(false);
  }
});

test("routeAdapterOverridesSchema and previewProviderSchema enforce shared override and XOR constraints", () => {
  const routeOverrides = routeAdapterOverridesSchema.parse({
    tokenizer: { plugin_id: sampleUuid },
  });
  expect(routeOverrides.tokenizer).toEqual({ plugin_id: sampleUuid, mode: "shadow" });
  expect(
    routeAdapterOverridesSchema.safeParse({
      tokenizer: { plugin_id: "not-a-uuid", mode: "shadow" },
    }).success,
  ).toBe(false);

  const validPreview = {
    provider: "openai",
    base_url: "https://api.example.test/v1",
    upstream_model: "model-alpha",
    probe_sample: true as const,
  };
  expect(previewProviderSchema.safeParse(validPreview).success).toBe(true);
  expect(
    previewProviderSchema.safeParse({
      ...validPreview,
      adapter_version_id: sampleUuid,
    }).success,
  ).toBe(false);
  expect(
    previewProviderSchema.safeParse({
      ...validPreview,
      client_body: { model: "model-alpha" },
    }).success,
  ).toBe(false);
  expect(
    previewProviderSchema.safeParse({
      ...validPreview,
      channel_adapter_config: { model_list_probe: { path: "/\t/evil" } },
    }).success,
  ).toBe(false);
});

test("property: binaryResponseSchema accepts exactly binaryResponseOperations and rejects all other operations", () => {
  const allowed = new Set<string>(binaryResponseOperations);
  for (const op of operations) {
    const res = binaryResponseSchema.safeParse({
      operation: op,
      when_request_present: ["input"],
      data_path: "data.audio",
      encoding: "hex",
      default_format: "mp3",
      formats: { mp3: "audio/mpeg" },
    });
    expect(res.success, op).toBe(allowed.has(op));
  }
});

test("property: safeRegexSchema rejects nested quantifiers, quantified alternations, quantified optionals, and backreferences while accepting flat patterns", () => {
  const makeRule = (regex: string) => ({
    ...minimalProvider,
    error_rules: [{ path: "error.message", regex, retry_kind: "retryable" as const }],
  });
  const dangerous = [
    "(a+)+",
    "((a)+)+",
    "(((a)+)+)+",
    "(a*)*",
    "(a{1,5})+",
    "(a{2,})*",
    "(a|a)+",
    "(a|ab)*",
    "((a|b))+",
    "(a?)+",
    "(?:a+)+",
    "([a-z]+){2,10}",
    "(\\w+)\\1",
    "(foo)(bar)\\2",
    "(?<a>.+)\\k<a>",
    "^(?<a>a+)\\k<a>+b$",
    ".*a.*a.*a.*a.*b",
    "a**",
    "[unterminated",
  ];
  for (const pattern of dangerous) {
    expect(declarativeProviderConfigSchema.safeParse(makeRule(pattern)).success, pattern).toBe(
      false,
    );
  }

  const safe = [
    "rate_limit|overloaded|quota_exceeded",
    "^ERR_[A-Z0-9_]{1,32}$",
    "code\\s*[:=]\\s*(?:429|503)",
    "\\(parenthesized\\)+literal",
    "[a+b*c?]+",
    "^(?:foo|bar)_[0-9]+$",
  ];
  for (const pattern of safe) {
    expect(declarativeProviderConfigSchema.safeParse(makeRule(pattern)).success, pattern).toBe(
      true,
    );
  }
});

test("symptom: bodyTransformRuleSchema rejects out-of-range clamp defaults, in-place clamp overwrite=false, defaultless map_value fallback, and case-insensitive key collisions", () => {
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "clamp",
      path: "speed",
      min: 0.5,
      max: 2,
      default: 5,
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "clamp",
      path: "speed",
      min: 0.5,
      max: 2,
      default: 0.1,
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "clamp",
      path: "speed",
      min: 0.5,
      max: 2,
      overwrite: false,
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "clamp",
      path: "speed",
      to: "speed",
      min: 0.5,
      max: 2,
      overwrite: false,
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "map_value",
      from: "voice",
      to: "voice_id",
      fallback: "default",
      map: { alloy: "v1" },
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "map_value",
      from: "voice",
      to: "voice_id",
      case_insensitive: true,
      map: { Nova: "v1", nova: "v2" },
    }).success,
  ).toBe(false);
  expect(
    bodyTransformRuleSchema.safeParse({
      op: "map_value",
      from: "voice",
      to: "voice_id",
      case_insensitive: true,
      map: { Nova: "v1", Alloy: "v2" },
    }).success,
  ).toBe(true);
});

test("symptom: completeDeclarativeProviderConfigSchema rejects messages_compat without single-segment reasoning_field and encoded path escapes", () => {
  const compat = {
    envelope_field: "acme_packages",
    effort_values: ["low", "high"] as const,
    prefix_reasoning_history: true,
  };
  for (const reasoning_field of [
    "content",
    "role",
    "tool_calls",
    "tool_call_id",
    "name",
    "refusal",
    "annotations",
    "logprobs",
  ]) {
    expect(
      completeDeclarativeProviderConfigSchema.safeParse({
        ...minimalProvider,
        reasoning_field,
        messages_compat: compat,
      }).success,
      reasoning_field,
    ).toBe(false);
  }
  expect(
    completeDeclarativeProviderConfigSchema.safeParse({
      ...minimalProvider,
      messages_compat: compat,
    }).success,
  ).toBe(false);
  expect(
    completeDeclarativeProviderConfigSchema.safeParse({
      ...minimalProvider,
      reasoning_field: "nested.reasoning",
      messages_compat: compat,
    }).success,
  ).toBe(false);
  expect(
    completeDeclarativeProviderConfigSchema.safeParse({
      ...minimalProvider,
      reasoning_field: "reasoning_content",
      messages_compat: compat,
    }).success,
  ).toBe(true);

  for (const encodedEscape of ["/%2e%2e/secret", "/%5c/evil", "/models%00x"]) {
    expect(
      channelAdapterConfigSchema.safeParse({
        model_list_probe: { path: encodedEscape },
      }).success,
      encodedEscape,
    ).toBe(false);
  }
});

test("provider, channel and route validate per-protocol image bounds and endpoint scope", () => {
  const valid = {
    max_tokens_per_image: 700,
    endpoints: ["https://vision.example.test/v1/chat/completions"],
  };
  const accepts = (chat: unknown) => {
    const model_profile = { input_image_tokens: { chat } };
    return [
      declarativeProviderConfigSchema.safeParse({
        ...minimalProvider,
        model_profiles: { vision: model_profile },
      }),
      channelAdapterConfigSchema.safeParse({ model_profile }),
      routeAdapterOverridesSchema.safeParse({ model_profile }),
    ].map((result) => result.success);
  };
  expect(accepts(valid)).toEqual([true, true, true]);
  for (const bad of [
    ...[0, -1, 1.5, 2147483648].map((max_tokens_per_image) => ({ max_tokens_per_image })),
    ...[
      [],
      ["http://vision.test/api"],
      ["https://user@vision.test/api"],
      ["https://vision.test/v1/../api"],
      ["https://vision.test/api?q=1"],
    ].map((endpoints) => ({ ...valid, endpoints })),
    { ...valid, client: "only" },
  ])
    expect(accepts(bad), JSON.stringify(bad)).toEqual([false, false, false]);
});
