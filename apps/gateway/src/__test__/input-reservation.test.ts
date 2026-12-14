import { expect, test } from "bun:test";
import {
  estimateTextChatInput,
  estimateTextGeminiInput,
  estimateTextInputForProtocol,
  estimateTextMessagesInput,
  estimateTextResponsesInput,
} from "@gateway/ai";

test("estimateTextChatInput bounds ASCII and UTF-8 bytes, honors pre-serialized body, and rejects unsupported fields", () => {
  const cjkPayload = {
    model: "gpt-4o",
    messages: [{ role: "user", content: "你好世界🚀" }],
  };
  const serialized = JSON.stringify(cjkPayload);
  expect(Buffer.byteLength(serialized)).toBeGreaterThan(serialized.length);
  expect(estimateTextChatInput(cjkPayload)).toBe(Buffer.byteLength(serialized) + 160);
  expect(estimateTextChatInput(cjkPayload, `${serialized}   `)).toBe(
    Buffer.byteLength(serialized) + 163,
  );
  expect(estimateTextChatInput({ ...cjkPayload, n: 2 })).toBeUndefined();
  expect(
    estimateTextChatInput({
      model: "gpt-4o",
      messages: [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
        },
      ],
    }),
  ).toBeUndefined();
});

test.each([
  ["empty metadata", { metadata: {} }, {}],
  ["string metadata", { metadata: { label: "雪" } }, {}],
  ["ephemeral cache control", {}, { cache_control: { type: "ephemeral" } }],
  ["short cache control", {}, { cache_control: { type: "ephemeral", ttl: "5m" } }],
  ["both hints", { metadata: { run: "一" } }, { cache_control: { type: "ephemeral", ttl: "1h" } }],
] as const)("symptom: Chat falls back to the price ceiling with %s", (_, fields, hints) => {
  const content = [{ type: "text", text: "你好", ...hints }];
  const payload = { ...fields, messages: [{ role: "user", content }] };
  const wire = JSON.stringify(payload);
  expect(estimateTextChatInput(payload)).toBe(Buffer.byteLength(wire) + 160);
  expect(estimateTextChatInput(payload, wire + "  ")).toBe(Buffer.byteLength(wire) + 162);
});

test("Chat metadata and cache hints cannot mask unmeasured content or unknown controls", () => {
  const text = { type: "text", text: "hello", cache_control: { type: "ephemeral" } };
  const messages = [{ role: "user", content: [text] }];
  for (const metadata of [{ ref: { id: "remote" } }, { count: 1 }, ["tag"], "tag"]) {
    expect(estimateTextChatInput({ messages, metadata }), JSON.stringify(metadata)).toBeUndefined();
  }
  for (const extra of [
    { cache_control: "ephemeral" },
    { cache_control: { type: "persistent" } },
    { cache_control: { type: "ephemeral", ttl: "unknown" } },
    { cache_control: { type: "ephemeral", ref: "remote" } },
    { context_id: "remote" },
    { type: "image_url", image_url: { url: "https://example.test/image" } },
  ]) {
    const content = [text, { ...text, ...extra }];
    const payload = { metadata: {}, messages: [{ role: "user", content }] };
    expect(estimateTextChatInput(payload), JSON.stringify(extra)).toBeUndefined();
  }
});

test("Chat metadata still respects a provider's narrower input control", () => {
  const payload = { messages: [{ role: "user", content: "test" }], metadata: { mode: "local" } };
  const controls = { metadata: [{ mode: "local" }] };
  expect(estimateTextChatInput(payload, undefined, controls)).toBeGreaterThan(0);
  expect(
    estimateTextChatInput({ ...payload, metadata: { mode: "remote" } }, undefined, controls),
  ).toBeUndefined();
});

