import { expect, test } from "bun:test";
import { decodeResponse, encodeResponse } from "../response.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

test.each([true, false])(
  "Chat conversion preserves the tool turn when startsNewUserRequest is %s",
  (startsNewUserRequest) => {
    const observed: string[] = [];
    const request = decodeRequest(
      {
        messages: [
          {
            role: "user",
            content: "Read the balance",
            startsNewUserRequest,
            conversationRequestId: "turn-1",
            rootRequestId: "root-1",
            agent: "main",
            isMeta: false,
            isAdditionalData: false,
            isCompactInternal: false,
            isSummary: false,
            isSubAgent: false,
          },
          {
            role: "assistant",
            content: null,
            startsNewUserRequest: false,
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "balance", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "call_1", content: "42", conversationRequestId: "turn-1" },
        ],
      },
      "chat",
      { mode: "compat", onFieldDropped: (field) => observed.push(field) },
    );
    expect(encodeRequest(request, "responses", "gpt-6.1-terra", { mode: "compat" }).input).toEqual([
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Read the balance" }],
      },
      { type: "function_call", call_id: "call_1", name: "balance", arguments: "{}" },
      { type: "function_call_output", call_id: "call_1", output: "42" },
    ]);
    expect(observed).toEqual([
      "message.startsNewUserRequest",
      "message.conversationRequestId",
      "message.rootRequestId",
      "message.agent",
      "message.isMeta",
      "message.isAdditionalData",
      "message.isCompactInternal",
      "message.isSummary",
      "message.isSubAgent",
    ]);
  },
);

test.each([
  ["strict", { startsNewUserRequest: true }, "startsNewUserRequest"],
  ["strict", { messageId: "msg-1" }, "messageId"],
  ["strict", { model: "historical-model" }, "model"],
  ["strict", { stepSeq: 3 }, "stepSeq"],
  ["compat", { phase: "final_answer" }, "phase"],
  ["compat", { max_tokens: 10 }, "max_tokens"],
  ["compat", { service_tier: "priority" }, "service_tier"],
  ["compat", { provider_specific_fields: { cache: true } }, "provider_specific_fields"],
] as const)(
  "%s Chat conversion rejects unsupported message semantics or strict extensions %j",
  (mode, fields, key) => {
    expect(() =>
      decodeRequest({ messages: [{ role: "user", content: "Hello", ...fields }] }, "chat", {
        mode,
      }),
    ).toThrow(`Cross-protocol conversion cannot preserve message.${key}`);
  },
);

test("unknown content-block fields and non-message Responses fields still fail in compat", () => {
  expect(() =>
    decodeRequest(
      {
        messages: [{ role: "user", content: [{ type: "text", text: "hello", stepSeq: 3 }] }],
      },
      "chat",
      { mode: "compat" },
    ),
  ).toThrow("cannot preserve content.stepSeq");
  expect(() =>
    decodeRequest(
      {
        input: [{ type: "function_call_output", call_id: "call_1", output: "42", stepSeq: 3 }],
      },
      "responses",
      { mode: "compat" },
    ),
  ).toThrow("cannot preserve input.stepSeq");
});

test("symptom: Responses echoed input items with id/status and text-array function_call_output fail conversion", () => {
  const decoded = decodeRequest(
    {
      input: [
        {
          type: "message",
          id: "msg_1",
          status: "completed",
          role: "user",
          content: [{ type: "input_text", text: "Check weather" }],
        },
        {
          type: "function_call",
          id: "fc_1",
          status: "completed",
          call_id: "call_1",
          name: "weather",
          arguments: '{"city":"Tokyo"}',
        },
        {
          type: "function_call_output",
          id: "fco_1",
          status: "completed",
          call_id: "call_1",
          output: [
            { type: "input_text", text: "Sunny" },
            { type: "output_text", text: "22C" },
          ],
        },
      ],
    },
    "responses",
  );
  const chat = encodeRequest(decoded, "chat", "gpt-5");
  expect(chat.messages).toEqual([
    { role: "user", content: [{ type: "text", text: "Check weather" }] },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "weather", arguments: '{"city":"Tokyo"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "Sunny\n22C" },
  ]);

  const imageResult = decodeRequest(
    {
      input: [
        {
          type: "function_call_output",
          call_id: "call_1",
          output: [{ type: "input_image", image_url: "https://example.com/a.png" }],
        },
      ],
    },
    "responses",
  );
  expect(() => encodeRequest(imageResult, "chat", "gpt-5")).toThrow(
    "structured function_call_output",
  );
});

