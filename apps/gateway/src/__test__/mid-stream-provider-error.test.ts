import { expect, test } from "bun:test";
import type { ProviderRetryKind } from "@gateway/ai";
import type { InferenceAttemptWrite, InferenceRequestLog } from "@gateway/ledger";
import { invokeInference } from "./proxy-response-harness.ts";
import { chat, jsonFrames, options, sourceFrames } from "./conversation-moderation-fixture.ts";

const paths = ["translated", "wasm"] as const;

function midStreamRejection(
  path: (typeof paths)[number],
  kind: ProviderRetryKind,
  circuitFailures?: number,
) {
  const upstream = sourceFrames([
    chat({ content: "prefix" }),
    { vendor_code: "rejected", vendor_message: "rejected by vendor", retry_after: 30 },
  ]);
  return invokeInference(upstream, {
    ...options,
    ...(circuitFailures === undefined ? {} : { circuitFailures }),
    ...(path === "translated"
      ? {
          overrides: {
            error_rules: [
              {
                path: "vendor_code",
                equals: "rejected",
                retry_kind: kind,
                message_path: "vendor_message",
                retry_after_path: "retry_after",
              },
            ],
          },
        }
      : {
          wasmStreamEvent: (data: string) =>
            data.includes("rejected")
              ? { retry_kind: kind, error_message: "rejected by vendor", retry_after_ms: 30_000 }
              : { chunks: [chat({ content: "prefix" })] },
        }),
  });
}

function clientError(wire: string) {
  const frames = jsonFrames(wire).filter((frame) => frame.error);
  expect(frames, wire).toHaveLength(1);
  return frames[0].error as { type: string; code: string; message: string };
}

test.each(paths)(
  "symptom: a client_error matched mid-stream on the %s path reported 502 and tripped the circuit",
  async (path) => {
    const result = await midStreamRejection(path, "client_error", 1);
    expect(result.wire).toContain("prefix");
    expect(clientError(result.wire)).toMatchObject({
      type: "invalid_request_error",
      code: "upstream_client_error",
      message: "Upstream rejected the request",
    });
    expect(result.channelAvailable).toBe(true);
  },
);

test.each(paths)(
  "symptom: a rate_limit matched mid-stream on the %s path counted as a failure instead of cooling down",
  async (path) => {
    const result = await midStreamRejection(path, "rate_limit");
    expect(clientError(result.wire)).toMatchObject({
      type: "rate_limit_error",
      code: "upstream_rate_limited",
    });
    expect(result.channelAvailable).toBe(false);
  },
);

test.each(paths)(
  "a retryable error matched mid-stream on the %s path reports 502 and trips the circuit",
  async (path) => {
    const result = await midStreamRejection(path, "retryable", 1);
    expect(clientError(result.wire)).toMatchObject({
      type: "server_error",
      code: "upstream_error",
    });
    expect(result.channelAvailable).toBe(false);
  },
);

const vendorError = { error: { code: "vendor_rejected", message: "private-provider-message" } };
const transports = [
  { name: "HTTP 503 with an explicit rule", rawStatus: 503, stream: false, late: false },
  { name: "HTTP 200 JSON", rawStatus: 200, stream: false, late: false },
  { name: "first SSE frame", rawStatus: 200, stream: true, late: false },
  { name: "SSE after visible output", rawStatus: 200, stream: true, late: true },
] as const;
const classifications = [
  {
    kind: "client_error",
    status: 400,
    code: "upstream_client_error",
    type: "invalid_request_error",
  },
  { kind: "rate_limit", status: 429, code: "upstream_rate_limited", type: "rate_limit_error" },
  { kind: "auth_error", status: 502, code: "upstream_auth_error", type: "server_error" },
  { kind: "retryable", status: 502, code: "upstream_error", type: "server_error" },
] as const;

