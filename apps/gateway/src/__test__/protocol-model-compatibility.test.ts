import { expect, test } from "bun:test";
import {
  invokeInference,
  jsonBody,
  messagesOkBody,
  geminiOkBody,
} from "./proxy-response-harness.ts";

test.each([
  { model: "deepseek-flash", canDisable: true },
  { model: "deepseek-chat", canDisable: true },
  { model: "deepseek-reasoner", canDisable: false },
])(
  "symptom: $model accepts native thinking disable despite its reasoning policy",
  async ({ model, canDisable }) => {
    for (const fields of [
      { thinking: { type: "enabled" } },
      { reasoning_effort: "none" },
      { thinking: { type: "disabled" } },
    ]) {
      const result = await invokeInference(jsonBody, {
        upstreamKind: "deepseek",
        upstreamModel: model,
        fields,
      });
      const enabled = fields.thinking?.type === "enabled";
      const context = JSON.stringify({ fields, wire: result.wire });
      if (canDisable || enabled) {
        expect([result.status, result.holds, result.dispatches], context).toEqual([200, 1, 1]);
        expect(JSON.parse(result.dispatchedBodies[0]!)).toMatchObject({
          thinking: { type: enabled ? "enabled" : "disabled" },
        });
      } else {
        expect([result.status, result.holds, result.dispatches], context).toEqual([422, 0, 0]);
        expect(JSON.parse(result.wire).error.code).toBe("unsupported_capability");
      }
    }
  },
);

const lookup = { name: "lookup", parameters: { type: "object" } };
test.each([
  {
    operation: "chat",
    tools: [{ type: "function", function: lookup }],
    choice: (name: string) => ({ type: "function", function: { name } }),
  },
  {
    operation: "responses",
    tools: [{ type: "function", ...lookup }],
    choice: (name: string) => ({ type: "function", name }),
  },
  {
    operation: "messages",
    tools: [{ name: "lookup", input_schema: { type: "object" } }],
    choice: (name: string) => ({ type: "tool", name }),
  },
] as const)(
  "symptom: $operation can force an undeclared tool on another protocol",
  async ({ operation, tools, choice }) => {
    for (const upstreamKind of ["anthropic", "openai", "gemini"] as const) {
      if (
        (upstreamKind === "openai" && operation !== "messages") ||
        (upstreamKind === "anthropic" && operation === "messages")
      )
        continue;
      const response =
        upstreamKind === "gemini"
          ? geminiOkBody
          : upstreamKind === "anthropic"
            ? messagesOkBody
            : jsonBody;
      for (const name of ["lookup", "absent"]) {
        const result = await invokeInference(response, {
          operation,
          upstreamKind,
          fields: {
            ...(operation === "responses" && { input: "go" }),
            tools,
            tool_choice: choice(name),
          },
        });
        const context = JSON.stringify({ upstreamKind, name, wire: result.wire });
        if (name === "lookup") {
          expect([result.status, result.holds, result.dispatches], context).toEqual([200, 1, 1]);
          const sent = JSON.parse(result.dispatchedBodies[0]!);
          if (upstreamKind === "gemini")
            expect(sent.toolConfig.functionCallingConfig.allowedFunctionNames).toEqual(["lookup"]);
          else
            expect(sent.tool_choice).toMatchObject(
              upstreamKind === "openai" ? { function: { name: "lookup" } } : { name: "lookup" },
            );
        } else {
          expect([result.status, result.holds, result.dispatches], context).toEqual([422, 0, 0]);
          expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
        }
      }
    }
  },
);

function toolTurn(operation: "chat" | "responses" | "messages", ids: string[]) {
  const user = { role: "user", content: "go" };
  if (operation === "responses")
    return {
      input: [
        user,
        { type: "function_call", call_id: "c1", name: "lookup", arguments: "{}" },
        ...ids.map((call_id, index) => ({
          type: "function_call_output",
          call_id,
          output: String(index),
        })),
      ],
    };
  if (operation === "messages")
    return {
      messages: [
        user,
        { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "lookup", input: {} }] },
        {
          role: "user",
          content: ids.map((tool_use_id, index) => ({
            type: "tool_result",
            tool_use_id,
            content: String(index),
          })),
        },
      ],
    };
  return {
    messages: [
      user,
      {
        role: "assistant",
        content: null,
        tool_calls: [{ type: "function", id: "c1", function: { name: "lookup", arguments: "{}" } }],
      },
      ...ids.map((tool_call_id, index) => ({ role: "tool", tool_call_id, content: String(index) })),
    ],
  };
}

