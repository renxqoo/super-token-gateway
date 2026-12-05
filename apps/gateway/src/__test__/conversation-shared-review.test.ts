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

test("symptom: an empty Gemini text fragment splits reassembly of ordinary text", async () => {
  const result = await invokeInference(
    sourceFrames([
      gemini([{ text: "first" }]),
      gemini([{ text: "" }]),
      gemini([{ text: "last" }], "STOP"),
    ]),
    { ...options, ...policy, operation: "gemini", fields: geminiFields },
  );
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(
    jsonFrames(result.wire).flatMap((frame) => frame.candidates[0].content?.parts ?? []),
  ).toEqual([{ text: "approved(firstlast)" }]);
});

test.each(["chat", "messages", "gemini"] as const)(
  "symptom: a WASM %s adapter sends new output after a client-protocol completion marker",
  async (operation) => {
    const plausibleTrailer =
      operation === "chat"
        ? { ...chat({}), choices: [], usage: chatUsage }
        : operation === "messages"
          ? messageEnd[1]!
          : { usageMetadata: geminiUsage };
    const late =
      operation === "chat"
        ? chat({ content: "late" })
        : operation === "messages"
          ? toolBlock(1)[0]!
          : gemini([{ text: "late" }]);
    const prefix =
      operation === "chat"
        ? [chat({ content: "answer" }), chat({}, "stop")]
        : operation === "messages"
          ? [start, ...textBlock(0, "answer"), messageEnd[0]!]
          : [gemini([{ text: "answer" }], "STOP")];
    for (const trailing of [plausibleTrailer, late]) {
      const result = await invokeInference(sourceFrames([{ adapter_done: true }]), {
        ...options,
        operation,
        ...(operation === "gemini" ? { fields: geminiFields } : {}),
        wasmStreamEvent: () => ({ chunks: [...prefix, trailing], done: true, usage }),
      });
      if (trailing === plausibleTrailer) {
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([usage]);
      } else {
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.settledUsages).toEqual([]);
        expect(result.wire).toContain("unexpected_trailing_event");
        expect(result.wire).not.toContain('"finish_reason":"stop"');
        expect(result.wire).not.toContain('"stop_reason":"tool_use"');
        expect(result.wire).not.toContain('"finishReason":"STOP"');
      }
    }
  },
);

test.each([false, true])(
  "symptom: Gemini token scores still contain the original text after moderation (coalesced=%s)",
  async (coalesced) => {
    const first = gemini([{ text: "original" }], coalesced ? "STOP" : undefined);
    const scored = {
      ...first,
      candidates: [
        {
          ...first.candidates[0],
          avgLogprobs: -1,
          logprobsResult: { chosenCandidates: [{ token: "original", logProbability: -1 }] },
        },
      ],
    };
    const result = await invokeInference(
      sourceFrames([scored, ...(coalesced ? [] : [gemini([], "STOP")])]),
      {
        ...options,
        ...policy,
        operation: "gemini",
        fields: geminiFields,
        transformStreamContent: () => "approved",
      },
    );
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.wire).toContain('"text":"approved"');
    expect(result.wire).not.toContain('"logprobsResult"');
    expect(result.wire).not.toContain('"avgLogprobs"');
    expect(result.wire).not.toContain("original");
    expect(jsonFrames(result.wire).at(-1)?.usageMetadata).toEqual(geminiUsage);
  },
);

