import { UpstreamPreDispatchError } from "@gateway/contracts";
import { expect, test } from "bun:test";
import type { InferenceAttemptWrite, InferenceRequestLog } from "@gateway/ledger";
import {
  chat,
  gemini,
  geminiUsage,
  options,
  sourceFrames,
  usage,
} from "./conversation-moderation-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test.each(["stop", "length"] as const)(
  "symptom: the WASM client terminal and response ID are missing from diagnostics (%s)",
  async (finish) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(sourceFrames([{ id: "native-id" }]), {
      ...options,
      wasmStreamEvent: () => ({
        chunks: [
          { ...chat({ content: "answer" }), id: "adapted-id" },
          { ...chat({}, finish), id: "adapted-id" },
        ],
        usage,
        done: true,
      }),
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.wire).toContain("data: [DONE]");
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.details).toMatchObject({
      upstream_response_id: "native-id",
      adapted_response_id: "adapted-id",
      adapted_terminal_event: "[DONE]",
      adapted_finish_reasons: [{ reason: finish }],
    });
  },
);

test.each(["chatcmpl-42", `AIza${"A".repeat(35)}`])(
  "symptom: a response ID shaped like a credential is persisted alongside normal IDs (%s)",
  async (id) => {
    const attempts: InferenceAttemptWrite[] = [];
    const records: InferenceRequestLog[] = [];
    const result = await invokeInference(JSON.stringify({ ...JSON.parse(jsonBody), id }), {
      recordRequest: (record, observed) => {
        records.push(record);
        attempts.push(...(observed ?? []));
      },
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.wire).id).toBe(id);
    expect(attempts).toHaveLength(1);
    expect(records).toHaveLength(1);
    if (id === "chatcmpl-42") {
      expect(attempts[0]?.details.upstream_response_id).toBe(id);
      expect(records[0]?.response_id).toBe(id);
    } else {
      expect(JSON.stringify([records, attempts])).not.toContain(id);
    }
  },
);

test.each(["regex", "not_equals"] as const)(
  "symptom: a %s error rule persists arbitrary upstream content as an error code",
  async (predicate) => {
    const attempts: InferenceAttemptWrite[] = [];
    const privateText = "PrivateProviderMessage";
    const result = await invokeInference(JSON.stringify({ narrative: privateText }), {
      overrides: {
        error_rules: [{ path: "narrative", [predicate]: "^Private", retry_kind: "client_error" }],
      },
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.status).toBe(400);
    expect(attempts).toHaveLength(1);
    expect(JSON.stringify(attempts)).not.toContain(privateText);
  },
);

test.each([false, true])(
  "symptom: a completed malformed response body is logged like an interrupted read (fast=%s)",
  async (fast) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference('{"malformed":', {
      fast,
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.status).toBe(502);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.details).toMatchObject({ response_body_complete: true });
    expect(attempts[0]?.details.terminal_event).toBeUndefined();
  },
);

test.each([
  { fast: false, phase: "on_request" },
  { fast: true, phase: "on_request" },
  { fast: false, phase: "on_response" },
  { fast: true, phase: "on_response" },
] as const)(
  "symptom: $phase substitutes the policy rule for the client terminal code (fast=$fast)",
  async ({ fast, phase }) => {
    const records: InferenceRequestLog[] = [];
    const result = await invokeInference(jsonBody, {
      fast,
      outputPolicy: phase,
      transformStreamContent: () => null,
      recordRequest: (record) => records.push(record),
    });
    expect(result.status).toBe(400);
    const error = JSON.parse(result.wire).error;
    expect(error.rule_code).toBe("fixture_block");
    expect(records).toHaveLength(1);
    expect(records[0]?.diagnostics?.terminal_error_code).toBe(error.code);
  },
);

test.each([false, true])(
  "symptom: a delivered image count conflict lacks the reconciliation reason (fast=%s)",
  async (fast) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(
      JSON.stringify({ data: [{ url: "https://images.example.test/one" }], usage: { images: 2 } }),
      {
        operation: "images",
        fields: { prompt: "test" },
        fast,
        overrides: { usage_aliases: [{ source_path: "usage.images", target: "images" }] },
        recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
      },
    );
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(JSON.parse(result.wire).error.code).toBe("usage_alias_conflict");
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.details).toMatchObject({
      billing_usage: { status: "conflict" },
      reconciliation_reason: "usage_conflict",
    });
  },
);