test.each(["strict", "compat"] as const)(
  "symptom: Responses rejects its previous output text with empty annotations in %s mode",
  (mode) => {
    const completion = decodeResponse(
      { choices: [{ message: { content: "Paris" }, finish_reason: "stop" }] },
      "chat",
      "openai",
    );
    const previous = encodeResponse(completion, "responses", "model");
    expect(previous.output).toMatchObject([
      { content: [{ type: "output_text", text: "Paris", annotations: [] }] },
    ]);
    const history = decodeRequest(
      {
        input: [
          ...(previous.output as unknown[]),
          { type: "message", role: "user", content: [{ type: "input_text", text: "Repeat it" }] },
        ],
      },
      "responses",
      { mode },
    );
    expect(encodeRequest(history, "chat", "model").messages).toEqual([
      { role: "assistant", content: [{ type: "text", text: "Paris" }] },
      { role: "user", content: [{ type: "text", text: "Repeat it" }] },
    ]);
  },
);

test.each([
  [
    "citation",
    [{ type: "url_citation", url: "https://example.com", start_index: 0, end_index: 5 }],
  ],
  ["non-array annotations", null],
] as const)("strict Responses conversion rejects output text with %s", (_label, annotations) => {
  expect(() =>
    decodeRequest(
      {
        input: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Paris", annotations }],
          },
        ],
      },
      "responses",
      { mode: "strict" },
    ),
  ).toThrow("content.annotations");
});

test("symptom: Responses reasoning.summary fails in compat mode while remaining rejected in strict mode", () => {
  const dropped: string[] = [];
  const compat = decodeRequest(
    { input: "solve", reasoning: { effort: "high", summary: "auto" } },
    "responses",
    { mode: "compat", onFieldDropped: (f) => dropped.push(f) },
  );
  expect(compat.reasoningEffort).toBe("high");
  expect(dropped).toEqual(["reasoning.summary"]);

  expect(() =>
    decodeRequest({ input: "solve", reasoning: { effort: "high", summary: "auto" } }, "responses", {
      mode: "strict",
    }),
  ).toThrow("reasoning.summary");

  expect(() =>
    decodeRequest({ input: "solve", reasoning: { effort: "high", summary: 123 } }, "responses", {
      mode: "compat",
    }),
  ).toThrow("reasoning.summary");
});

test("symptom: Anthropic tool_result text-block arrays and compat is_error fail conversion", () => {
  const textBlocksReq = {
    messages: [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "tu_1", name: "search", input: { q: "a" } }],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tu_1",
            content: [
              { type: "text", text: "first line" },
              { type: "text", text: "second line" },
            ],
          },
        ],
      },
    ],
  };
  const strictDecoded = decodeRequest(textBlocksReq, "messages", { mode: "strict" });
  const chatOut = encodeRequest(strictDecoded, "chat", "gpt-5");
  expect(chatOut.messages).toEqual([
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "tu_1", type: "function", function: { name: "search", arguments: '{"q":"a"}' } },
      ],
    },
    { role: "tool", tool_call_id: "tu_1", content: "first line\nsecond line" },
  ]);

  const errorToolReq = {
    messages: [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tu_1", is_error: true, content: "boom" }],
      },
    ],
  };
  expect(() => decodeRequest(errorToolReq, "messages", { mode: "strict" })).toThrow(
    "error or structured tool result",
  );
  const dropped: string[] = [];
  const compatError = decodeRequest(errorToolReq, "messages", {
    mode: "compat",
    onFieldDropped: (f) => dropped.push(f),
  });
  expect(dropped).toEqual(["tool_result.is_error"]);
  expect(compatError.messages[0]?.parts[0]).toEqual({
    type: "result",
    id: "tu_1",
    name: "",
    content: "boom",
  });

  expect(() =>
    decodeRequest(
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "tu_1", is_error: "yes", content: "boom" },
            ],
          },
        ],
      },
      "messages",
      { mode: "compat" },
    ),
  ).toThrow("error or structured tool result");
});