test("symptom: an explicit null Chat function_call breaks an ordinary text stream into separate reviews", async () => {
  const body = sourceFrames(
    [
      ...Array.from({ length: 129 }, () => chat({ content: "x", function_call: null })),
      { ...chat({}, "stop"), usage: chatUsage },
    ],
    true,
  );
  const reviews: string[] = [];
  const result = await invokeInference(body, {
    ...options,
    ...policy,
    transformStreamContent: (text) => {
      reviews.push(text);
      return text;
    },
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(
    jsonFrames(result.wire)
      .map((frame) => frame.choices[0]?.delta.content ?? "")
      .join(""),
  ).toBe("x".repeat(129));
  expect(reviews).toHaveLength(1);
});

test.each([0, 1, 6, 12])(
  "property: Messages review retains its block decision at text position %i",
  async (position) => {
    const input = [
      start,
      ...Array.from({ length: 13 }, (_, index) =>
        textBlock(index, index === position ? "stop" : "later"),
      ).flat(),
      ...messageEnd,
    ];
    const seen: string[] = [];
    const large = "x".repeat(800_000);
    const result = await invokeInference(sourceFrames(input), {
      ...options,
      ...policy,
      operation: "messages",
      transformStreamContent: (text) => {
        seen.push(text);
        return text.includes("stop") ? null : large;
      },
    });
    expect(seen).toEqual(["later".repeat(position) + "stop" + "later".repeat(12 - position)]);
    expect(result.wire).toContain("content_blocked");
    expect(result.wire).not.toContain("message_stop");
    expect(result.settledInputs).toEqual([expect.objectContaining({ moderation_blocked: true })]);
  },
);

test.each(["chat", "gemini", "messages"] as const)(
  "symptom: %s structural boundaries split a single response review",
  async (operation) => {
    const input =
      operation === "chat"
        ? [
            chat({ content: "first" }),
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
            { ...chat({ content: "last" }, "tool_calls"), usage: chatUsage },
          ]
        : operation === "gemini"
          ? [gemini([{ text: "first", thoughtSignature: "YWJj" }, { text: "last" }], "STOP")]
          : [
              start,
              ...textBlock(0, "first"),
              ...toolBlock(1),
              ...textBlock(2, "last"),
              ...messageEnd,
            ];
    const reviewed: string[] = [];
    const result = await invokeInference(sourceFrames(input, operation === "chat"), {
      ...options,
      ...policy,
      operation,
      ...(operation === "gemini" ? { fields: geminiFields } : {}),
      transformStreamContent: (text) => {
        reviewed.push(text);
        return text === "firstlast" ? "FIRSTLAST" : text;
      },
    });
    expect(reviewed).toEqual(["firstlast"]);
    expect(result.finalized).toEqual(["SETTLED"]);
    const frames = jsonFrames(result.wire);
    const text =
      operation === "chat"
        ? frames.flatMap((frame) => frame.choices[0]?.delta.content ?? [])
        : operation === "gemini"
          ? frames
              .flatMap((frame) => frame.candidates[0].content?.parts ?? [])
              .flatMap((part) => part.text ?? [])
          : frames.flatMap((frame) => frame.delta?.text ?? []);
    expect(text).toEqual(["FIRST", "LAST"]);
  },
);

test("symptom: already-approved Messages blocks wait behind the settlement gate", async () => {
  const first = "a".repeat(300);
  const second = "b".repeat(300);
  const body = sourceFrames([
    start,
    ...textBlock(0, first),
    ...textBlock(1, second),
    ...messageEnd,
  ]);
  const result = await invokeInference(body, {
    ...options,
    operation: "messages",
    outputPolicy: "on_stream_chunk",
    transformStreamContent: (text) => text,
    failSettlement: true,
  });
  expect(result.finalized).toEqual(["UNKNOWN"]);
  const frames = jsonFrames(result.wire);
  expect(
    frames
      .filter((frame) => frame.index === 0 && frame.delta?.type === "text_delta")
      .map((frame) => frame.delta.text)
      .join(""),
  ).toBe(first);
  expect(frames.some((frame) => frame.index === 1 && frame.delta?.type === "text_delta")).toBe(
    true,
  );
  expect(frames.some((frame) => frame.type === "message_stop")).toBe(false);
  expect(result.wire).toContain("ledger_commit_failed");
});

test.each(["messages", "gemini"] as const)(
  "symptom: separate local edits move unchanged text across a tool boundary in %s",
  async (operation) => {
    const first = "token=red; finish";
    const last = "start token=blue; complete";
    const input =
      operation === "messages"
        ? [start, ...textBlock(0, first), ...toolBlock(1), ...textBlock(2, last), ...messageEnd]
        : [
            gemini(
              [
                { text: first, thoughtSignature: "YWJj" },
                { functionCall: { id: "call_x", name: "lookup", args: {} } },
                { text: last, thoughtSignature: "ZGVm" },
              ],
              "STOP",
            ),
          ];
    const result = await invokeInference(sourceFrames(input), {
      ...options,
      ...policy,
      operation,
      ...(operation === "gemini" ? { fields: geminiFields } : {}),
      transformStreamContent: (text) => text.replace("red", "[MASKED]").replace("blue", ""),
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    const frames = jsonFrames(result.wire);
    const blocks =
      operation === "messages"
        ? frames
            .filter((frame) => frame.delta?.type === "text_delta")
            .map((frame) => [frame.index, frame.delta.text])
        : frames
            .flatMap((frame) => frame.candidates[0].content?.parts ?? [])
            .filter((part) => part.thoughtSignature)
            .map((part) => [part.thoughtSignature, part.text]);
    expect(blocks).toEqual([
      [operation === "messages" ? 0 : "YWJj", "token=[MASKED]; finish"],
      [operation === "messages" ? 2 : "ZGVm", "start token=; complete"],
    ]);
  },
);

test.each([
  ["short", 100, 50, 22],
  ["uppercase", 300, 300, 300],
] as const)(
  "symptom: a %s approved Messages prefix remains hidden after the next block starts",
  async (mode, firstSize, secondSize, approvedSize) => {
    const first = "a".repeat(firstSize);
    const second = "b".repeat(secondSize);
    const body = sourceFrames([
      start,
      ...textBlock(0, first),
      ...textBlock(1, second),
      ...messageEnd,
    ]);
    const result = await invokeInference(body, {
      ...options,
      operation: "messages",
      outputPolicy: "on_stream_chunk",
      transformStreamContent: (text) => (mode === "uppercase" ? text.toUpperCase() : text),
      failSettlement: true,
    });
    expect(result.finalized).toEqual(["UNKNOWN"]);
    const frames = jsonFrames(result.wire);
    const delivered = frames
      .filter((frame) => frame.index === 0 && frame.delta?.type === "text_delta")
      .map((frame) => frame.delta.text)
      .join("");
    expect(delivered).toBe((mode === "uppercase" ? "A" : "a").repeat(approvedSize));
    expect(frames.some((frame) => frame.type === "message_stop")).toBe(false);
  },
);

test("symptom: a Chat refusal overtakes earlier text before end review", async () => {
  const body = sourceFrames(
    [
      chat({ role: "assistant" }),
      chat({ content: "before" }),
      chat({ refusal: "refused" }),
      { ...chat({}, "stop"), usage: chatUsage },
    ],
    true,
  );
  const result = await invokeInference(body, { ...options, ...policy });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(jsonFrames(result.wire).map((frame) => frame.choices[0].delta)).toEqual([
    { role: "assistant" },
    { content: "approved(before" },
    { refusal: "refused)" },
    {},
  ]);
});

test.each(
  (["chat", "gemini"] as const).flatMap((operation) =>
    [false, true].map((fast) => ({ operation, fast })),
  ),
)(
  "symptom: approved $operation text coalesced with completion escapes a failed settlement (fast $fast)",
  async ({ operation, fast }) => {
    for (const text of ["x", "coalesced".repeat(40), "🚀".repeat(129)]) {
      const terminal =
        operation === "chat"
          ? { ...chat({ content: text }, "stop"), usage: chatUsage }
          : gemini([{ text }], "STOP");
      for (const failSettlement of [false, true]) {
        const result = await invokeInference(sourceFrames([{ adapter_done: true }]), {
          ...options,
          operation,
          fast,
          outputPolicy: "on_stream_chunk",
          streamPolicyWindowBytes: 0,
          transformStreamContent: (input) => input,
          ...(operation === "gemini" ? { fields: geminiFields } : {}),
          wasmStreamEvent: () => ({ chunks: [terminal], done: true, usage }),
          failSettlement,
        });
        const frames = jsonFrames(result.wire);
        const actual =
          operation === "chat"
            ? frames.flatMap((frame) => frame.choices?.[0]?.delta?.content ?? []).join("")
            : frames
                .flatMap((frame) => frame.candidates?.[0]?.content?.parts ?? [])
                .map((part) => part.text ?? "")
                .join("");
        expect(actual).toBe(failSettlement ? "" : text);
        expect(result.finalized).toEqual([failSettlement ? "UNKNOWN" : "SETTLED"]);
        const successMarker = operation === "chat" ? "data: [DONE]" : '"finishReason":"STOP"';
        if (failSettlement) {
          expect(result.wire).toContain("ledger_commit_failed");
          expect(result.wire).not.toContain(successMarker);
        } else {
          expect(result.wire).toContain(successMarker);
          expect(result.settledUsages).toEqual([usage]);
        }
      }
    }
  },
);

test.each(["end_turn", "max_tokens", "stop_sequence"])(
  "property: a trailing Messages stop reason %s cannot replace the committed tool stop",
  async (reason) => {
    const result = await invokeInference(sourceFrames([{ adapter_done: true }]), {
      ...options,
      operation: "messages",
      wasmStreamEvent: () => ({
        done: true,
        usage,
        chunks: [
          start,
          ...textBlock(0, "answer"),
          ...messageEnd,
          {
            type: "message_delta",
            delta: { stop_reason: reason },
            usage: { output_tokens: 9 },
          },
        ],
      }),
    });
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.wire).toContain("unexpected_trailing_event");
    expect(jsonFrames(result.wire).some((frame) => frame.type === "message_stop")).toBe(false);
  },
);

test.each(["A", "界", "\u0001"])(
  "property: equal byte budgets of approved Messages text survives different JSON encoding widths (%j)",
  async (symbol) => {
    const chunk = symbol.repeat(Math.floor(10_000 / Buffer.byteLength(symbol)));
    const body = sourceFrames(
      [
        chat({
          tool_calls: [
            {
              index: 0,
              id: "call_x",
              type: "function",
              function: { name: "lookup", arguments: "{}" },
            },
          ],
        }),
        ...Array.from({ length: 40 }, () => chat({ content: chunk })),
        { ...chat({}, "tool_calls"), usage: chatUsage },
      ],
      true,
    );
    const result = await invokeInference(body, {
      ...options,
      operation: "messages",
      upstreamKind: "openai",
      outputPolicy: "on_stream_chunk",
      transformStreamContent: (text) => text,
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([usage]);
    const frames = jsonFrames(result.wire, 8 * 1024 * 1024);
    expect(
      frames
        .filter((frame) => frame.delta?.type === "text_delta")
        .map((frame) => frame.delta.text)
        .join("") === chunk.repeat(40),
    ).toBe(true);
    expect(frames.at(-1)?.type).toBe("message_stop");
  },
);