test.each(
  transports.flatMap((transport) =>
    classifications.map((classification) => ({ ...transport, ...classification })),
  ),
)(
  "property: $kind has a canonical Gateway error on $name and preserves the ledger outcome",
  async ({ rawStatus, stream, late, kind, status, code, type }) => {
    const records: InferenceRequestLog[] = [];
    const attempts: InferenceAttemptWrite[] = [];
    const body = stream
      ? sourceFrames(late ? [chat({ content: "prefix" }), vendorError] : [vendorError])
      : JSON.stringify(vendorError);
    const result = await invokeInference(body, {
      ...options,
      stream,
      upstreamStatus: rawStatus,
      responseContentType: stream ? "text/event-stream" : "application/json",
      overrides: {
        error_rules: [
          {
            when_http_status: [200, 503],
            path: "error.code",
            equals: "different_error",
            retry_kind: "retryable",
          },
          {
            when_http_status: [200, 503],
            path: "error.code",
            equals: "vendor_rejected",
            retry_kind: kind,
            http_status: 418,
            message_path: "error.message",
          },
        ],
      },
      recordRequest: (record, observed) => {
        records.push(record);
        attempts.push(...(observed ?? []));
      },
    });
    if (late) expect(result.wire).toContain("prefix");
    const error = late ? clientError(result.wire) : JSON.parse(result.wire).error;
    expect(result.status).toBe(late ? 200 : status);
    expect(error).toMatchObject({ code, type });
    expect(result.wire).not.toContain("private-provider-message");
    expect(result.finalized).toEqual([late ? "UNKNOWN" : "RELEASED"]);
    expect(result.settledUsages).toEqual([]);
    expect(result.dispatches).toBe(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      status,
      error_code: code,
      diagnostics: {
        outcome: "failed",
        client_http_status: late ? 200 : status,
        client_transport: late ? "sse" : "http",
        terminal_error_code: code,
      },
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.details).toMatchObject({
      upstream_status: rawStatus,
      provider_error: {
        code: "vendor_rejected",
        source: stream ? "event" : "body",
        retry_kind: kind,
        rule_index: 1,
        rule_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
      gateway_error: { code },
    });
    expect(JSON.stringify(attempts)).not.toContain("private-provider-message");
  },
);

test.each([200, 503])(
  "symptom: WASM adapt_response classification is ignored for an error returned as HTTP %i",
  async (upstreamStatus) => {
    const result = await invokeInference(JSON.stringify(vendorError), {
      upstreamStatus,
      wasmResponse: (status, body) =>
        status === upstreamStatus && body.error !== undefined
          ? { status: 418, retry_kind: "auth_error", error_message: "private-provider-message" }
          : { body },
    });
    expect(result.status).toBe(502);
    expect(JSON.parse(result.wire).error.code).toBe("upstream_auth_error");
    expect(result.wire).not.toContain("private-provider-message");
    expect(result.finalized).toEqual(["RELEASED"]);
  },
);

test.each(
  [
    { position: "first frame", prefix: "" },
    { position: "after output", prefix: sourceFrames([chat({ content: "prefix" })]) },
  ].flatMap((position) =>
    ["private-provider-message", "{invalid json"].map((data) => ({ ...position, data })),
  ),
)(
  "symptom: unparseable named SSE failure on $position becomes a parse error when a rule is configured ($data)",
  async ({ prefix, data }) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(prefix + "event: error\ndata: " + data + "\n\n", {
      ...options,
      overrides: {
        error_rules: [{ path: "error.code", equals: "different_error", retry_kind: "rate_limit" }],
      },
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.status).toBe(200);
    expect(clientError(result.wire)).toMatchObject({
      code: "upstream_error",
      type: "server_error",
    });
    expect(result.wire).not.toContain(data);
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
    expect(attempts[0]?.details).toMatchObject({
      upstream_status: 200,
      terminal_event: "error",
      provider_error: { source: "event" },
      gateway_error: { code: "upstream_error" },
    });
  },
);

test.each(transports)(
  "symptom: an explicit route rule loses to a WASM hook on $name",
  async ({ rawStatus, stream, late }) => {
    const body = stream
      ? sourceFrames(late ? [chat({ content: "prefix" }), vendorError] : [vendorError])
      : JSON.stringify(vendorError);
    const result = await invokeInference(body, {
      ...options,
      stream,
      upstreamStatus: rawStatus,
      responseContentType: stream ? "text/event-stream" : "application/json",
      overrides: {
        error_rules: [
          {
            when_http_status: [200, 503],
            path: "error.code",
            equals: "vendor_rejected",
            retry_kind: "rate_limit",
          },
        ],
      },
      wasmResponse: () => ({ retry_kind: "auth_error" }),
      ...(stream && {
        wasmStreamEvent: (data: string) =>
          data.includes("vendor_rejected")
            ? { retry_kind: "auth_error" }
            : { chunks: [chat({ content: "prefix" })] },
      }),
    });
    const error = late ? clientError(result.wire) : JSON.parse(result.wire).error;
    expect(result.status).toBe(late ? 200 : 429);
    expect(error).toMatchObject({ code: "upstream_rate_limited", type: "rate_limit_error" });
    expect(result.finalized).toEqual([late ? "UNKNOWN" : "RELEASED"]);
  },
);

test.each([
  { operation: "chat", stream: false },
  { operation: "chat", stream: true },
  { operation: "speech", stream: false },
  { operation: "images", stream: false },
  { operation: "batches", stream: false },
] as const)(
  "symptom: $operation stream=$stream leaks an unclassified 2xx error object or treats it as a chargeable success",
  async ({ operation, stream }) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(JSON.stringify(vendorError), {
      operation,
      stream,
      responseContentType: "application/json",
      customerBasis: "REQUEST_COMPLETION",
      supplierBasis: "REQUEST_COMPLETION",
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.status).toBe(502);
    expect(JSON.parse(result.wire).error.code).toBe("upstream_error");
    expect(result.wire).not.toContain("private-provider-message");
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
    expect(attempts[0]?.details).toMatchObject({
      upstream_status: 200,
      provider_error: { source: "body", code: "vendor_rejected" },
      gateway_error: { code: "upstream_error" },
    });
  },
);

test.each([
  { name: "empty", failure: "event: response.failed\n\n" },
  { name: "object", failure: "event: response.failed\ndata: {}\n\n" },
  { name: "DONE", failure: "event: response.failed\ndata: [DONE]\n\n" },
])(
  "symptom: a named media failure with $name data is forwarded and then charged as success",
  async ({ failure }) => {
    const result = await invokeInference(
      sourceFrames([
        { type: "speech.audio.delta", audio: "YWJj" },
        { usage: { prompt_tokens: 10, completion_tokens: 5 } },
      ]) +
        failure +
        "data: [DONE]\n\n",
      { operation: "speech", stream: true },
    );
    expect(result.status).toBe(200);
    expect(clientError(result.wire)).toMatchObject({ code: "upstream_error" });
    expect(result.wire).not.toContain("[DONE]");
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
  },
);

test.each([false, true])(
  "symptom: a WASM response rejected after adaptation loses the adapted failure evidence (stream=%s)",
  async (stream) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference('{"vendor_status":"denied"}', {
      stream,
      responseContentType: "application/json",
      wasmResponse: () => ({
        body: {
          id: "adapted-id",
          status: "failed",
          error: { code: "vendor_rejected", message: "private-provider-message" },
        },
      }),
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.status).toBe(502);
    expect(JSON.parse(result.wire).error.code).toBe("upstream_error");
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(attempts[0]?.details).toMatchObject({
      adapted_response_id: "adapted-id",
      adapted_response_status: "failed",
      adapted_provider_error: { code: "vendor_rejected", source: "body" },
      gateway_error: { code: "upstream_error" },
    });
    expect(attempts[0]?.details.provider_error).toBeUndefined();
    expect(JSON.stringify(attempts)).not.toContain("private-provider-message");
  },
);

test("symptom: a faulty WASM hook erases the named provider failure observed on the first frame", async () => {
  const attempts: InferenceAttemptWrite[] = [];
  const result = await invokeInference(
    'event: error\ndata: {"error":{"code":"vendor_rejected"}}\n\n',
    {
      ...options,
      wasmStreamEvent: () => [],
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    },
  );
  expect(result.status).toBe(502);
  expect(JSON.parse(result.wire).error.code).toBe("provider_plugin_fault");
  expect(result.finalized).toEqual(["UNKNOWN"]);
  expect(attempts[0]?.details).toMatchObject({
    upstream_status: 200,
    terminal_event: "error",
    provider_error: { source: "event", code: "vendor_rejected" },
    gateway_error: { code: "provider_plugin_fault" },
  });
});

test.each([
  ["insufficient_quota", "upstream_quota_depleted"],
  ["invalid_api_key", "upstream_auth_error"],
  ["model_not_found", "upstream_model_unavailable"],
] as const)(
  "symptom: Responses loses %s when an SSE error is flat or nested",
  async (code, expected) => {
    for (const fast of [false, true]) {
      for (const [event, payload] of [
        ["error", { code }],
        ["message", { type: "error", code }],
        ["response.failed", { response: { status: "failed", error: { code } } }],
        ["message", { type: "response.failed", response: { status: "failed", error: { code } } }],
        ["error", { error: { code } }],
      ] as const) {
        const wire = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
        const result = await invokeInference(wire, {
          stream: true,
          fast,
          operation: "responses",
          fields: { input: "hi" },
        });
        expect(result.wire, JSON.stringify({ fast, event, payload })).toContain(expected);
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.settledUsages).toEqual([]);
        if (code !== "model_not_found") expect(result.channelAvailable).toBe(false);
      }
    }
  },
);

test.each([400, 404, 422])(
  "symptom: explicit model_unavailable on HTTP %i is treated as a bad client parameter",
  async (upstreamStatus) => {
    const result = await invokeInference(JSON.stringify({ error: { code: "model_not_found" } }), {
      upstreamStatus,
    });
    expect(result.status).toBe(502);
    expect(JSON.parse(result.wire).error.code).toBe("upstream_model_unavailable");
    expect(result.finalized).toEqual(["RELEASED"]);
  },
);
