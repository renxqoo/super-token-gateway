import { expect, test } from "bun:test";
import { previewProviderRequest } from "../preview.ts";
import {
  applyBodyTransforms,
  describeProviderError,
  mergeAdapterOverrides,
} from "../provider/declarative.ts";
import {
  observeProviderResponse,
  providerTaskQueryError,
} from "../provider/response-observation.ts";
import { mergeOverridesForResolved } from "../provider/request-config.ts";
import { prepareProviderPayload } from "../provider/request.ts";
import {
  createProviderRelayStream,
  evaluateErrorRules,
  isKnownRequestParameter,
  parseClientJson,
  parseProviderJson,
  type DeclarativeProvider,
  type MessagesCompatConfig,
  stringifyExact,
  type DeclarativeProviderConfig,
} from "../index.ts";

const config: DeclarativeProviderConfig = {
  base_dialect: "openai_chat",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { speech: { path: "/speak" } },
};
const path = "meta.status";
const statuses = [
  ["0", 0, true],
  ["-0.0", 0, true],
  ["1e-325", 0, false],
  ["10e-1", 1, true],
  ["0.99999999999999999", 1, false],
  ["1.00000000000000001", 1, false],
  ["1004.00000000000001", 1004, false],
] as const;

test.each(statuses)(
  "rounded status %s must not impersonate an exact error or success code",
  (source, code, exact) => {
    const body = parseProviderJson(`{"meta":{"status":${source}}}`) as Record<string, unknown>;
    const diagnostics = { code_path: path, ok_values: [code], summaries: { [code]: "known" } };
    for (const condition of [{ equals: code }, { in: [code] }]) {
      const error = evaluateErrorRules(200, body, [
        { path, ...condition, retry_kind: "client_error", execution: "NOT_EXECUTED" },
      ]);
      if (exact) {
        expect(error?.execution).toBe("NOT_EXECUTED");
        expect(String(error?.code)).toBe(String(code));
      } else expect(error).toBeNull();
    }
    const mismatch = evaluateErrorRules(200, body, [
      { path, not_equals: code, retry_kind: "retryable" },
    ]);
    if (exact) expect(mismatch).toBeNull();
    else expect(mismatch).toEqual({ retry_kind: "retryable", rule_index: 0 });
    expect(providerTaskQueryError(body, undefined, diagnostics)).toEqual(exact ? undefined : {});
    const observation = observeProviderResponse("videos", body, undefined, diagnostics);
    expect(observation.upstream_business_code).toBe(exact ? String(code) : undefined);
    expect(observation.provider_error).toEqual(exact ? undefined : { source: "body" });
    expect(describeProviderError(diagnostics, undefined, body)?.summary).toBe(
      exact ? "known" : undefined,
    );
  },
);

test.each(statuses)(
  "standard error envelopes must never report a rounded provider code for %s",
  (source, code, exact) => {
    for (const envelope of [
      `{"error":{"code":${source}}}`,
      `{"error":{"status":${source}}}`,
      `{"code":${source}}`,
      `{"response":{"error":{"code":${source}}}}`,
    ]) {
      const body = parseProviderJson(envelope) as Record<string, unknown>;
      const error = observeProviderResponse(
        "responses",
        body,
        undefined,
        undefined,
        undefined,
        true,
      );
      expect(error.provider_error, envelope).toEqual({
        source: "body",
        ...(exact && { code: String(code) }),
      });
      if (envelope.startsWith('{"error":{"code"'))
        expect(providerTaskQueryError(body, undefined)).toEqual(
          exact ? { code: String(code) } : {},
        );
    }
  },
);

test.each(statuses)(
  "a media stream with status %s only completes on exact equality",
  (source, code, exact) => {
    const overrides = mergeAdapterOverrides({
      ...config,
      media_stream_terminal: { path, equals: code },
    });
    const relay = createProviderRelayStream("speech", "custom", overrides, 200);
    relay.observe({
      event: "message",
      id: "",
      wire: "",
      data: `{"meta":{"status":${source}},"audio":"AQID"}`,
    });
    if (exact) relay.assertComplete(false);
    else
      expect(() => relay.assertComplete(false)).toThrow(
        expect.objectContaining({ code: "stream_interrupted" }),
      );
  },
);

