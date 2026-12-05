import { expect, test } from "bun:test";
import { invokeInference } from "./proxy-response-harness.ts";
import {
  usage,
  chatUsage,
  geminiUsage,
  options,
  policy,
  geminiFields,
  start,
  messageEnd,
  sourceFrames,
  jsonFrames,
  textBlock,
  toolBlock,
  chat,
  gemini,
} from "./conversation-moderation-fixture.ts";

const encoder = new TextEncoder();

test.each([false, true])(
  "symptom: Messages moderation moves approved text into another content block (tool only=%s)",
  async (toolOnly) => {
    const input = toolOnly
      ? [start, ...toolBlock(0), ...messageEnd]
      : [start, ...textBlock(0, "first"), ...toolBlock(1), ...textBlock(2, "last"), ...messageEnd];
    const result = await invokeInference(sourceFrames(input), {
      ...options,
      ...policy,
      operation: "messages",
      transformStreamContent: (text) => (text ? text.toUpperCase() : "approved()"),
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([usage]);
    const frames = jsonFrames(result.wire);
    expect(
      frames
        .filter(({ type }) => type.startsWith("content_block_"))
        .map((frame) => [
          frame.type,
          frame.index,
          frame.content_block?.type ?? frame.delta?.text ?? frame.delta?.partial_json ?? null,
        ]),
    ).toEqual(
      toolOnly
        ? [
            ["content_block_start", 0, "tool_use"],
            ["content_block_delta", 0, "{}"],
            ["content_block_stop", 0, null],
            ["content_block_start", 1, "text"],
            ["content_block_delta", 1, "approved()"],
            ["content_block_stop", 1, null],
          ]
        : [
            ["content_block_start", 0, "text"],
            ["content_block_delta", 0, "FIRST"],
            ["content_block_stop", 0, null],
            ["content_block_start", 1, "tool_use"],
            ["content_block_delta", 1, "{}"],
            ["content_block_stop", 1, null],
            ["content_block_start", 2, "text"],
            ["content_block_delta", 2, "LAST"],
            ["content_block_stop", 2, null],
          ],
    );
    expect(frames.at(-2)?.delta.stop_reason).toBe("tool_use");
    expect(frames.at(-1)?.type).toBe("message_stop");
  },
);

test.each([false, true])(
  "symptom: Chat moderation gives approved chunks a different response identity (converted=%s)",
  async (converted) => {
    const body = converted
      ? sourceFrames([start, ...textBlock(0, "answer"), ...messageEnd])
      : sourceFrames(
          [
            chat({ role: "assistant" }),
            chat({ content: "answer" }),
            { ...chat({}, "stop"), usage: chatUsage },
          ],
          true,
        );
    const result = await invokeInference(body, {
      ...options,
      ...policy,
      operation: "chat",
      upstreamKind: converted ? "anthropic" : "openai",
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    const frames = jsonFrames(result.wire);
    const text = frames.find((frame) => frame.choices?.[0]?.delta?.content === "approved(answer)");
    expect(text?.id).toBe(frames[0]?.id);
    if (!converted) expect(text?.created).toBe(132);
    expect(frames.findIndex((frame) => frame.choices?.[0]?.finish_reason)).toBeGreaterThan(
      frames.indexOf(text),
    );
  },
);

test("symptom: Gemini moderation reorders tools and rounds an exact numeric argument", async () => {
  const body = sourceFrames([
    gemini(
      [
        { text: "first" },
        { functionCall: { name: "lookup", args: { record: 9 } } },
        { text: "last" },
      ],
      "STOP",
    ),
  ]).replace('"record":9', '"record":9007199254740993');
  const result = await invokeInference(body, {
    ...options,
    ...policy,
    operation: "gemini",
    fields: geminiFields,
    transformStreamContent: (text) => text.toUpperCase(),
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([usage]);
  const frames = jsonFrames(result.wire);
  const parts = frames.flatMap((frame) => frame.candidates?.[0]?.content?.parts ?? []);
  expect(parts.map((part) => part.text ?? part.functionCall?.name)).toEqual([
    "FIRST",
    "lookup",
    "LAST",
  ]);
  expect(result.wire).toContain('"record":9007199254740993');
  expect(result.wire).not.toContain('"record":9007199254740992');
  expect(
    frames.every(
      (frame) => frame.responseId === "gemini_upstream" && frame.modelVersion === "test-version",
    ),
  ).toBe(true);
  expect(frames.at(-1)?.candidates[0].finishReason).toBe("STOP");
  expect(frames.at(-1)?.usageMetadata).toEqual(geminiUsage);
});

test.each(["chat", "messages", "gemini"] as const)(
  "symptom: a WASM %s completion appears before settlement and loses metadata when coalesced",
  async (operation) => {
    const providerFrames =
      operation === "chat"
        ? [
            chat({ role: "assistant" }),
            { ...chat({ content: "answer" }, "stop"), usage: chatUsage },
          ]
        : operation === "messages"
          ? [start, ...textBlock(0, "answer"), ...messageEnd]
          : [gemini([{ text: "answer" }], "STOP")];
    const isFinish = (frame: Record<string, unknown>) =>
      operation === "chat"
        ? (frame.choices as { finish_reason?: string }[] | undefined)?.some(
            (choice) => choice.finish_reason,
          )
        : operation === "messages"
          ? frame.type === "message_stop" ||
            Boolean((frame.delta as { stop_reason?: string })?.stop_reason)
          : (frame.candidates as { finishReason?: string }[] | undefined)?.some(
              (candidate) => candidate.finishReason,
            );
    const props = {
      ...options,
      ...policy,
      operation,
      ...(operation === "gemini" ? { fields: geminiFields } : {}),
      wasmStreamEvent: () => ({ done: true, usage, chunks: providerFrames }),
    };
    const body = sourceFrames([{ provider_complete: true }]);
    const failed = await invokeInference(body, { ...props, failSettlement: true });
    expect(failed.finalized).toEqual(["UNKNOWN"]);
    expect(failed.settledUsages).toEqual([]);
    expect(failed.wire).toContain("ledger_commit_failed");
    expect(jsonFrames(failed.wire).some(isFinish)).toBe(false);

    const succeeded = await invokeInference(body, props);
    expect(succeeded.finalized).toEqual(["SETTLED"]);
    expect(succeeded.settledUsages).toEqual([usage]);
    const frames = jsonFrames(succeeded.wire);
    const text = frames.findIndex((frame) => JSON.stringify(frame).includes("approved(answer)"));
    expect(text).toBeGreaterThanOrEqual(0);
    expect(frames.findIndex(isFinish)).toBeGreaterThan(text);
    if (operation === "chat") expect(frames.find(isFinish)?.usage).toEqual(chatUsage);
    if (operation === "gemini") expect(frames.find(isFinish)?.usageMetadata).toEqual(geminiUsage);
  },
);

test("symptom: failed legacy completion settlement sends a successful finish reason", async () => {
  const body = sourceFrames(
    [
      { choices: [{ index: 0, text: "answer", finish_reason: null }] },
      { choices: [{ index: 0, text: "", finish_reason: "stop" }], usage: chatUsage },
    ],
    true,
  );
  const result = await invokeInference(body, {
    ...options,
    operation: "completions",
    fields: { prompt: "hello" },
    failSettlement: true,
  });
  expect(result.finalized).toEqual(["UNKNOWN"]);
  expect(result.wire).toContain("ledger_commit_failed");
  expect(result.wire).toContain("answer");
  expect(result.wire).not.toContain('"finish_reason":"stop"');
  expect(result.wire).not.toContain("[DONE]");
});

test("property: fragmented CRLF chat preserves co-occurring role, refusal and finish metadata", async () => {
  const body = sourceFrames(
    [
      chat({ role: "assistant", content: "answer" }),
      { ...chat({ refusal: "separate refusal" }, "stop"), usage: chatUsage },
    ],
    true,
  )
    .replaceAll("data: ", "data:")
    .replaceAll("\n", "\r\n");
  const wire = encoder.encode(body);
  const result = await invokeInference(body, {
    ...options,
    ...policy,
    fields: { stream_options: { include_usage: true } },
    streamChunks: [wire.slice(0, 19), wire.slice(19, 47), wire.slice(47)],
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  const frames = jsonFrames(result.wire);
  const choices = frames.flatMap((frame) => frame.choices);
  expect(choices.map((choice) => choice.delta)).toEqual([
    { role: "assistant" },
    { content: "approved(answer" },
    { refusal: "separate refusal)" },
    {},
  ]);
  expect(choices.at(-1)?.finish_reason).toBe("stop");
  expect(frames.at(-1)?.usage).toEqual(chatUsage);
});

test("property: Gemini thought and terminal metadata survive review of adjacent text", async () => {
  const thoughtUsage = { ...geminiUsage, thoughtsTokenCount: 2, totalTokenCount: 21 };
  const body = sourceFrames([
    {
      ...gemini([{ text: "internal analysis", thought: true }, { text: "answer" }], "STOP"),
      usageMetadata: thoughtUsage,
    },
  ]);
  const result = await invokeInference(body, {
    ...options,
    ...policy,
    operation: "gemini",
    fields: geminiFields,
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  const frames = jsonFrames(result.wire);
  expect(frames.flatMap((frame) => frame.candidates[0]?.content?.parts ?? [])).toEqual([
    { text: "internal analysis", thought: true },
    { text: "approved(answer)" },
  ]);
  expect(frames.at(-1)?.candidates[0].finishReason).toBe("STOP");
  expect(frames.at(-1)?.usageMetadata).toEqual(thoughtUsage);
});

test.each(["chat", "messages", "gemini"] as const)(
  "symptom: a separate WASM %s finish event escapes a failed settlement without moderation",
  async (operation) => {
    const chunks =
      operation === "chat"
        ? [chat({ content: "answer" }), chat({}, "stop")]
        : operation === "messages"
          ? [start, ...textBlock(0, "answer"), ...messageEnd]
          : [gemini([{ text: "answer" }]), gemini([], "STOP")];
    const result = await invokeInference(sourceFrames([{ provider_complete: true }]), {
      ...options,
      operation,
      ...(operation === "gemini" ? { fields: geminiFields } : {}),
      failSettlement: true,
      wasmStreamEvent: () => ({ done: true, usage, chunks }),
    });
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.wire).toContain("answer");
    expect(result.wire).toContain("ledger_commit_failed");
    expect(result.wire).not.toContain('"finish_reason":"stop"');
    expect(result.wire).not.toContain('"stop_reason":"tool_use"');
    expect(result.wire).not.toContain('"finishReason":"STOP"');
    expect(result.wire).not.toContain('"type":"message_stop"');
    expect(result.wire).not.toContain("[DONE]");
  },
);

test("symptom: live Chat moderation publishes content before the assistant role in a mixed delta", async () => {
  const text = "x".repeat(200);
  const body = sourceFrames(
    [chat({ role: "assistant", content: text }), { ...chat({}, "stop"), usage: chatUsage }],
    true,
  );
  const result = await invokeInference(body, {
    ...options,
    outputPolicy: "on_stream_chunk",
    transformStreamContent: (content) => content,
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  const deltas = jsonFrames(result.wire).flatMap((frame) =>
    frame.choices.map((choice: { delta: unknown }) => choice.delta),
  );
  expect(deltas[0]).toEqual({ role: "assistant" });
  expect(deltas.map((delta) => delta.content ?? "").join("")).toBe(text);
});

test("symptom: Chat tools overtake an earlier text that is awaiting review", async () => {
  const body = sourceFrames(
    [
      chat({ role: "assistant" }),
      chat({ content: "before" }),
      chat({
        tool_calls: [
          {
            index: 0,
            id: "call_a",
            type: "function",
            function: { name: "lookup", arguments: "{}" },
          },
        ],
      }),
      { ...chat({ content: "after" }, "tool_calls"), usage: chatUsage },
    ],
    true,
  );
  const result = await invokeInference(body, {
    ...options,
    ...policy,
    transformStreamContent: (text) => text.toUpperCase(),
  });
  const deltas = jsonFrames(result.wire).map((frame) => frame.choices[0].delta);
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(
    deltas.map(
      (delta) => delta.role ?? delta.content ?? delta.tool_calls?.[0]?.function.name ?? "",
    ),
  ).toEqual(["assistant", "BEFORE", "lookup", "AFTER", ""]);
});

test("symptom: Chat moderation replays stale token probabilities with approved text", async () => {
  const frame = chat({ content: "answer" }, "stop");
  const body = sourceFrames(
    [
      {
        ...frame,
        usage: chatUsage,
        choices: [
          { ...frame.choices[0], logprobs: { content: [{ token: "answer", logprob: -1 }] } },
        ],
      },
    ],
    true,
  );
  const result = await invokeInference(body, { ...options, ...policy });
  expect(result.finalized).toEqual(["SETTLED"]);
  const frames = jsonFrames(result.wire);
  expect(frames.some((entry) => entry.choices[0].delta.content === "approved(answer)")).toBe(true);
  expect(frames.every((entry) => entry.choices[0].logprobs === undefined)).toBe(true);
});

test.each([0, 1, 2])(
  "property: Gemini review preserves signed and empty parts in rotation %i",
  async (offset) => {
    const original = [
      { text: "signed", thoughtSignature: "A1" },
      { text: "ordinary" },
      { text: "", thoughtSignature: "A2" },
    ];
    const parts = [...original.slice(offset), ...original.slice(0, offset)];
    for (const rewrite of [(text: string) => text, (text: string) => text.toUpperCase()]) {
      const result = await invokeInference(sourceFrames([gemini(parts, "STOP")]), {
        ...options,
        ...policy,
        operation: "gemini",
        fields: geminiFields,
        transformStreamContent: rewrite,
      });
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(
        jsonFrames(result.wire).flatMap((frame) => frame.candidates[0].content?.parts ?? []),
      ).toEqual(parts.map((part) => ({ ...part, text: rewrite(part.text) })));
    }
  },
);

test("symptom: many valid Messages text blocks hit a lower limit only when reviewed", async () => {
  const blocks = Array.from({ length: 65 }, (_, index) => textBlock(index, `part${index}`)).flat();
  const result = await invokeInference(sourceFrames([start, ...blocks, ...messageEnd]), {
    ...options,
    ...policy,
    operation: "messages",
    transformStreamContent: (text) => text,
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  const blocksByIndex = Map.groupBy(
    jsonFrames(result.wire).filter((frame) => frame.type === "content_block_delta"),
    (frame) => frame.index,
  );
  expect(
    [...blocksByIndex].map(([index, frames]) => [
      index,
      frames.map((frame) => frame.delta.text).join(""),
    ]),
  ).toEqual(Array.from({ length: 65 }, (_, index) => [index, `part${index}`]));
});

test.each(["y", "界", "\u0001"])(
  "symptom: moderation emits an oversized approved suffix of %j",
  async (symbol) => {
    const blocks = Array.from({ length: 16 }, (_, index) => textBlock(index, "x")).flat();
    const limit = 8 * 1024 * 1024;
    for (const [bytes, allowed] of [
      [64 * 1024, true],
      [limit, false],
    ] as const) {
      const expanded = symbol.repeat(Math.ceil(bytes / Buffer.byteLength(symbol)));
      let reviews = 0;
      const result = await invokeInference(sourceFrames([start, ...blocks, ...messageEnd]), {
        ...options,
        ...policy,
        operation: "messages",
        transformStreamContent: () => {
          reviews += 1;
          return expanded;
        },
      });
      const frames = jsonFrames(result.wire, limit);
      const delivered = frames.flatMap((frame) => frame.delta?.text ?? []).join("");
      expect(reviews).toBe(1);
      expect(delivered).toBe(allowed ? expanded : "");
      expect(frames.filter((frame) => frame.type === "message_stop")).toHaveLength(allowed ? 1 : 0);
      expect(result.finalized).toEqual([allowed ? "SETTLED" : "UNKNOWN"]);
      if (!allowed) {
        expect(result.wire).toContain("Moderated stream suffix exceeds limit");
        expect(result.settledUsages).toEqual([]);
      }
    }
  },
);

test.each([false, true])(
  "symptom: fine text chunks after a Chat tool overfill the converted Messages settlement buffer (buffered=%s)",
  async (fast) => {
    for (const [count, piece] of [
      [129, "x"],
      [4097, "界"],
      [20_000, "x"],
      [20_000, "📖"],
    ] as const) {
      const body = sourceFrames(
        [
          chat({
            tool_calls: [
              {
                index: 0,
                id: "call_q",
                type: "function",
                function: { name: "lookup", arguments: "{}" },
              },
            ],
          }),
          ...Array.from({ length: count }, () => chat({ content: piece })),
          { ...chat({}, "tool_calls"), usage: { prompt_tokens: 11, completion_tokens: count + 8 } },
        ],
        true,
      );
      const result = await invokeInference(body, {
        ...options,
        operation: "messages",
        upstreamKind: "openai",
        fast,
        heldAtoms: "100000",
        modelMaxOutputTokens: 30000,
      });
      const frames = jsonFrames(result.wire);
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        { input_tokens: "11", output_tokens: String(count + 8) },
      ]);
      expect(frames.filter((frame) => frame.type === "message_stop")).toHaveLength(1);
      expect(frames.at(-1)?.type).toBe("message_stop");
      expect(frames.flatMap((frame) => frame.delta?.text ?? []).join("")).toBe(piece.repeat(count));
    }
  },
);

test.each(["on_stream_chunk", "on_stream_end"] as const)(
  "symptom: a signed Gemini text part is duplicated or dropped by review (%s)",
  async (outputPolicy) => {
    const immediate = outputPolicy === "on_stream_chunk";
    const original = immediate ? "x".repeat(200) : "erase";
    const rewritten = immediate ? original : "";
    const body = sourceFrames([
      gemini([{ text: original, thoughtSignature: "YWJj" }, { text: "untouched" }], "STOP"),
    ]);
    const result = await invokeInference(body, {
      ...options,
      operation: "gemini",
      fields: geminiFields,
      outputPolicy,
      transformStreamContent: (text) => text.replace("erase", ""),
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    const parts = jsonFrames(result.wire).flatMap(
      (frame) => frame.candidates[0].content?.parts ?? [],
    );
    expect(parts.filter((part) => part.thoughtSignature)).toEqual([
      { text: rewritten, thoughtSignature: "YWJj" },
    ]);
    expect(parts.map((part) => part.text).join("")).toBe(rewritten + "untouched");
  },
);