test("symptom: Chat assistant annotations force a ceiling reservation on the next turn", () => {
  const citation = {
    type: "url_citation",
    title: "来源",
    url: "https://example.test",
    start_index: 0,
    end_index: 2,
  };
  const payload = (annotations: unknown, role = "assistant") => ({
    messages: [
      { role, content: [{ type: "text", text: "你好", annotations }] },
      { role: "user", content: "next" },
    ],
  });
  for (const annotations of [[], [citation]]) {
    const body = payload(annotations);
    expect(estimateTextChatInput(body)).toBe(Buffer.byteLength(JSON.stringify(body)) + 192);
  }
  for (const annotations of [
    "invalid",
    [null],
    [{ type: "file_citation", file_id: "remote" }],
    [{ ...citation, start_index: -1 }],
    [{ ...citation, file_id: "remote" }],
  ]) {
    expect(
      estimateTextChatInput(payload(annotations)),
      JSON.stringify(annotations),
    ).toBeUndefined();
  }
  expect(estimateTextChatInput(payload([], "user"))).toBeUndefined();
  expect(estimateTextMessagesInput({ ...payload([]), max_tokens: 16 })).toBeUndefined();
});

const turn = { conversationRequestId: "turn-1", agent: "助手" };
const user = { role: "user", content: "hi", ...turn };
const step = {
  conversationRequestId: "turn-1",
  messageId: "msg-2",
  stepSeq: 1,
  model: "m",
  requestModelId: "m",
  requestModelName: "Model",
  traceId: "trace",
};
const assistant = {
  role: "assistant",
  ...step,
  reasoning: "check",
  reasoning_content: "check",
  tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{}" } }],
};
const tool = { role: "tool", ...step, agent: "助手", tool_call_id: "c1", content: "42" };
const history = {
  ...assistant,
  agent: "助手",
  "codebuddy.ai/toolMode": "auto",
  argumentsDisplayText: "{}",
  rawUsage: { prompt_tokens: 500000, prompt_tokens_details: { cached_tokens: 120 } },
  usage: { requests: 1, inputTokens: 500000, inputTokensDetails: [{ cached_tokens: 120 }] },
};

test.each([
  ["initial message", [user]],
  ["desktop turn", [{ ...user, startsNewUserRequest: true }]],
  ["desktop continuation", [{ ...user, startsNewUserRequest: false }]],
  ["tool result", [user, assistant, tool]],
  ["resumed conversation", [user, history, tool, { ...user, conversationRequestId: "turn-2" }]],
] as const)("symptom: WorkBuddy %s triggers the full Chat input reservation", (_, messages) => {
  const payload = { messages, max_tokens: 16384 };
  const wire = JSON.stringify(payload) + "  ";
  expect(estimateTextChatInput(payload, wire)).toBe(
    Buffer.byteLength(wire) + 128 + 32 * messages.length,
  );
});

test("symptom: independent scalar message labels require client-specific field combinations", () => {
  for (const message of [
    { role: "user", content: "hi", agent: "remote" },
    { role: "user", content: "hi", conversationRequestId: "other" },
    { ...user, startsNewUserRequest: "true" },
    { role: "user", content: "hi", startsNewUserRequest: true },
  ]) {
    const payload = { messages: [message] };
    expect(estimateTextChatInput(payload)).toBe(Buffer.byteLength(JSON.stringify(payload)) + 160);
  }
});

test("message metadata cannot authorize unknown billing controls or unmeasured context", () => {
  for (const message of [
    { ...user, agent: { id: "remote" } },
    { ...user, attachment: "remote" },
    { ...user, fileUri: "remote" },
    { ...user, audio: "remote" },
    { ...user, cached_content: "remote" },
    { ...user, max_tokens: 50 },
    { ...user, provider_specific_fields: "remote" },
    { ...user, context_id: "remote" },
    { ...user, content: [{ type: "image_url", image_url: { url: "https://example.test/a" } }] },
    { ...assistant, stepSeq: -1 },
    { ...assistant, reasoning: "different" },
    { ...tool, previous_response_id: "remote" },
    { ...history, usage: { inputTokensDetails: [{ cached_tokens: "remote" }] } },
    { ...history, rawUsage: { prompt_tokens: 10, file_id: "remote" } },
  ]) {
    expect(
      estimateTextChatInput({ messages: [user, message] }),
      JSON.stringify(message),
    ).toBeUndefined();
  }
  expect(estimateTextChatInput({ messages: [user], ...turn })).toBeUndefined();
});

