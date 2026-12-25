import { expect, test } from "bun:test";
import { decodeResponse, encodeResponse } from "../response.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

const modes = ["strict", "compat"] as const;
const loss = expect.objectContaining({ code: "conversion_loss", status: 422 });

test("Responses text survives encoding and reuse as conversation history", () => {
  for (const mode of modes) {
    for (const answer of ["a", "line one\nline two", "答🙂", "  answer  "]) {
      const reply = encodeResponse(
        decodeResponse(
          { choices: [{ message: { content: answer }, finish_reason: "stop" }] },
          "chat",
          "openai",
        ),
        "responses",
        "model",
      );
      const history = {
        input: [...(reply.output as unknown[]), { role: "user", content: "continue" }],
      };
      expect(
        encodeRequest(decodeRequest(history, "responses", { mode }), "chat", "model").messages,
      ).toEqual([
        { role: "assistant", content: [{ type: "text", text: answer }] },
        { role: "user", content: [{ type: "text", text: "continue" }] },
      ]);
    }
  }
});

test("Responses item metadata leaves the tool result ID and ordered text unchanged", () => {
  for (const mask of [0, 1, 2, 3]) {
    for (const segments of [["first"], ["x", "中", "third\nline"]]) {
      const meta = (ordinal: number) => ({
        ...(mask & 1 ? { id: "item-" + ordinal } : {}),
        ...(mask & 2 ? { status: "completed" } : {}),
      });
      const input = [
        { type: "function_call", call_id: "call-A", name: "lookup", arguments: "{}", ...meta(0) },
        {
          type: "function_call_output",
          call_id: "call-A",
          ...meta(1),
          output: segments.map((text, index) => ({
            type: index % 2 ? "input_text" : "output_text",
            text,
          })),
        },
      ];
      expect(
        encodeRequest(decodeRequest({ input }, "responses"), "chat", "m").messages,
      ).toMatchObject([
        { role: "assistant", tool_calls: [{ id: "call-A", function: { name: "lookup" } }] },
        { role: "tool", tool_call_id: "call-A", content: segments.join("\n") },
      ]);
    }
  }
});

test("compatible Responses summaries record one loss without changing effort", () => {
  for (const effort of ["low", "medium", "high"]) {
    for (const summary of ["auto", "concise", "detailed"]) {
      const input = { input: "solve", reasoning: { effort, summary } };
      const dropped: string[] = [];
      const decoded = decodeRequest(input, "responses", {
        mode: "compat",
        onFieldDropped: (field) => dropped.push(field),
      });
      expect(decoded.reasoningEffort).toBe(effort);
      expect(dropped).toEqual(["reasoning.summary"]);
      expect(() => decodeRequest(input, "responses", { mode: "strict" })).toThrow(loss);
    }
  }
});

test("Messages tool error metadata and text blocks follow the conversion mode", () => {
  for (const mode of modes) {
    for (const isError of [undefined, false, true]) {
      for (const segments of [["ok"], ["", "answer", "🙂"]]) {
        const body = {
          messages: [
            {
              role: "assistant",
              content: [{ type: "tool_use", id: "t1", name: "read", input: {} }],
            },
            {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "t1",
                  content: segments.map((text) => ({ type: "text", text })),
                  is_error: isError,
                },
              ],
            },
          ],
        };
        const dropped: string[] = [];
        const read = () =>
          decodeRequest(body, "messages", { mode, onFieldDropped: (f) => dropped.push(f) });
        if (isError && mode === "strict") {
          expect(read).toThrow(loss);
        } else {
          expect(encodeRequest(read(), "chat", "m").messages).toMatchObject([
            { role: "assistant" },
            { role: "tool", tool_call_id: "t1", content: segments.join("\n") },
          ]);
          expect(dropped).toEqual(isError ? ["tool_result.is_error"] : []);
        }
      }
    }
  }
});

test("reasoning items between parallel image results preserve tool and image identities in Chat", () => {
  for (const count of [2, 3, 4]) {
    const calls = Array.from({ length: count }, (_, index) => ({
      type: "function_call",
      name: "draw",
      call_id: "call-" + index,
      arguments: "{}",
    }));
    const replies = calls.toReversed().map(({ call_id }) => ({
      type: "function_call_output",
      call_id,
      output: [{ type: "input_image", image_url: "https://images.example/" + call_id }],
    }));
    for (let mask = 0; mask < 2 ** (count - 1); mask++) {
      const input = [
        ...calls,
        ...replies.flatMap((reply, index) => [
          reply,
          ...(mask & (1 << index)
            ? [{ type: "reasoning", summary: [{ type: "summary_text", text: "consider" }] }]
            : []),
        ]),
      ];
      const normalized = decodeRequest({ input }, "responses", { mode: "compat" });
      const result = encodeRequest(normalized, "chat", "m", { mode: "compat" }).messages as {
        role: string;
        tool_call_id?: string;
        content: unknown;
      }[];
      expect(result.map((message) => message.role)).toEqual([
        "assistant",
        ...replies.map(() => "tool"),
        "user",
      ]);
      expect(result.slice(1, -1).map((message) => message.tool_call_id)).toEqual(
        replies.map((reply) => reply.call_id),
      );
      const parts = result.at(-1)!.content as { type: string; image_url?: { url: string } }[];
      expect(
        parts.filter((part) => part.type === "image_url").map((part) => part.image_url!.url),
      ).toEqual(replies.map((reply) => reply.output[0]!.image_url));
    }
  }
});