test.each(statuses)(
  "delete_if_equals must retain a distinct exact value %s",
  (source, code, exact) => {
    const raw = `{"meta":{"status":${source}}}`;
    const body = parseClientJson(raw) as Record<string, unknown>;
    const result = applyBodyTransforms(body, [{ op: "delete_if_equals", path, value: code }]);
    expect(stringifyExact(result)).toBe(exact ? '{"meta":{}}' : raw);
  },
);

test("diagnostic headers do not erase inherited business status checks or transfer them to another path", () => {
  const provider = { ...config, error_diagnostics: { code_path: path, ok_values: [0] } };
  const header = { error_diagnostics: { request_id_header: "x-run-request-id" } };
  const body = { meta: { status: 7 }, other: 7 };
  for (const layer of ["channel", "route"]) {
    const merged = mergeAdapterOverrides(
      provider,
      layer === "channel" ? header : undefined,
      layer === "route" ? header : undefined,
    );
    expect(providerTaskQueryError(body, undefined, merged.error_diagnostics)).toEqual({
      code: "7",
    });
    expect(providerTaskQueryError(body, path, merged.error_diagnostics)).toBeUndefined();
  }
  const changed = mergeAdapterOverrides(provider, header, {
    error_diagnostics: { code_path: "other" },
  });
  expect(providerTaskQueryError(body, undefined, changed.error_diagnostics)).toBeUndefined();
});

test("decimal video durations must not cross a rounding or truncation boundary in binary floating point", () => {
  for (const whole of [0, 1, 4, 59, 9999]) {
    for (const sign of [1, -1]) {
      for (const [fraction, delta] of [
        ["4999999999999999999", 0],
        ["5000000000000000000", sign > 0 ? 1 : 0],
        ["5000000000000000001", 1],
        ["9999999999999999999", 1],
      ] as const) {
        const decimal = `${sign < 0 ? "-" : ""}${whole}.${fraction}`;
        for (const source of [
          decimal,
          JSON.stringify(decimal),
          BigInt(decimal.replace(".", "")) + "e-19",
        ]) {
          const body = parseClientJson(`{"video":{"seconds":${source}}}`) as Record<
            string,
            unknown
          >;
          const result = applyBodyTransforms(body, [
            { op: "coerce_integer", from: "video.seconds", to: "rounded" },
            { op: "coerce_integer", from: "video.seconds", to: "truncated", round: false },
          ]);
          expect(result.rounded, source).toBe(sign * (whole + delta) || 0);
          expect(result.truncated, source).toBe(sign * whole || 0);
        }
      }
    }
  }
});

test("numeric and textual inputs outside the safe integer interval must both be ignored", () => {
  for (const sign of ["", "-"]) {
    for (const suffix of ["", ".00000001"]) {
      const decimal = sign + "9007199254740991" + suffix;
      for (const source of [decimal, JSON.stringify(decimal)]) {
        const body = parseClientJson(`{"seconds":${source}}`) as Record<string, unknown>;
        const result = applyBodyTransforms(body, [
          { op: "coerce_integer", from: "seconds", to: "duration" },
        ]);
        expect(result.duration, source).toBe(
          suffix ? undefined : (sign ? -1 : 1) * Number.MAX_SAFE_INTEGER,
        );
      }
    }
  }
});

const baseUrl = "https://provider.example";
const upstreamModel = "test-model";
const provider: DeclarativeProvider = {
  name: "fixture",
  version: "1.0.0",
  source: "builtin",
  plugin_id: null,
  kind: "DECLARATIVE",
  config,
};

const compatRequest = {
  resolved: {
    ...provider,
    config: {
      ...config,
      endpoints: { messages: { path: "/v1/chat/completions" } },
      reasoning_field: "thought",
      messages_compat: {
        envelope_field: "acme_packages",
        effort_values: ["high"],
        prefix_reasoning_history: true,
      },
    },
  },
  baseUrl,
  operation: "messages" as const,
  upstreamModel,
  stream: false,
  clientBody: {
    max_tokens: 64,
    acme_packages: { version: 1, packages: [{ name: "cli" }] },
    thinking: { type: "enabled" },
    output_config: { effort: "high" },
    messages: [
      { role: "user", content: "Question" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Prior" },
          { type: "text", text: "Answer" },
        ],
      },
      { role: "user", content: "Next" },
    ],
  },
};