test("symptom: Chat text estimation accepts a payload with the MiniMax reasoning extension", () => {
  const payload = { model: "m", messages: [{ role: "user", content: "hi" }] };
  expect(estimateTextChatInput(payload)).toBeGreaterThan(0);
  for (const field of ["reasoning_split", "vendor_feature"]) {
    for (const value of [false, true, "enabled", { mode: "auto" }]) {
      expect(estimateTextChatInput({ ...payload, [field]: value }), field).toBeUndefined();
    }
  }
});

test("estimateTextResponsesInput bounds text, tools, and function call outputs while rejecting multimodal or stateful fields", () => {
  expect(estimateTextResponsesInput({ model: "m", input: "ab" })).toBe(186);
  expect(estimateTextResponsesInput({ model: "m", input: "你好" })).toBe(190);

  const stringPayload = {
    model: "gpt-6-2-sol",
    instructions: "Be concise",
    input: "你好世界",
    stream: true,
    store: false,
    reasoning: { effort: "medium", summary: "auto" },
  };
  expect(estimateTextResponsesInput(stringPayload)).toBe(311);

  const structuredPayload = {
    model: "gpt-6-2-sol",
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      { type: "function_call", call_id: "c1", name: "lookup", arguments: '{"q":"a"}' },
      {
        type: "function_call_output",
        call_id: "c1",
        output: [{ type: "output_text", text: "ok" }],
      },
    ],
    tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
  };
  const structuredEstimate = estimateTextResponsesInput(structuredPayload)!;
  expect(structuredEstimate).toBeGreaterThan(500);
  expect(structuredEstimate).toBeLessThan(700);

  expect(
    estimateTextResponsesInput({
      ...stringPayload,
      previous_response_id: "resp_123",
    }),
  ).toBeUndefined();
  expect(
    estimateTextResponsesInput({
      model: "gpt-6-2-sol",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_image", image_url: "https://example.com/a.png" }],
        },
      ],
    }),
  ).toBeUndefined();
  expect(
    estimateTextResponsesInput({
      model: "gpt-6-2-sol",
      input: [
        {
          type: "function_call_output",
          call_id: "c1",
          output: [{ type: "input_image", image_url: "https://example.com/a.png" }],
        },
      ],
    }),
  ).toBeUndefined();
  expect(
    estimateTextResponsesInput({
      model: "gpt-6-2-sol",
      input: "hi",
      tools: [{ type: "web_search_preview" }],
    }),
  ).toBeUndefined();
  expect(
    estimateTextResponsesInput({
      model: "gpt-6-2-sol",
      input: [{ type: "reasoning", encrypted_content: "gAAAAAB..." }],
    }),
  ).toBeUndefined();
});

test("symptom: client metadata or namespaced function history disables Responses text reservation", () => {
  const functions = ["open", "read"].map((name) => ({ type: "function", name }));
  const namespace = { type: "namespace", name: "files", tools: functions };
  const history = [
    { type: "function_call", call_id: "c1", namespace: "files", name: "read", arguments: "{}" },
    { type: "function_call_output", call_id: "c1", output: "雪" },
  ];
  for (const [body, blocks] of [
    [{ input: "hi", client_metadata: { turn: "二" } }, 1],
    [{ input: "hi", tools: [namespace] }, 4],
    [{ input: history, tools: [namespace] }, 5],
  ] as const) {
    const wire = JSON.stringify(body) + "  ";
    expect(estimateTextResponsesInput(body, wire)).toBe(
      Buffer.byteLength(wire) + 128 + 32 * blocks,
    );
  }
  for (const fields of [
    { client_metadata: { ref: { id: "remote" } } },
    { tools: [{ ...namespace, tools: [] }] },
    { tools: [{ ...namespace, tools: [...functions, { type: "web_search" }] }] },
    { tools: [{ ...namespace, tools: [namespace] }] },
    { tools: [{ ...namespace, context_id: "hidden" }] },
    { tools: [{ ...namespace, tools: [{ ...functions[0], context_id: "hidden" }] }] },
    { tools: [namespace], previous_response_id: "previous" },
    { tools: [namespace], input: [{ ...history[0], namespace: 1 }] },
    { tools: [namespace], input: [{ ...history[1], output: [{ type: "input_image" }] }] },
  ]) {
    expect(estimateTextResponsesInput({ input: "hi", ...fields })).toBeUndefined();
  }
});