test.each([false, true])(
  "symptom: conflicting usage hides a confirmed Gemini terminal (buffered=%s)",
  async (fast) => {
    for (const reason of ["STOP", "MAX_TOKENS"]) {
      for (const totalTokenCount of [19, 20]) {
        const attempts: InferenceAttemptWrite[] = [];
        const result = await invokeInference(
          sourceFrames([
            gemini([{ text: "answer" }]),
            { ...gemini([], reason), usageMetadata: { ...geminiUsage, totalTokenCount } },
          ]),
          {
            ...options,
            operation: "gemini",
            fast,
            recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
          },
        );
        const valid = totalTokenCount === 19;
        expect(result.finalized).toEqual([valid ? "SETTLED" : "UNKNOWN"]);
        expect(attempts).toHaveLength(1);
        expect(attempts[0]?.details).toMatchObject({
          upstream_protocol_complete: true,
          finish_reasons: [{ reason }],
          billing_usage: { status: valid ? "complete" : "conflict" },
        });
      }
    }
  },
);

test.each([false, true])(
  "symptom: Chat billing and wire errors hide independently observed terminal evidence (buffered=%s)",
  async (fast) => {
    const content = chat({ content: "answer" }, "length");
    const cases = [
      { frames: [{ ...content, usage: { prompt_tokens: 12, completion_tokens: 3 } }], valid: true },
      {
        frames: [{ ...content, usage: { prompt_tokens: 12, completion_tokens: 0 } }],
        valid: false,
      },
      {
        frames: [
          { ...content, usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 7 } },
        ],
        valid: false,
      },
      {
        frames: [
          content,
          { choices: [], usage: { prompt_tokens: 12, completion_tokens: 0, total_tokens: 12 } },
        ],
        valid: false,
      },
    ];
    for (const trailing of [false, true]) {
      for (const { frames, valid } of cases) {
        const attempts: InferenceAttemptWrite[] = [];
        const result = await invokeInference(
          sourceFrames(frames, true) +
            (trailing ? sourceFrames([chat({ content: "late frame" })]) : ""),
          {
            ...options,
            fast,
            recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
          },
        );
        expect(result.finalized).toEqual([!trailing && valid ? "SETTLED" : "UNKNOWN"]);
        expect(attempts).toHaveLength(1);
        const { details } = attempts[0]!;
        expect(details.terminal_event, JSON.stringify(frames)).toBe("[DONE]");
        expect(details.upstream_protocol_complete ?? false).toBe(!trailing);
        if (!trailing || !valid)
          expect(details.billing_usage?.status).toBe(valid ? "complete" : "conflict");
      }
    }
  },
);

test.each([{ fast: false }, { fast: true }])(
  "symptom: Chat terminal usage aliases hide the confirmed terminal (buffered=$fast)",
  async ({ fast }) => {
    for (const providerOutput of [3, 4, "invalid"]) {
      const attempts: InferenceAttemptWrite[] = [];
      const result = await invokeInference(
        sourceFrames(
          [
            chat({ content: "answer" }, "length"),
            {
              choices: [],
              usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
              providerOutput,
            },
          ],
          true,
        ),
        {
          ...options,
          fast,
          overrides: {
            usage_aliases: [{ source_path: "providerOutput", target: "output_tokens" }],
          },
          recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
        },
      );
      const valid = providerOutput === 3;
      expect(result.finalized).toEqual([valid ? "SETTLED" : "UNKNOWN"]);
      expect(attempts.map(({ details }) => details)).toMatchObject([
        {
          terminal_event: "[DONE]",
          upstream_protocol_complete: true,
          billing_usage: {
            status: valid
              ? "complete"
              : typeof providerOutput === "number"
                ? "conflict"
                : "invalid",
          },
        },
      ]);
    }
  },
);

test.each([
  { reason: "MAX_TOKENS", category: "length" },
  { reason: "MALFORMED_FUNCTION_CALL" },
  { reason: "UNEXPECTED_TOOL_CALL" },
])("symptom: Gemini unary diagnostics discard raw finish reason $reason", async (finish) => {
  const attempts: InferenceAttemptWrite[] = [];
  const result = await invokeInference(
    JSON.stringify({ ...gemini([{ text: "answer" }], finish.reason), usageMetadata: geminiUsage }),
    {
      operation: "gemini",
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    },
  );
  expect(result.status).toBe(200);
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(JSON.parse(result.wire).candidates[0].finishReason).toBe(finish.reason);
  expect(attempts[0]?.details.finish_reasons).toEqual([{ index: 0, ...finish }]);
});