test("symptom: Anthropic thinking parameter fails cross-protocol conversion", () => {
  expect(
    decodeRequest(
      { messages: [{ role: "user", content: "hi" }], thinking: { type: "disabled" } },
      "messages",
    ).reasoningEffort,
  ).toBe("none");

  expect(() =>
    decodeRequest(
      {
        messages: [{ role: "user", content: "hi" }],
        thinking: { type: "enabled", budget_tokens: 4096 },
      },
      "messages",
      { mode: "strict" },
    ),
  ).toThrow("thinking.budget_tokens");

  const budgetCases: Array<[number, string]> = [
    [1024, "low"],
    [4096, "medium"],
    [16384, "high"],
  ];
  for (const [budget, expected] of budgetCases) {
    const dropped: string[] = [];
    const decoded = decodeRequest(
      {
        messages: [{ role: "user", content: "hi" }],
        thinking: { type: "enabled", budget_tokens: budget },
      },
      "messages",
      { mode: "compat", onFieldDropped: (f) => dropped.push(f) },
    );
    expect(decoded.reasoningEffort, String(budget)).toBe(expected);
    expect(dropped).toEqual(["thinking.budget_tokens"]);
  }

  const withExplicitEffort = decodeRequest(
    {
      messages: [{ role: "user", content: "hi" }],
      output_config: { effort: "low" },
      thinking: { type: "adaptive" },
    },
    "messages",
  );
  expect(withExplicitEffort.reasoningEffort).toBe("low");

  expect(() =>
    decodeRequest(
      {
        messages: [{ role: "user", content: "hi" }],
        output_config: { effort: "high" },
        thinking: { type: "disabled" },
      },
      "messages",
    ),
  ).toThrow("thinking");

  expect(() =>
    decodeRequest(
      {
        messages: [{ role: "user", content: "hi" }],
        output_config: { effort: "none" },
        thinking: { type: "adaptive" },
      },
      "messages",
    ),
  ).toThrow("thinking");

  expect(() =>
    decodeRequest(
      {
        messages: [{ role: "user", content: "hi" }],
        thinking: { type: "disabled", budget_tokens: 4096 },
      },
      "messages",
    ),
  ).toThrow("thinking.budget_tokens");

  expect(() =>
    decodeRequest(
      {
        messages: [{ role: "user", content: "hi" }],
        output_config: { effort: "low" },
        thinking: { type: "enabled", budget_tokens: 4096 },
      },
      "messages",
      { mode: "strict" },
    ),
  ).toThrow("thinking.budget_tokens");
  const conflictDrops: string[] = [];
  const conflictCompat = decodeRequest(
    {
      messages: [{ role: "user", content: "hi" }],
      output_config: { effort: "low" },
      thinking: { type: "enabled", budget_tokens: 16384 },
    },
    "messages",
    { mode: "compat", onFieldDropped: (f) => conflictDrops.push(f) },
  );
  expect(conflictCompat.reasoningEffort).toBe("low");
  expect(conflictDrops).toEqual(["thinking.budget_tokens"]);

  for (const badBudget of [0, -1, 1.5, "2048", Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
    for (const mode of ["strict", "compat"] as const) {
      expect(() =>
        decodeRequest(
          {
            messages: [{ role: "user", content: "hi" }],
            thinking: { type: "enabled", budget_tokens: badBudget },
          },
          "messages",
          { mode },
        ),
      ).toThrow("thinking.budget_tokens");
    }
  }
  expect(() =>
    decodeRequest(
      { messages: [{ role: "user", content: "hi" }], thinking: { type: "unknown" } },
      "messages",
      { mode: "compat" },
    ),
  ).toThrow("thinking");
  expect(() =>
    decodeRequest(
      { messages: [{ role: "user", content: "hi" }], output_config: { effort: "   " } },
      "messages",
      { mode: "compat" },
    ),
  ).toThrow("output_config.effort");
});

test("symptom: compat conversion silently drops the MiniMax reasoning extension", () => {
  const body = { messages: [{ role: "user", content: "hi" }], reasoning_split: true };
  expect(() => decodeRequest(body, "chat", { mode: "strict" })).toThrow("reasoning_split");
  expect(() => decodeRequest(body, "chat", { mode: "compat" })).toThrow("reasoning_split");
});

test("expanded compat top-level hint fields drop in compat mode and reject in strict mode", () => {
  const chatDrops: string[] = [];
  decodeRequest(
    {
      messages: [{ role: "user", content: "hi" }],
      frequency_penalty: 0.2,
      presence_penalty: 0.1,
      prompt_cache_key: "cache-1",
    },
    "chat",
    { mode: "compat", onFieldDropped: (f) => chatDrops.push(f) },
  );
  expect(chatDrops).toEqual(["frequency_penalty", "presence_penalty"]);
  expect(() =>
    decodeRequest({ messages: [{ role: "user", content: "hi" }], frequency_penalty: 0.2 }, "chat", {
      mode: "strict",
    }),
  ).toThrow("frequency_penalty");

  const respDrops: string[] = [];
  decodeRequest(
    {
      input: "hi",
      truncation: "auto",
      include: ["reasoning.encrypted_content"],
      prompt_cache_key: "cache-2",
    },
    "responses",
    { mode: "compat", onFieldDropped: (f) => respDrops.push(f) },
  );
  expect(respDrops).toEqual(["truncation", "include"]);

  const geminiDrops: string[] = [];
  decodeRequest(
    {
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      safety_settings: [{ category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" }],
    },
    "gemini",
    { mode: "compat", onFieldDropped: (f) => geminiDrops.push(f) },
  );
  expect(geminiDrops).toEqual(["safety_settings"]);
});

test("symptom: Gemini snake_case request fields fail decoding and duplicate camel/snake aliases silently collide", () => {
  const dropped: string[] = [];
  const decoded = decodeRequest(
    {
      system_instruction: { parts: [{ text: "Be helpful" }] },
      contents: [
        {
          role: "user",
          parts: [{ text: "describe" }, { inline_data: { mime_type: "image/png", data: "AAAA" } }],
        },
        {
          role: "model",
          parts: [
            { thought: true, text: "let me check", thought_signature: "sig-1" },
            { function_call: { id: "c1", name: "lookup", args: { q: "x" } } },
          ],
        },
        {
          role: "user",
          parts: [{ function_response: { id: "c1", name: "lookup", response: { val: 42 } } }],
        },
      ],
      tools: [
        {
          function_declarations: [
            { name: "lookup", description: "find", parameters_json_schema: { type: "object" } },
            { name: "unused", parameters: { type: "object" } },
          ],
        },
      ],
      tool_config: {
        function_calling_config: {
          mode: "ANY",
          allowed_function_names: ["lookup"],
        },
      },
      generation_config: {
        max_output_tokens: 256,
        temperature: 0.3,
        top_p: 0.9,
        top_k: 32,
        stop_sequences: ["END"],
        response_mime_type: "application/json",
        response_json_schema: { type: "object", properties: { ok: { type: "boolean" } } },
      },
    },
    "gemini",
    { mode: "compat", onFieldDropped: (f) => dropped.push(f) },
  );
  expect(dropped).toEqual(["part.thoughtSignature"]);
  expect(decoded.maxTokens).toBe(256);
  expect(decoded.temperature).toBe(0.3);
  expect(decoded.topP).toBe(0.9);
  expect(decoded.topK).toBe(32);
  expect(decoded.stop).toEqual(["END"]);
  expect(decoded.tools.map((t) => t.name)).toEqual(["lookup"]);
  expect(decoded.toolChoice).toEqual({ name: "lookup" });
  expect(decoded.outputFormat).toEqual({
    type: "json_schema",
    schema: { type: "object", properties: { ok: { type: "boolean" } } },
  });

  const chat = encodeRequest(decoded, "chat", "gpt-5", { mode: "compat" });
  expect(chat.max_completion_tokens).toBe(256);
  expect(chat.response_format).toEqual({
    type: "json_schema",
    json_schema: {
      name: "response",
      schema: { type: "object", properties: { ok: { type: "boolean" } } },
    },
  });

  expect(() =>
    decodeRequest(
      {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        generationConfig: { maxOutputTokens: 10 },
        generation_config: { max_output_tokens: 20 },
      },
      "gemini",
    ),
  ).toThrow("generationConfig");

  expect(() =>
    decodeRequest(
      {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        generation_config: { maxOutputTokens: 10, max_output_tokens: 20 },
      },
      "gemini",
    ),
  ).toThrow("generationConfig.maxOutputTokens");

  const nullAliases = decodeRequest(
    {
      contents: [{ role: "user", parts: [{ text: "hi", thought_signature: null }] }],
      generationConfig: null,
      generation_config: {
        max_output_tokens: null,
        temperature: null,
        top_p: null,
        top_k: null,
        stop_sequences: null,
      },
      serviceTier: "STANDARD",
    },
    "gemini",
    { mode: "compat" },
  );
  expect(nullAliases.maxTokens).toBeUndefined();
  expect(nullAliases.topP).toBeUndefined();
  expect(nullAliases.topK).toBeUndefined();
  expect(nullAliases.droppedFields).toContain("serviceTier");

  const nullResponsesMax = decodeRequest(
    { input: "hi", max_output_tokens: null, top_p: null },
    "responses",
  );
  expect(nullResponsesMax.maxTokens).toBeUndefined();
  expect(nullResponsesMax.topP).toBeUndefined();
});

test("encodeRequest honors defaultMaxTokens for messages target only when request.maxTokens is unset", () => {
  const withoutMax = decodeRequest({ messages: [{ role: "user", content: "hi" }] }, "chat");
  expect(
    encodeRequest(withoutMax, "messages", "claude-sonnet", { defaultMaxTokens: 65536 }).max_tokens,
  ).toBe(65536);

  const withMax = decodeRequest(
    { messages: [{ role: "user", content: "hi" }], max_tokens: 512 },
    "chat",
  );
  expect(
    encodeRequest(withMax, "messages", "claude-sonnet", { defaultMaxTokens: 65536 }).max_tokens,
  ).toBe(512);
});

test("symptom: reasoning-only items interrupt parallel Chat tool results when images are attached", () => {
  const image = "https://example.invalid/first.png";
  const other = "https://example.invalid/second.png";
  const result = (id: string, image_url: string) => ({
    type: "function_call_output",
    call_id: id,
    output: [{ type: "input_image", image_url }],
  });
  const decoded = decodeRequest(
    {
      input: [
        { type: "function_call", call_id: "call_first", name: "first", arguments: "{}" },
        { type: "function_call", call_id: "call_second", name: "second", arguments: "{}" },
        result("call_first", image),
        { type: "reasoning", summary: [{ type: "summary_text", text: "Consider both images" }] },
        result("call_second", other),
      ],
    },
    "responses",
    { mode: "compat" },
  );
  expect(encodeRequest(decoded, "chat", "model", { mode: "compat" }).messages).toMatchObject([
    { role: "assistant" },
    { role: "tool", tool_call_id: "call_first", content: "[Tool returned images]" },
    { role: "tool", tool_call_id: "call_second", content: "[Tool returned images]" },
    {
      role: "user",
      content: [
        { type: "text" },
        { type: "image_url", image_url: { url: image } },
        { type: "text" },
        { type: "image_url", image_url: { url: other } },
      ],
    },
  ]);
});

test("symptom: Responses tool image detail is rejected before choosing a protocol", () => {
  const image_url = "https://example.invalid/chart.png";
  const decoded = decodeRequest(
    {
      input: [
        {
          type: "function_call_output",
          call_id: "call_chart",
          output: [{ type: "input_image", image_url, detail: "high" }],
        },
      ],
    },
    "responses",
  );
  expect(encodeRequest(decoded, "chat", "model", { mode: "compat" }).messages).toMatchObject([
    { role: "tool", tool_call_id: "call_chart" },
    {
      role: "user",
      content: [
        { type: "text" },
        { type: "image_url", image_url: { url: image_url, detail: "high" } },
      ],
    },
  ]);
  expect(() => encodeRequest(decoded, "messages", "model")).toThrow(
    "function_call_output.image.detail",
  );
  const droppedFields: string[] = [];
  expect(
    encodeRequest(decoded, "messages", "model", { mode: "compat", droppedFields }).messages,
  ).toMatchObject([
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "call_chart",
          content: [{ type: "image", source: { type: "url", url: image_url } }],
        },
      ],
    },
  ]);
  expect(droppedFields).toEqual(["function_call_output.image.detail"]);
});

