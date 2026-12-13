import { expect, test } from "bun:test";
import { invokeInference, geminiOkBody, messagesOkBody } from "./proxy-response-harness.ts";
import { chat, geminiFields, sourceFrames } from "./conversation-moderation-fixture.ts";
import type { ProxyDependencies } from "../inference/types.ts";

test.each([
  {
    code: "context_length_exceeded",
    field: "context_window_fallbacks",
    message: "Context length exceeded",
  },
  {
    code: "content_policy_violation",
    field: "content_policy_fallbacks",
    message: "The output violates our safety policy after generation.",
  },
])(
  "symptom: $code releases the first reservation without required execution evidence",
  async ({ code, field, message }) => {
    for (const proof of [true, false]) {
      const result = await invokeInference(
        JSON.stringify({ error: { message, type: "invalid_request_error", code } }),
        {
          upstreamStatus: 400,
          fallbackModel: "alt-chat",
          fallbackUsesBackup: true,
          backupRequestPolicy: {},
          overrides: {
            reconciliation_evidence_required: true,
            error_rules: [
              {
                path: "error.code",
                equals: proof ? code : "other",
                when_http_status: [400],
                retry_kind: "client_error",
                execution: "NOT_EXECUTED",
              },
            ],
          },
          fields: { [field]: ["alt-chat"] },
        },
      );
      expect(result.dispatches, JSON.stringify({ proof, wire: result.wire })).toBe(proof ? 2 : 1);
      if (!proof) {
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.wire).toContain(code);
      }
    }
  },
);

type RequestRecord = Parameters<NonNullable<ProxyDependencies["recordInferenceRequest"]>>[0];
test.each([false, true])(
  "symptom: unforwarded terminal text changes a partial settlement (fast=%s)",
  async (fast) => {
    for (const length of [0, 40, 400]) {
      const input =
        sourceFrames([chat({ content: "answer" }), chat({ content: "Z".repeat(length) }, "stop")]) +
        'data: {"broken":true';
      const result = await invokeInference(input, {
        stream: true,
        fast,
        configOverrides: { streamEstimatedSettlement: true },
      });
      expect(result.wire).toContain("answer");
      expect(result.wire).not.toContain("ZZ");
      expect(result.wire).toContain("stream_interrupted");
      expect(result.settledUsages, JSON.stringify({ length, fast })).toMatchObject([
        { output_tokens: "2" },
      ]);
    }
  },
);

test.each(["truncated", "error", "missing"] as const)(
  "symptom: a buffered response loses partial delivery evidence (%s)",
  async (tail) => {
    for (const fast of [false, true]) {
      const records: RequestRecord[] = [];
      const input =
        sourceFrames([chat({ content: "answer" })]) +
        (tail === "truncated"
          ? 'data: {"broken":true'
          : tail === "error"
            ? sourceFrames([{ error: { message: "upstream error" } }])
            : sourceFrames([chat({}, "stop")], true));
      const result = await invokeInference(input, {
        stream: true,
        fast,
        configOverrides: { streamEstimatedSettlement: tail !== "missing" },
        recordRequest: (r) => records.push(r),
      });
      expect(result.wire).toContain("answer");
      expect(result.finalized).toEqual([tail === "truncated" ? "SETTLED" : "UNKNOWN"]);
      expect(result.deliveryReviews, JSON.stringify({ fast, tail })).toEqual([]);
      expect(records).toMatchObject([{ status: 502, diagnostics: { business_output: true } }]);
    }
  },
);

test("symptom: the keep-alive bridge bills queued text that never reached the outgoing stream", async () => {
  const encoder = new TextEncoder();
  for (const extra of [0, 1, 4]) {
    const chunks = ["answer", ...Array<string>(extra).fill("Z".repeat(40))].map((content) =>
      encoder.encode(sourceFrames([chat({ content })])),
    );
    const result = await invokeInference("", {
      stream: true,
      streamChunks: chunks,
      cancelAfterChunks: chunks.length,
      cancelBridgeAt: "forwarded",
      configOverrides: { defaultFirstContentTimeoutMs: 200, streamEstimatedSettlement: true },
    });
    expect(result.drained).toBe(true);
    expect(result.wire).toContain(": keep-alive");
    expect(result.wire).toContain("answer");
    expect(result.wire).not.toContain("ZZ");
    expect(result.settledUsages, JSON.stringify({ extra })).toMatchObject([{ output_tokens: "2" }]);
  }
});

test.each(["messages", "gemini"] as const)(
  "symptom: numeric arguments in %s history disappear from admission and estimated billing",
  async (operation) => {
    const answer = JSON.parse(operation === "gemini" ? geminiOkBody : messagesOkBody);
    if (operation === "gemini") delete answer.usageMetadata.promptTokenCount;
    else delete answer.usage.input_tokens;
    const run = (size: number) => {
      const args = { data: Array<number>(size).fill(132123) };
      const fields =
        operation === "gemini"
          ? {
              contents: [
                { role: "user", parts: [{ text: "X" }] },
                { role: "model", parts: [{ functionCall: { name: "lookup", args } }] },
                {
                  role: "user",
                  parts: [{ functionResponse: { name: "lookup", response: { output: 123 } } }],
                },
              ],
              generationConfig: { maxOutputTokens: 10 },
            }
          : {
              messages: [
                { role: "user", content: "X" },
                {
                  role: "assistant",
                  content: [{ type: "tool_use", name: "lookup", id: "foobar", input: args }],
                },
                {
                  role: "user",
                  content: [{ type: "tool_result", tool_use_id: "foobar", content: "ok" }],
                },
              ],
              max_tokens: 10,
            };
      return invokeInference(JSON.stringify(answer), {
        operation,
        fields,
        configOverrides: { streamEstimatedSettlement: true },
      });
    };
    const small = await run(1);
    const larger = await run(41);
    for (const result of [small, larger]) expect(result.finalized).toEqual(["SETTLED"]);
    expect(
      Number(larger.settledUsages[0]!.input_tokens) - Number(small.settledUsages[0]!.input_tokens),
    ).toBe(70);
    const excessive = await run(2000);
    expect(excessive.dispatches, excessive.wire).toBe(0);
    expect(excessive.holds).toBe(0);
  },
);

test.each(["chat", "gemini"] as const)(
  "symptom: the %s keep-alive bridge loses the HTTP error code on the wire or in the access log",
  async (operation) => {
    const records: RequestRecord[] = [];
    const result = await invokeInference(JSON.stringify({ error: { message: "input invalid" } }), {
      operation,
      stream: true,
      fields: operation === "gemini" ? geminiFields : {},
      upstreamStatus: 400,
      responseContentType: "application/json",
      configOverrides: { defaultFirstContentTimeoutMs: 125 },
      overrides: { reconciliation_evidence_required: true },
      beforeUnknownAck: (_abort, ready) => ready,
      recordRequest: (r) => records.push(r),
    });
    expect(result.wire).toContain(": keep-alive");
    expect(result.wire).toContain("upstream_client_error");
    expect(records).toMatchObject([
      {
        status: 400,
        error_code: "upstream_client_error",
        diagnostics: { client_http_status: 200, terminal_error_code: "upstream_client_error" },
      },
    ]);
  },
);