test.each([1, 2])(
  "symptom: WASM drops the supplier error observation after %i prior frames",
  async (prefix) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(
      sourceFrames([
        ...Array.from({ length: prefix }, () => ({ chunks: [chat({ content: "answer" })] })),
        { retry_kind: "client_error", status: 429 },
      ]),
      {
        ...options,
        wasmStreamEvent: JSON.parse,
        recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
      },
    );
    expect(result.settledUsages).toEqual([]);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.details).toMatchObject({
      terminal_event: "provider_error",
      provider_error: { source: "event" },
    });
  },
);

test.each([
  ["length", "stop"],
  ["stop", "length"],
] as const)(
  "symptom: WASM diagnostics forget the earlier candidate reason (%s then %s)",
  async (first, second) => {
    const attempts: InferenceAttemptWrite[] = [];
    const finish = (index: number, reason: string) => ({
      choices: [{ index, delta: {}, finish_reason: reason }],
    });
    const result = await invokeInference(
      sourceFrames([
        { chunks: [chat({ content: "answer" }), finish(0, first)] },
        { chunks: [finish(1, second)] },
      ]),
      {
        ...options,
        wasmStreamEvent: JSON.parse,
        recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
      },
    );
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.details.adapted_finish_reasons).toEqual([
      { index: 0, reason: first, category: first },
      { index: 1, reason: second, category: second },
    ]);
  },
);

test.each([false, true])(
  "symptom: relayed failure loses terminal logging when client disconnects during reconciliation (%s)",
  async (disconnect) => {
    const records: InferenceRequestLog[] = [];
    const result = await invokeInference(
      sourceFrames([chat({ content: "answer" })]) +
        'event: error\ndata: {"error":{"code":"vendor_failure"}}\n\n',
      {
        ...options,
        async beforeUnknownAck(abortClient) {
          if (disconnect) abortClient();
        },
        recordRequest: (record) => records.push(record),
      },
    );
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(records).toHaveLength(1);
    expect(records[0]?.diagnostics).toMatchObject({
      outcome: disconnect ? "cancelled" : "failed",
      client_http_status: 200,
    });
  },
);

test.each([
  { upstreamStatus: 400, status: 400, code: "upstream_client_error" },
  { upstreamStatus: 499, status: 502, code: "upstream_error" },
])(
  "symptom: upstream HTTP $upstreamStatus is misclassified as a disconnected client",
  async ({ upstreamStatus, status, code }) => {
    const records: InferenceRequestLog[] = [];
    const result = await invokeInference(JSON.stringify({ error: { code: "rejected" } }), {
      upstreamStatus,
      stream: false,
      recordRequest: (record) => records.push(record),
    });
    expect(result.status).toBe(status);
    expect(JSON.parse(result.wire).error.code).toBe(code);
    expect(records[0]?.attempts[0]?.status).toBe(upstreamStatus);
    expect(records.map(({ diagnostics }) => diagnostics)).toEqual([
      {
        outcome: "failed",
        client_http_status: status,
        client_transport: "http",
        client_parameters: { stream: false },
        terminal_error_code: code,
      },
    ]);
  },
);

test.each([7, 17])(
  "symptom: a request prepared with a %i-token limit reports it as sent after a pre-dispatch failure",
  async (maxTokens) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(jsonBody, {
      fields: { max_tokens: maxTokens },
      headerFailure: new UpstreamPreDispatchError("upstream_connect", "Connection did not open"),
      recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
    });
    expect(result.status).toBe(503);
    expect(attempts.map(({ details }) => details)).toMatchObject([
      { dispatch: "not_sent", requested_output_tokens: String(maxTokens) },
    ]);
    expect(attempts[0]?.details.sent_output_tokens).toBeUndefined();
  },
);

test.each(["render_finished", "asset_finalized"])(
  "symptom: media diagnostics lose the configured final event (%s)",
  async (event) => {
    const attempts: InferenceAttemptWrite[] = [];
    const result = await invokeInference(
      'event: image_ready\ndata: {"b64_json":"QUJD"}\n\n' + "event: " + event + "\ndata: {}\n\n",
      {
        stream: true,
        operation: "images",
        fields: { prompt: "sample", stream: true, n: 1 },
        overrides: {
          media_stream_image: { event: "image_ready" },
          media_stream_terminal: { event },
        },
        recordRequest: (_, observed) => attempts.push(...(observed ?? [])),
      },
    );
    expect(result.status).toBe(200);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.wire).toContain("event: " + event);
    expect(attempts.map(({ details }) => details)).toMatchObject([
      { terminal_event: event, upstream_protocol_complete: true },
    ]);
  },
);
