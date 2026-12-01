import { expect, test } from "bun:test";
import type { DeclarativeProviderConfig } from "@gateway/ledger";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { declarativeProviderConfigSchema } from "../internal-provider-schemas.ts";
import { sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each([
  ["summarized", false, false],
  ["omitted", false, false],
  ["summarized", true, false],
  ["omitted", true, false],
  ["summarized", true, true],
  ["omitted", true, true],
] as const)(
  "symptom: Messages thinking.display=%s returns 422 with a Responses upstream (stream=%s, fast=%s)",
  async (display, stream, fast) => {
    const reasoningVisible = display === "summarized";
    const summary = "Check the assumptions.";
    const rawReasoning = "Private upstream reasoning.";
    const responseText = "Here is the result.";
    const usage = {
      input_tokens: 5,
      output_tokens: 8,
      output_tokens_details: { reasoning_tokens: 3 },
    };
    const upstream = stream
      ? sourceFrames([
          { type: "response.reasoning_text.delta", output_index: 0, delta: rawReasoning },
          { type: "response.reasoning_summary_text.delta", output_index: 0, delta: summary },
          { type: "response.output_text.delta", output_index: 1, delta: responseText },
          { type: "response.completed", response: { status: "completed", usage } },
        ])
      : JSON.stringify({
          status: "completed",
          output: [
            { type: "reasoning", content: [{ type: "reasoning_text", text: rawReasoning }] },
            {
              type: "reasoning",
              summary: [{ type: "summary_text", text: summary }],
            },
            { type: "message", content: [{ type: "output_text", text: responseText }] },
          ],
          usage,
        });
    const res = await invokeInference(upstream, {
      operation: "messages",
      upstreamKind: "openai",
      overrides: { path_override: "/v1/responses", upstream_protocol: "responses" },
      fields: { thinking: { type: "adaptive", display }, output_config: { effort: "high" } },
      stream,
      fast,
    });

    expect(res.status, res.wire).toBe(200);
    expect(res.dispatchedBodies).toHaveLength(1);
    expect(JSON.parse(res.dispatchedBodies[0]!).reasoning).toEqual(
      reasoningVisible ? { effort: "high", summary: "auto" } : { effort: "high" },
    );
    expect(res.wire).toContain(responseText);
    expect(res.wire).not.toContain(rawReasoning);
    if (reasoningVisible) expect(res.wire).toContain(summary);
    else {
      expect(res.wire).not.toContain(summary);
      expect(res.wire).not.toContain('"type":"thinking');
    }
    expect(res.finalized).toEqual(["SETTLED"]);
    expect(res.settledUsages[0]).toMatchObject({ output_tokens: "8", reasoning_tokens: "3" });
  },
);

test("symptom: adaptive Messages forces a reasoning level for a Responses model with its own default", async () => {
  const upstream = JSON.stringify({
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: "answer" }] }],
    usage: { input_tokens: 5, output_tokens: 8 },
  });
  const invoke = (declared: boolean, conversion_mode: "strict" | "compat") =>
    invokeInference(upstream, {
      operation: "messages",
      upstreamModel: "vendor-custom",
      upstreamConfig: declarativeProviderConfigSchema.parse({
        base_dialect: "openai_responses",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { messages: { path: "/v1/responses" } },
        model_profiles: declared
          ? { "vendor-custom": { reasoning: { kind: "effort", adaptive_by_default: true } } }
          : {},
      }) as DeclarativeProviderConfig,
      requestPolicy: { conversion_mode },
      fields: { thinking: { type: "adaptive", display: "summarized" } },
    });

  const declared = await invoke(true, "strict");
  expect(declared.status, declared.wire).toBe(200);
  expect(JSON.parse(declared.dispatchedBodies[0]!).reasoning).toEqual({ summary: "auto" });
  expect(declared.responseHeaders.get("x-gateway-dropped-fields")).toBeNull();

  const unverified = await invoke(false, "strict");
  expect(unverified.status).toBe(422);
  expect(JSON.parse(unverified.wire).error).toMatchObject({
    code: "conversion_loss",
    message: expect.stringContaining("thinking.type"),
  });
  expect([unverified.dispatches, unverified.holds]).toEqual([0, 0]);

  const compat = await invoke(false, "compat");
  expect(compat.status, compat.wire).toBe(200);
  expect(compat.responseHeaders.get("x-gateway-dropped-fields")).toBe("thinking.type");
  expect(JSON.parse(compat.dispatchedBodies[0]!).reasoning).toEqual({ summary: "auto" });
});

test.each([false, true])(
  "symptom: Chat rejects adaptive Messages asking to hide reasoning (stream=%s)",
  async (stream) => {
    const privateText = "Upstream thought";
    const content = "answer";
    const usage = {
      prompt_tokens: 5,
      completion_tokens: 8,
      completion_tokens_details: { reasoning_tokens: 3 },
    };
    const upstream = stream
      ? sourceFrames(
          [
            { choices: [{ delta: { reasoning_content: privateText } }] },
            { choices: [{ delta: { content } }] },
            { choices: [{ delta: {}, finish_reason: "stop" }], usage },
          ],
          true,
        )
      : JSON.stringify({
          choices: [
            { message: { content, reasoning_content: privateText }, finish_reason: "stop" },
          ],
          usage,
        });
    const res = await invokeInference(upstream, {
      operation: "messages",
      upstreamKind: "openai",
      upstreamConfig: {
        ...getBuiltinProvider("openai")!.provider_config,
        reasoning_field: "reasoning_content",
      },
      requestPolicy: { conversion_mode: "compat" },
      fields: { thinking: { type: "adaptive", display: "omitted" } },
      stream,
    });
    expect(res.status, res.wire).toBe(200);
    expect(JSON.parse(res.dispatchedBodies[0]!).reasoning_effort).toBeUndefined();
    expect(res.responseHeaders.get("x-gateway-dropped-fields")).toBe("thinking.type");
    expect(res.wire).toContain(content);
    expect(res.wire).not.toContain(privateText);
    expect(res.finalized).toEqual(["SETTLED"]);
    expect(res.settledUsages[0]).toMatchObject({ output_tokens: "8", reasoning_tokens: "3" });
  },
);
