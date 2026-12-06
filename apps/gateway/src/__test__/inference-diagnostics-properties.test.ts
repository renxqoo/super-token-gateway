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

test.each([false, true])(
  "symptom: the unary log substitutes a policy rule for the client terminal code (fast=%s)",
  async (fast) => {
    const records: InferenceRequestLog[] = [];
    const result = await invokeInference(jsonBody, {
      fast,
      outputPolicy: "on_response",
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