test("Responses image details survive compatible targets and are recorded once when dropped", () => {
  for (const detail of ["low", "high"] as const) {
    for (const count of [1, 3]) {
      const urls = Array.from({ length: count }, (_, i) => "https://images.example/" + i);
      const output = urls.map((image_url) => ({ type: "input_image", image_url, detail }));
      const decode = (call_id: string | undefined) =>
        decodeRequest({ input: [{ type: "function_call_output", call_id, output }] }, "responses");
      for (const invalidId of [undefined, "", "   "]) expect(() => decode(invalidId)).toThrow(loss);
      const request = decode("image-call");
      const chat = encodeRequest(request, "chat", "m", { mode: "compat" }).messages as {
        content: unknown;
      }[];
      const parts = chat.at(-1)!.content as { type: string; image_url?: unknown }[];
      expect(
        parts.filter((part) => part.type === "image_url").map((part) => part.image_url),
      ).toEqual(urls.map((url) => ({ url, detail })));
      expect(() => encodeRequest(request, "messages", "m", { mode: "strict" })).toThrow(loss);
      const droppedFields: string[] = [];
      expect(
        encodeRequest(request, "messages", "m", { mode: "compat", droppedFields }).messages,
      ).toMatchObject([
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "image-call",
              content: urls.map((url) => ({ type: "image", source: { type: "url", url } })),
            },
          ],
        },
      ]);
      expect(droppedFields).toEqual(["function_call_output.image.detail"]);
    }
  }
});

test("Gemini allowed names select exactly the declared subset independent of list order", () => {
  const names = ["search", "sort", "count", "store"];
  const read = (allowedFunctionNames: string[]) =>
    decodeRequest(
      {
        contents: [{ role: "user", parts: [{ text: "go" }] }],
        tools: [
          { functionDeclarations: names.map((name) => ({ name, parameters: { type: "object" } })) },
        ],
        toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames } },
      },
      "gemini",
    );
  expect(() => read([])).toThrow(loss);
  for (let mask = 1; mask < 2 ** names.length; mask++) {
    const chosen = names.filter((_, index) => mask & (1 << index));
    for (const order of [chosen, chosen.toReversed()]) {
      const request = read(order);
      expect(request.tools.map((tool) => tool.name)).toEqual(chosen);
      expect(request.toolChoice).toEqual(chosen.length === 1 ? { name: chosen[0]! } : "required");
      expect(() => read([...order, "absent"])).toThrow(loss);
    }
  }
});

test("stop sequences survive expressive targets and are rejected or recorded for Responses", () => {
  for (const stop of [[], ["END"], ["</s>", "雪", "x\ny"]]) {
    const normalized = decodeRequest({ messages: [{ role: "user", content: "go" }], stop }, "chat");
    expect(encodeRequest(normalized, "messages", "m").stop_sequences).toEqual(stop);
    expect(encodeRequest(normalized, "gemini", "m").generationConfig).toMatchObject({
      stopSequences: stop,
    });
    for (const mode of modes) {
      const droppedFields: string[] = [];
      const convert = () => encodeRequest(normalized, "responses", "m", { mode, droppedFields });
      if (stop.length && mode === "strict") expect(convert).toThrow(loss);
      else {
        expect(convert().stop).toBeUndefined();
        expect(droppedFields).toEqual(stop.length ? ["stop"] : []);
      }
    }
  }
});

test("symptom: Codex Responses include, text.verbosity, reasoning.generate_summary, and custom grammar tool.format convert in compat and reject in strict", () => {
  const codexBody = {
    instructions: "You are Codex.",
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "fix bug" }] }],
    include: ["reasoning.encrypted_content"],
    text: { verbosity: "medium" },
    reasoning: { effort: "medium", summary: "auto", generate_summary: "concise" },
    tools: [
      {
        type: "custom",
        name: "apply_patch",
        description: "Apply patch",
        format: { type: "grammar", syntax: "lark", definition: "start: /./+" },
      },
    ],
    store: false,
    stream: true,
  };
  expect(() => decodeRequest(codexBody, "responses", { mode: "strict" })).toThrow(loss);

  const dropped: string[] = [];
  const decoded = decodeRequest(codexBody, "responses", {
    mode: "compat",
    onFieldDropped: (field) => dropped.push(field),
  });
  expect(dropped).toEqual([
    "tool.format",
    "include",
    "text.verbosity",
    "reasoning.summary",
    "reasoning.generate_summary",
  ]);
  expect(decoded.reasoningEffort).toBe("medium");
  expect(decoded.tools.map((t) => t.name)).toEqual(["apply_patch"]);
  const chat = encodeRequest(decoded, "chat", "deepseek-flash", { mode: "compat" });
  expect(chat.reasoning_effort).toBe("medium");
  expect(chat.tools).toHaveLength(1);
});

test("symptom: Claude Code Messages context_management converts in compat and rejects in strict", () => {
  const claudeBody = {
    max_tokens: 1024,
    messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    context_management: { edits: [] },
  };
  expect(() => decodeRequest(claudeBody, "messages", { mode: "strict" })).toThrow(loss);
  const dropped: string[] = [];
  const decoded = decodeRequest(claudeBody, "messages", {
    mode: "compat",
    onFieldDropped: (field) => dropped.push(field),
  });
  expect(dropped).toEqual(["context_management"]);
  expect(decoded.messages).toHaveLength(1);
});