test("symptom: image tool result without a call ID would emit an empty Messages tool_use_id", () => {
  expect(() =>
    decodeRequest(
      {
        input: [
          {
            type: "function_call_output",
            output: [{ type: "input_image", image_url: "https://example.invalid/image.png" }],
          },
        ],
      },
      "responses",
    ),
  ).toThrow("tool result without call ID");
});

test("property: cross-format OpenAI requests retain prompt cache keys and report unsupported targets", () => {
  for (const source of ["chat", "responses"] as const) {
    for (const key of ["", "account-42", "前缀🙂"]) {
      const req = decodeRequest(
        {
          ...(source === "chat"
            ? { messages: [{ role: "user", content: "hi" }] }
            : { input: "hi" }),
          prompt_cache_key: key,
        },
        source,
      );
      expect(
        encodeRequest(req, source === "chat" ? "responses" : "chat", "m").prompt_cache_key,
      ).toBe(key);
      for (const target of ["messages", "gemini"] as const) {
        expect(() => encodeRequest(req, target, "m")).toThrow("prompt_cache_key");
        const droppedFields: string[] = [];
        expect(
          encodeRequest(req, target, "m", { mode: "compat", droppedFields }),
        ).not.toHaveProperty("prompt_cache_key");
        expect(droppedFields).toContain("prompt_cache_key");
      }
    }
  }
});
test.each([1, 3, 6])(
  "symptom: generic Chat accepts a private reasoning alias in a %i-turn history",
  (turns) => {
    const messages = Array.from({ length: turns }, (_, turn) => [
      { role: "user", content: `Question ${turn}` },
      { role: "assistant", content: `Answer ${turn}` },
    ]).flat();
    expect(decodeRequest({ messages }, "chat").messages).toHaveLength(turns * 2);
    for (let turn = 0; turn < turns; turn++) {
      const invalid = messages.map((message, index) =>
        index === 2 * turn + 1 ? { ...message, reasoning: `Vendor thought ${turn}` } : message,
      );
      expect(() => decodeRequest({ messages: invalid }, "chat"), `assistant turn ${turn}`).toThrow(
        "message.reasoning",
      );
    }
  },
);
