import { sourceFrames, start, textBlock, jsonFrames } from "./conversation-moderation-fixture.ts";
import { expect, test } from "bun:test";
import type { DeclarativeProviderConfig } from "@gateway/ledger";
import anthropic from "../../../../plugins/minimax/minimax-anthropic.plugin.json";
import openai from "../../../../plugins/minimax/minimax-openai.plugin.json";
import { declarativeProviderConfigSchema } from "../internal-provider-schemas.ts";
import { invokeInference, jsonBody, messagesOkBody } from "./proxy-response-harness.ts";

const configs = {
  anthropic: declarativeProviderConfigSchema.parse(
    anthropic.provider_config,
  ) as DeclarativeProviderConfig,
  openai: declarativeProviderConfigSchema.parse(
    openai.provider_config,
  ) as DeclarativeProviderConfig,
};

test.each(["anthropic", "openai"] as const)(
  "property: %s MiniMax dispatch keeps schema, call and result order as the prompt grows",
  async (dialect) => {
    const upstreamConfig = configs[dialect];
    for (const names of [
      ["second", "first"],
      ["first", "second"],
    ]) {
      const functions = names.map((name) => ({
        name,
        description: name,
        parameters: {
          type: "object",
          properties: { z: { type: "string" }, a: { type: "number" } },
        },
      }));
      const calls = names.map((name) => ({
        id: "id_" + name,
        type: "function",
        function: { name, arguments: '{"z":"v","a":2}' },
      }));
      const results = [...calls]
        .reverse()
        .map((call) => ({ role: "tool", tool_call_id: call.id, content: call.function.name }));
      const messages = [
        { role: "user", content: "start" },
        { role: "assistant", content: null, tool_calls: calls },
        ...results,
      ];
      let prefix = "";
      for (const suffix of [[], [{ role: "user", content: "continue" }]]) {
        const result = await invokeInference(dialect === "anthropic" ? messagesOkBody : jsonBody, {
          operation: "chat",
          upstreamConfig,
          upstreamModel: "MiniMax-M3.1-Flash",
          fields: {
            messages: [...messages, ...suffix],
            tools: functions.map((fn) => ({ type: "function", function: fn })),
          },
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.dispatchedBodies).toHaveLength(1);
        const body = JSON.parse(result.dispatchedBodies[0]!);
        if (dialect === "openai") {
          expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(
            names,
          );
          expect(body.messages).toEqual([...messages, ...suffix]);
        } else {
          expect(body.tools.map((t: { name: string }) => t.name)).toEqual(names);
          expect(body.messages[1].content.map((b: { id: string }) => b.id)).toEqual(
            calls.map((c) => c.id),
          );
          expect(
            body.messages[2].content.slice(0, 2).map((b: { tool_use_id: string }) => b.tool_use_id),
          ).toEqual(results.map((r) => r.tool_call_id));
        }
        const schemas = body.tools.map(
          (t: { input_schema?: unknown; function?: { parameters: unknown } }) =>
            JSON.stringify(t.input_schema ?? t.function?.parameters),
        );
        expect(schemas).toEqual(functions.map((fn) => JSON.stringify(fn.parameters)));
        const history =
          dialect === "openai"
            ? body.messages.slice(0, messages.length)
            : [
                ...body.messages.slice(0, 2),
                { ...body.messages[2], content: body.messages[2].content.slice(0, 2) },
              ];
        if (!suffix.length) prefix = JSON.stringify(history);
        else expect(JSON.stringify(history)).toBe(prefix);
      }
    }
  },
);

test("native MiniMax Messages preserves cache breakpoints on tools and message blocks", async () => {
  const cache_control = { type: "ephemeral" };
  const system = [{ type: "text", text: "cached system", cache_control }];
  const messages = [
    {
      role: "user",
      content: [
        { type: "text", text: "cached user", cache_control },
        { type: "text", text: "tail" },
      ],
    },
  ];
  const tools = [
    { name: "z", input_schema: { type: "object" }, cache_control },
    { name: "a", input_schema: { type: "object" } },
  ];
  const result = await invokeInference(messagesOkBody, {
    operation: "messages",
    upstreamConfig: configs.anthropic,
    fields: { messages, system, tools },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies).toHaveLength(1);
  expect(JSON.parse(result.dispatchedBodies[0]!)).toMatchObject({ system, messages, tools });
});

test("MiniMax thinking tokens remain a subset of output when converting Messages usage to Chat", async () => {
  for (const thinking of [0, 1, 47]) {
    const upstream = {
      ...JSON.parse(messagesOkBody),
      usage: {
        input_tokens: 1,
        output_tokens: 48,
        cache_read_input_tokens: 496,
        output_tokens_details: { thinking_tokens: thinking },
      },
    };
    const result = await invokeInference(JSON.stringify(upstream), {
      upstreamConfig: configs.anthropic,
    });
    expect(result.status, result.wire).toBe(200);
    expect(result.settledUsages).toEqual([
      {
        input_tokens: "1",
        cached_input_tokens: "496",
        output_tokens: "48",
        reasoning_tokens: String(thinking),
      },
    ]);
    expect(JSON.parse(result.wire).usage).toMatchObject({
      prompt_tokens: 497,
      completion_tokens: 48,
      completion_tokens_details: { reasoning_tokens: thinking },
    });
  }
});

test.each([false, true])(
  "property: converted MiniMax Chat SSE reports the reasoning count committed to the ledger (buffered=%s)",
  async (fast) => {
    const wire = sourceFrames([
      start,
      ...textBlock(0, "hi"),
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 8, output_tokens_details: { thinking_tokens: 6 } },
      },
      { type: "message_stop" },
    ]);
    const result = await invokeInference(wire, {
      stream: true,
      fast,
      upstreamConfig: configs.anthropic,
      fields: { stream_options: { include_usage: true } },
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages[0]?.reasoning_tokens).toBe("6");
    expect(
      jsonFrames(result.wire)
        .map((b) => b.usage)
        .filter(Boolean),
    ).toEqual([
      expect.objectContaining({
        completion_tokens: 8,
        completion_tokens_details: { reasoning_tokens: 6 },
      }),
    ]);
  },
);