test("estimateTextMessagesInput accounts for Anthropic tool/thinking/output_config prompt overhead and rejects media or server tools", () => {
  const plainToolPayload = {
    model: "claude-sonnet-4-5",
    max_tokens: 1024,
    messages: [{ role: "user", content: "hi" }],
    tools: [{ name: "t", input_schema: { type: "object" } }],
  };
  const minimalToolEstimate = estimateTextMessagesInput(plainToolPayload)!;
  expect(minimalToolEstimate).toBeGreaterThan(1000);
  expect(minimalToolEstimate).toBe(1363);

  const thinkingAndStructured = estimateTextMessagesInput({
    ...plainToolPayload,
    thinking: { type: "enabled", budget_tokens: 1024 },
    output_config: { effort: "high" },
  })!;
  expect(thinkingAndStructured - minimalToolEstimate).toBeGreaterThan(768);

  const fullPayload = {
    model: "claude-sonnet-4-5",
    system: [{ type: "text", text: "你好", cache_control: { type: "ephemeral" } }],
    max_tokens: 1024,
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "Explain caching", cache_control: { type: "ephemeral" } }],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Step 1", signature: "sig123" },
          { type: "tool_use", id: "tu_1", name: "get_price", input: { sku: "a" } },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            content: [{ type: "text", text: "42" }],
          },
        ],
      },
    ],
    tools: [{ name: "get_price", input_schema: { type: "object" } }],
  };
  const fullEstimate = estimateTextMessagesInput(fullPayload)!;
  expect(fullEstimate).toBeGreaterThan(1600);
  expect(fullEstimate).toBeLessThan(2100);

  expect(
    estimateTextMessagesInput({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "url", url: "https://example.com/a.png" },
            },
          ],
        },
      ],
    }),
  ).toBeUndefined();

  expect(
    estimateTextMessagesInput({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_1",
              content: [
                { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
              ],
            },
          ],
        },
      ],
    }),
  ).toBeUndefined();

  expect(
    estimateTextMessagesInput({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search_20250305", name: "web_search" }],
    }),
  ).toBeUndefined();

  expect(
    estimateTextMessagesInput({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      messages: [
        {
          role: "assistant",
          content: [{ type: "redacted_thinking", data: "opaque" }],
        },
      ],
    }),
  ).toBeUndefined();
});

