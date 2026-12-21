import { expect, test } from "bun:test";
import { StreamTranslator } from "../stream.ts";
import { estimateRequestTokens, requestCharacters } from "../../index.ts";
import { measureRequestInputTokens } from "../characters.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

test("encodeRequest preserves reasoning history on Chat when reasoningField is configured", () => {
  const req = decodeRequest(
    {
      model: "claude",
      max_tokens: 256,
      messages: [
        { role: "user", content: "Solve 2+2" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Two plus two equals four" },
            { type: "text", text: "4" },
          ],
        },
        { role: "user", content: "Now add 3" },
      ],
    },
    "messages",
  );
  const encoded = encodeRequest(req, "chat", "deepseek-flash", {
    reasoningField: "reasoning_content",
  });
  expect((encoded.messages as Record<string, unknown>[])[1]).toMatchObject({
    role: "assistant",
    reasoning_content: "Two plus two equals four",
    content: [{ type: "text", text: "4" }],
  });
});

test("property: Chat can preserve reasoning text but must report lost Anthropic signatures", () => {
  for (const thinking of ["check", "中文", ""]) {
    const req = decodeRequest(
      {
        model: "claude",
        max_tokens: 128,
        messages: [
          { role: "user", content: "Question" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking, signature: "c2lnbmF0dXJl" },
              { type: "text", text: "Answer" },
            ],
          },
        ],
      },
      "messages",
    );
    for (const reasoningField of ["reasoning_content", "reasoning"]) {
      expect(() =>
        encodeRequest(req, "chat", "upstream", { mode: "strict", reasoningField }),
      ).toThrow("reasoning_history.signature");
      const droppedFields: string[] = [];
      const wire = encodeRequest(req, "chat", "upstream", {
        mode: "compat",
        reasoningField,
        droppedFields,
      });
      expect((wire.messages as Record<string, unknown>[])[1]?.[reasoningField]).toBe(thinking);
      expect(droppedFields).toEqual(["reasoning_history.signature"]);
    }
  }
});

test("compat mode degrades strict json_schema and json_object for Messages and Gemini while strict rejects", () => {
  const schemaReq = decodeRequest(
    {
      model: "gpt",
      messages: [{ role: "user", content: "Return JSON" }],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "answer",
          strict: true,
          schema: { type: "object", properties: { ok: { type: "boolean" } } },
        },
      },
    },
    "chat",
  );
  expect(() => encodeRequest(schemaReq, "messages", "claude", { mode: "strict" })).toThrow();
  const droppedMessages: string[] = [];
  const encodedMessages = encodeRequest(schemaReq, "messages", "claude", {
    mode: "compat",
    droppedFields: droppedMessages,
  });
  expect(droppedMessages).toContain("strict_output_validation");
  expect(encodedMessages.output_config).toEqual({
    format: {
      type: "json_schema",
      schema: { type: "object", properties: { ok: { type: "boolean" } } },
    },
  });

  const objReq = decodeRequest(
    {
      model: "gpt",
      messages: [{ role: "user", content: "Return JSON" }],
      response_format: { type: "json_object" },
    },
    "chat",
  );
  expect(() => encodeRequest(objReq, "messages", "claude", { mode: "strict" })).toThrow();
  const droppedObj: string[] = [];
  const encodedObj = encodeRequest(objReq, "messages", "claude", {
    mode: "compat",
    droppedFields: droppedObj,
  });
  expect(droppedObj).toContain("response_format.json_object");
  expect(String(encodedObj.system)).toContain("JSON");
});

test("Responses stream translator emits reasoning_summary_part lifecycle and skips empty tool argument deltas", () => {
  const translator = new StreamTranslator("messages", "responses", "anthropic", "demo");
  const events = [
    {
      event: "message_start",
      data: JSON.stringify({
        type: "message_start",
        message: { id: "msg_1", usage: { input_tokens: 5 } },
      }),
    },
    {
      event: "content_block_start",
      data: JSON.stringify({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      }),
    },
    {
      event: "content_block_delta",
      data: JSON.stringify({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "step 1" },
      }),
    },
    {
      event: "content_block_start",
      data: JSON.stringify({
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "call_1", name: "ping", input: {} },
      }),
    },
    {
      event: "content_block_delta",
      data: JSON.stringify({
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"x":1}' },
      }),
    },
    {
      event: "message_delta",
      data: JSON.stringify({
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { output_tokens: 7 },
      }),
    },
    { event: "message_stop", data: JSON.stringify({ type: "message_stop" }) },
  ];
  const chunks = [
    ...events.flatMap((ev) => translator.consume({ id: "", wire: "", ...ev }).chunks),
    ...translator.finalize(),
  ];
  const wire = new TextDecoder().decode(Buffer.concat(chunks));
  expect(wire).toContain("event: response.reasoning_summary_part.added");
  expect(wire).toContain("event: response.reasoning_summary_part.done");
  expect(wire).not.toContain('"delta":""');
  expect(wire).toContain('"delta":"{\\"x\\":1}"');
});

test("requestCharacters supports rerank and estimateRequestTokens accounts for CJK and tool schemas", () => {
  expect(
    requestCharacters("rerank", {
      query: "gateway",
      documents: ["first doc", { text: "second doc" }],
    }),
  ).toBe(7 + 9 + 10);

  const cjk = estimateRequestTokens("messages", {
    messages: [{ role: "user", content: "请帮我分析这段网关代码的计费逻辑" }],
    tools: [
      {
        name: "search_docs",
        description: "Search internal technical docs",
        input_schema: { type: "object", properties: { q: { type: "string" } } },
      },
    ],
  });
  expect(cjk).toBeGreaterThan(35);
});

test("symptom: native media must not replace visible text and tool schema in the input estimate", () => {
  const text = "Document summary ".repeat(16);
  const tools = [{ name: "lookup", description: "Find reference material ".repeat(16) }];
  const image = { type: "image", source: { type: "base64", data: "A".repeat(1024) } };
  const geminiImage = { inlineData: { mimeType: "image/png", data: "A".repeat(1024) } };
  const cases = [
    {
      protocol: "messages",
      body: (media: boolean) => ({
        system: "Use the schema",
        tools,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "tool1",
                content: [{ type: "text", text }, ...(media ? [image] : [])],
              },
            ],
          },
        ],
      }),
    },
    {
      protocol: "responses",
      body: (media: boolean) => ({
        instructions: "Use the schema",
        tools,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text },
              ...(media ? [{ type: "input_image", image_url: "fixture" }] : []),
            ],
          },
        ],
      }),
    },
    {
      protocol: "gemini",
      body: (media: boolean) => ({
        tools,
        contents: [{ role: "user", parts: [{ text }, ...(media ? [geminiImage] : [])] }],
      }),
    },
  ] as const;
  for (const { protocol, body } of cases) {
    const withoutMedia = measureRequestInputTokens(protocol, body(false));
    const withMedia = measureRequestInputTokens(protocol, body(true));
    expect(withMedia.visibleTokens).toBeGreaterThan(100);
    expect(withMedia.visibleTokens).toBe(withoutMedia.visibleTokens);
    expect(withMedia.mediaEstimateTokens).toBe(256);
    expect(estimateRequestTokens(protocol, body(true))).toBe(withMedia.visibleTokens + 256);
  }
});