function prepareMessages(
  clientBody: Record<string, unknown>,
  overrides: Partial<MessagesCompatConfig> = {},
  conversionMode: "strict" | "compat" = "strict",
) {
  const { resolved, operation, upstreamModel } = compatRequest;
  return prepareProviderPayload({
    resolved,
    merged: mergeOverridesForResolved(resolved, upstreamModel, undefined, {
      messages_compat: { ...resolved.config.messages_compat, ...overrides },
    }),
    operation,
    upstreamModel,
    upstreamProtocol: "chat",
    conversionMode,
    isStream: false,
    clientBody,
  });
}

const trailingHistory = [
  { role: "user", content: "Hi" },
  {
    role: "assistant",
    content: [
      { type: "text", text: "Answer" },
      { type: "thinking", thinking: "Trailing thought" },
    ],
  },
  { role: "user", content: "Follow up" },
];

test("Messages compatibility limits trailing reasoning only when prefix history is required", () => {
  const clientBody = { ...compatRequest.clientBody, messages: trailingHistory };
  const prepared = prepareMessages(clientBody, { prefix_reasoning_history: false });
  expect(prepared.droppedFields).toEqual(["acme_packages"]);
  expect(prepared.payload).not.toHaveProperty("acme_packages");
  expect(prepared.payload.reasoning_effort).toBe("high");
  expect(prepared.payload.messages).toContainEqual({
    role: "assistant",
    content: [{ type: "text", text: "Answer" }],
    thought: "Trailing thought",
  });
  expect(() => prepareMessages(clientBody)).toThrow(
    "Cross-protocol conversion cannot preserve reasoning_history",
  );
});

test("inherited package inventory cannot enable thinking without a budget", () => {
  const { acme_packages, thinking, output_config, ...body } = compatRequest.clientBody;
  const inherited = Object.assign(Object.create({ acme_packages }), body);
  const prepared = prepareMessages(inherited);
  expect(prepared.droppedFields).toEqual([]);
  expect(prepared.payload).not.toHaveProperty("reasoning_effort");
  Object.assign(inherited, { thinking, output_config });
  expect(() => prepareMessages(inherited)).toThrow(
    "Cross-protocol conversion cannot preserve thinking.budget_tokens",
  );
  expect(prepareMessages(compatRequest.clientBody).payload.reasoning_effort).toBe("high");
});

test("reserved envelope names cannot make ordinary metadata configure effort or history", () => {
  const knownFields = [
    "model",
    "messages",
    "system",
    "tools",
    "tool_choice",
    "max_tokens",
    "temperature",
    "top_p",
    "top_k",
    "thinking",
    "metadata",
    "output_config",
    "stream",
  ];
  const body = {
    model: upstreamModel,
    messages: trailingHistory,
    max_tokens: 16,
    metadata: { reasoning_effort: "high" },
  };
  for (const field of knownFields) {
    expect(isKnownRequestParameter(field), field).toBe(true);
  }
  for (const field of [...knownFields, "__proto__", "constructor", "prototype"]) {
    const prepared = prepareMessages(body, { envelope_field: field }, "compat");
    expect(prepared.payload, field).not.toHaveProperty("reasoning_effort");
    expect(prepared.payload.messages, field).toContainEqual({
      role: "assistant",
      content: [{ type: "text", text: "Answer" }],
      thought: "Trailing thought",
    });
    expect(prepared.droppedFields, field).toEqual(["metadata"]);
  }
});

test.each([
  "metadata",
  "input",
  "__proto__",
  "constructor",
  "prototype",
  "acme.packages",
  "bad key",
])(
  "Messages compatibility cannot discard a reserved or unsafe field %s even with a valid inventory",
  (field) => {
    const { acme_packages, ...body } = compatRequest.clientBody;
    expect(() =>
      prepareMessages({ ...body, [field]: acme_packages }, { envelope_field: field }),
    ).toThrow(`Cross-protocol conversion cannot preserve ${field}`);
  },
);

test("Messages compatibility requires the configured effort for thinking without a budget", () => {
  expect(() => prepareMessages(compatRequest.clientBody, { effort_values: ["low"] })).toThrow(
    "Cross-protocol conversion cannot preserve thinking.budget_tokens",
  );
});

test("Messages conversion must not replace Chat content, role or tool fields with reasoning history", async () => {
  const result = await previewProviderRequest(compatRequest);
  expect(result.prepared_request.body.messages).toContainEqual({
    role: "assistant",
    content: [{ type: "text", text: "Answer" }],
    thought: "Prior",
  });
  const { resolved } = compatRequest;
  for (const field of ["content", "role", "tool_calls", "refusal", "tool_call_id", "name"]) {
    await expect(
      previewProviderRequest({
        ...compatRequest,
        resolved: { ...resolved, config: { ...resolved.config, reasoning_field: field } },
      }),
    ).rejects.toMatchObject({ code: "invalid_provider_config" });
  }
});