test("estimateTextGeminiInput bounds camelCase and snake_case text payloads and rejects media, hosted tools, and multi-candidate configs", () => {
  const plainCamel = {
    contents: [{ role: "user", parts: [{ text: "你好世界🚀" }] }],
    systemInstruction: { parts: [{ text: "Be concise" }] },
    generationConfig: { maxOutputTokens: 128, temperature: 0.2 },
  };
  const serialized = JSON.stringify(plainCamel);
  expect(estimateTextGeminiInput(plainCamel)).toBe(Buffer.byteLength(serialized) + 128 + 32);
  expect(estimateTextGeminiInput(plainCamel, `${serialized}  `)).toBe(
    Buffer.byteLength(serialized) + 2 + 128 + 32,
  );

  const snakeWithToolsAndSchema = {
    system_instruction: { parts: [{ text: "Use tools" }] },
    contents: [
      { role: "user", parts: [{ text: "lookup" }] },
      {
        role: "model",
        parts: [
          { thought: true, text: "thinking", thought_signature: "sig" },
          { function_call: { name: "lookup", args: { q: "x" } } },
        ],
      },
      {
        role: "user",
        parts: [{ function_response: { name: "lookup", response: { ok: true } } }],
      },
    ],
    tools: [{ function_declarations: [{ name: "lookup", parameters: { type: "object" } }] }],
    generation_config: {
      max_output_tokens: 128,
      response_json_schema: { type: "object" },
    },
  };
  const snakeSerialized = JSON.stringify(snakeWithToolsAndSchema);
  expect(estimateTextGeminiInput(snakeWithToolsAndSchema)).toBe(
    Buffer.byteLength(snakeSerialized) + 128 + 32 * 4 + 512 + 256,
  );

  expect(
    estimateTextGeminiInput({
      contents: [
        { role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }] },
      ],
    }),
  ).toBeUndefined();
  expect(
    estimateTextGeminiInput({
      contents: [
        {
          role: "user",
          parts: [{ file_data: { mime_type: "image/png", file_uri: "gs://bucket/a.png" } }],
        },
      ],
    }),
  ).toBeUndefined();
  expect(
    estimateTextGeminiInput({
      cachedContent: "cachedContents/123",
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
    }),
  ).toBeUndefined();
  expect(
    estimateTextGeminiInput({
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      tools: [{ googleSearch: {} }],
    }),
  ).toBeUndefined();
  expect(
    estimateTextGeminiInput({
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      generation_config: { candidate_count: 2 },
    }),
  ).toBeUndefined();
  expect(
    estimateTextGeminiInput({
      contents: [
        {
          role: "user",
          parts: [
            {
              functionResponse: {
                name: "screenshot",
                response: { ok: true },
                parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }],
              },
            },
          ],
        },
      ],
    }),
  ).toBeUndefined();
  expect(
    estimateTextGeminiInput({
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      tools: [{ functionDeclarations: [], function_declarations: [{ name: "f" }] }],
    }),
  ).toBeUndefined();
});

test("estimateTextInputForProtocol dispatches only matching protocol and usage dialect pairs", () => {
  const chatPayload = { model: "m", messages: [{ role: "user", content: "hi" }] };
  const chatBody = JSON.stringify(chatPayload);
  expect(estimateTextInputForProtocol("chat", "openai", chatPayload, chatBody)).toBe(
    estimateTextChatInput(chatPayload, chatBody),
  );
  expect(estimateTextInputForProtocol("chat", "anthropic", chatPayload, chatBody)).toBeUndefined();
  expect(estimateTextInputForProtocol("gemini", "gemini", chatPayload, chatBody)).toBeUndefined();
  expect(estimateTextInputForProtocol(null, "openai", chatPayload, chatBody)).toBeUndefined();

  const respPayload = { model: "m", input: "hi" };
  const respBody = JSON.stringify(respPayload);
  expect(estimateTextInputForProtocol("responses", "openai", respPayload, respBody)).toBe(
    estimateTextResponsesInput(respPayload, respBody),
  );

  const msgPayload = { model: "m", max_tokens: 10, messages: [{ role: "user", content: "hi" }] };
  const msgBody = JSON.stringify(msgPayload);
  expect(estimateTextInputForProtocol("messages", "anthropic", msgPayload, msgBody)).toBe(
    estimateTextMessagesInput(msgPayload, msgBody),
  );
  expect(estimateTextInputForProtocol("messages", "openai", msgPayload, msgBody)).toBeUndefined();

  const geminiPayload = { contents: [{ role: "user", parts: [{ text: "hi" }] }] };
  const geminiBody = JSON.stringify(geminiPayload);
  expect(estimateTextInputForProtocol("gemini", "gemini", geminiPayload, geminiBody)).toBe(
    estimateTextGeminiInput(geminiPayload, geminiBody),
  );
  expect(
    estimateTextInputForProtocol("gemini", "openai", geminiPayload, geminiBody),
  ).toBeUndefined();
});