test.each(["chat", "messages", "responses"] as const)(
  "symptom: %s replays a tool result twice or pairs it to another ID",
  async (operation) => {
    for (const upstreamKind of ["deepseek", "anthropic", "gemini"] as const) {
      if (
        (upstreamKind === "deepseek" && operation === "chat") ||
        (upstreamKind === "anthropic" && operation === "messages")
      )
        continue;
      const response =
        upstreamKind === "gemini"
          ? geminiOkBody
          : upstreamKind === "anthropic"
            ? messagesOkBody
            : jsonBody;
      for (const ids of [["c1"], ["c1", "c1"], ["c2"]]) {
        const result = await invokeInference(response, {
          operation,
          upstreamKind,
          fields: toolTurn(operation, ids),
        });
        const label = JSON.stringify({ ids, upstreamKind, wire: result.wire });
        if (ids.length === 1 && ids[0] === "c1")
          expect([result.status, result.holds, result.dispatches], label).toEqual([200, 1, 1]);
        else {
          expect([result.status, result.holds, result.dispatches], label).toEqual([422, 0, 0]);
          expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
        }
      }
    }
  },
);

test.each(["string", "parts"])(
  "symptom: Chat %s content retains citation offsets after a cross-part rewrite",
  async (shape) => {
    const annotations = [
      {
        type: "url_citation",
        url_citation: {
          url: "https://example.test",
          title: "Source",
          start_index: 2,
          end_index: 8,
        },
      },
    ];
    for (const edited of [false, true]) {
      const content =
        shape === "string"
          ? "ABCDEFGH"
          : [
              { type: "text", text: "AB" },
              { type: "text", text: "CDEFGH" },
            ];
      const result = await invokeInference(
        JSON.stringify({
          choices: [
            { message: { role: "assistant", content, annotations }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }),
        {
          outputPolicy: "on_response",
          transformStreamContent: (text) => (edited ? text.replaceAll("ABCDEFGH", "OK") : text),
        },
      );
      expect(result.status, result.wire).toBe(200);
      const message = JSON.parse(result.wire).choices[0].message;
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content.map((part: { text: string }) => part.text).join("");
      expect(text).toBe(edited ? "OK" : "ABCDEFGH");
      if (edited) expect(message.annotations).toBeUndefined();
      else expect(message.annotations).toEqual(annotations);
    }
  },
);

test("symptom: two different forced function names are silently collapsed during conversion", async () => {
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    fields: {
      tools: [{ type: "function", function: lookup }],
      tool_choice: { type: "function", name: "lookup", function: { name: "other" } },
    },
  });
  expect([result.status, result.holds, result.dispatches]).toEqual([422, 0, 0]);
  expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
});

test.each([
  { model: "gemini-2.5-flash", canDisable: true },
  { model: "gemini-2.5-flash-lite", canDisable: true },
  { model: "gemini-2.5-pro", canDisable: false },
  { model: "gemini-3-pro-preview", canDisable: false },
  { model: "gemini-3.8-flash", canDisable: false },
  { model: "gemini-4-carbon", canDisable: false },
])(
  "symptom: $model admits a native zero thinking budget when converted thinking disable is rejected",
  async ({ model, canDisable }) => {
    for (const upstreamModel of [model, "models/" + model]) {
      for (const generation of [
        { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } },
        { generation_config: { thinking_config: { thinking_budget: 0 } } },
        undefined,
      ]) {
        const result = await invokeInference(geminiOkBody, {
          operation: generation ? "gemini" : "chat",
          upstreamKind: "gemini",
          upstreamModel,
          fields: generation
            ? { contents: [{ role: "user", parts: [{ text: "Hi" }] }], ...generation }
            : { reasoning_effort: "none" },
        });
        const label = JSON.stringify({ upstreamModel, generation, wire: result.wire });
        if (canDisable) {
          expect([result.status, result.holds, result.dispatches], label).toEqual([200, 1, 1]);
          const sent = JSON.parse(result.dispatchedBodies[0]!);
          const config = sent.generationConfig ?? sent.generation_config;
          const thinking = config.thinkingConfig ?? config.thinking_config;
          expect(thinking.thinkingBudget ?? thinking.thinking_budget, label).toBe(0);
        } else {
          expect([result.status, result.holds, result.dispatches], label).toEqual([422, 0, 0]);
          expect(result.wire, label).toContain(
            generation ? "unsupported_capability" : "conversion_loss",
          );
        }
      }
    }
  },
);