test("strict Messages conversion must reject inventory versions that round to one", async () => {
  for (const version of ["1", "10e-1", "1.00000000000000001", "0.99999999999999999", "2"]) {
    const raw = JSON.stringify(compatRequest.clientBody).replace(
      '"version":1',
      '"version":' + version,
    );
    const request = previewProviderRequest({
      ...compatRequest,
      clientBody: parseClientJson(raw) as Record<string, unknown>,
    });
    if (version === "1" || version === "10e-1") {
      expect((await request).prepared_request.body.reasoning_effort).toBe("high");
    } else {
      await expect(request).rejects.toMatchObject({ status: 422, code: "conversion_loss" });
    }
  }
});

const binaryRequest = {
  resolved: {
    ...provider,
    config: {
      ...config,
      endpoints: { speech: { path: "/speak" } },
      binary_response: {
        operation: "speech" as const,
        data_path: "data.audio",
        encoding: "hex" as const,
        default_format: "wav",
        formats: { wav: "audio/wav", mp3: "audio/mpeg" },
        request_format_path: "response_format",
        upstream_format_path: "audio.format",
        upstream_encoding_path: "audio.encoding",
        reported_format_path: "data.format",
      },
    },
  },
  baseUrl,
  operation: "speech" as const,
  upstreamModel,
  stream: false,
  clientBody: { input: "hi", response_format: "wav" },
};

test.each([
  ["audio.format", "mp3"],
  ["audio.encoding", "base64"],
] as const)(
  "conditional rules must not lose the negotiated binary setting %s",
  async (path, value) => {
    const preview = (op: "drop" | "force_set") =>
      previewProviderRequest({
        ...binaryRequest,
        routeAdapterOverrides: {
          request_rules: [
            {
              match: { fields: { "audio.format": "wav" } },
              body_transforms: [op === "drop" ? { op, path } : { op, path, value }],
            },
          ],
        },
      });
    await expect(preview("force_set")).rejects.toMatchObject({
      status: 422,
      code: "unsupported_capability",
    });
    expect((await preview("drop")).prepared_request.body.audio).toEqual({
      format: "wav",
      encoding: "hex",
    });
  },
);

test("binary settings cannot overwrite scalar request fields or each other", async () => {
  const { resolved } = binaryRequest;
  const preview = (upstream_format_path: string, upstream_encoding_path: string) =>
    previewProviderRequest({
      ...binaryRequest,
      resolved: {
        ...resolved,
        config: {
          ...resolved.config,
          binary_response: {
            ...resolved.config.binary_response,
            upstream_format_path,
            upstream_encoding_path,
          },
        },
      },
    });
  expect((await preview("audio.format", "audio.encoding")).prepared_request.body).toMatchObject({
    model: upstreamModel,
    input: "hi",
    audio: { format: "wav", encoding: "hex" },
  });
  for (const field of ["model", "input", "response_format"]) {
    await expect(preview(field + ".format", "audio.encoding")).rejects.toMatchObject({
      status: 422,
      code: "unsupported_capability",
    });
  }
  await expect(preview("audio", "audio.encoding")).rejects.toMatchObject({
    code: "invalid_provider_config",
  });
});

test("a malformed binary result cannot pass a successful provider preview", async () => {
  for (const encoding of ["hex", "base64"] as const) {
    const { resolved } = binaryRequest;
    const sample = (audio: string, format: string) =>
      previewProviderRequest({
        ...binaryRequest,
        resolved: {
          ...resolved,
          config: {
            ...resolved.config,
            binary_response: { ...resolved.config.binary_response, encoding },
          },
        },
        mockUpstreamResponse: { status: 200, body: { data: { audio, format } } },
      });
    const valid = encoding === "hex" ? "52494646" : "UklGRg==";
    expect((await sample(valid, "wav")).decoded_response?.status).toBe(200);
    for (const [audio, format] of [
      ["abc", "wav"],
      [valid, "mp3"],
    ] as const) {
      await expect(sample(audio, format)).rejects.toMatchObject({
        status: 502,
        code: "invalid_upstream",
      });
    }
  }
});
