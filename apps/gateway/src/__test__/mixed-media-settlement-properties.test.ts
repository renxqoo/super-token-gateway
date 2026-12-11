import { expect, test } from "bun:test";
import { chat, gemini, geminiFields, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test.each(["unary", "buffered", "realtime"] as const)(
  "property: %s settlement never turns attachment serialization into billed input tokens",
  async (mode) => {
    for (const length of [0, 2500]) {
      const imageUrl = "https://example.invalid/chart.png#" + "x".repeat(length);
      const attachments = [
        { type: "image_url", image_url: { url: imageUrl } },
        { type: "input_audio", input_audio: { format: "wav", data: "UklGRiQAAABXQVZFZm10IA==" } },
      ];
      for (const attachment of attachments) {
        const run = (content: unknown, observedInput?: number) => {
          const usage = {
            ...(observedInput === undefined ? {} : { prompt_tokens: observedInput }),
            completion_tokens: 3,
          };
          const wire =
            mode === "unary"
              ? JSON.stringify({ ...JSON.parse(jsonBody), usage })
              : sourceFrames([chat({ content: "ok" }, "stop"), { choices: [], usage }], true);
          return invokeInference(wire, {
            stream: mode !== "unary",
            fast: mode === "buffered",
            fields: { messages: [{ role: "user", content }] },
            configOverrides: { streamEstimatedSettlement: true },
          });
        };
        const content = [{ type: "text", text: "Summarize the attachment." }, attachment];
        const unknown = await run(content);
        expect([unknown.holds, unknown.dispatches]).toEqual([1, 1]);
        expect(unknown.finalized, unknown.wire).toEqual(["UNKNOWN"]);
        expect(unknown.settledUsages).toEqual([]);

        const exact = await run(content, 17);
        expect(exact.finalized).toEqual(["SETTLED"]);
        expect(exact.settledUsages).toEqual([{ input_tokens: "17", output_tokens: "3" }]);
      }
    }

    const textUsage = { completion_tokens: 3 };
    const text = await invokeInference(
      mode === "unary"
        ? JSON.stringify({ ...JSON.parse(jsonBody), usage: textUsage })
        : sourceFrames([chat({ content: "ok" }, "stop"), { choices: [], usage: textUsage }], true),
      {
        stream: mode !== "unary",
        fast: mode === "buffered",
        configOverrides: { streamEstimatedSettlement: true },
      },
    );
    expect(text.finalized, text.wire).toEqual(["SETTLED"]);
    expect(text.estimatedStreamSettlements).toBe(1);
  },
);

test.each(["prompt", "candidates"] as const)(
  "property: Gemini %s counts are invariant to modality snapshot grouping and repetition",
  async (direction) => {
    const prompt = direction === "prompt";
    const detail = prompt ? "promptTokensDetails" : "candidatesTokensDetails";
    const audio = { modality: "AUDIO", tokenCount: 3 };
    const text = { modality: "TEXT", tokenCount: 5 };
    const counts = (total: number) => ({
      promptTokenCount: prompt ? total : 11,
      candidatesTokenCount: prompt ? 7 : total,
      totalTokenCount: (prompt ? 7 : 11) + total,
    });
    for (const fast of [false, true]) {
      for (const terminal of [[text], [audio, text], [text, audio]]) {
        for (const total of [5, 7, 8, 9]) {
          const wire = sourceFrames([
            { ...gemini([]), usageMetadata: { [detail]: [audio] } },
            {
              ...gemini([{ text: "ok" }], "STOP"),
              usageMetadata: { ...counts(total), [detail]: terminal },
            },
          ]);
          const result = await invokeInference(wire, {
            operation: "gemini",
            fields: geminiFields,
            stream: true,
            fast,
            configOverrides: { streamEstimatedSettlement: false },
          });
          if (total < 8) {
            expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
            expect(result.wire).toContain("usage_alias_conflict");
          } else {
            expect(result.finalized, result.wire).toEqual(["SETTLED"]);
            expect(result.settledUsages).toEqual([
              prompt
                ? { input_tokens: String(total), output_tokens: "7", audio_input_tokens: "3" }
                : { input_tokens: "11", output_tokens: String(total), audio_output_tokens: "3" },
            ]);
          }
        }
      }
    }
  },
);

test.each([false, true])(
  "property: Gemini cannot substitute text or media estimates for missing mixed output totals (buffered=%s)",
  async (fast) => {
    for (const size of [16, 420]) {
      const text = { text: "x".repeat(size) };
      const run = (audio: boolean, candidates?: number) =>
        invokeInference(
          sourceFrames([
            {
              ...gemini([]),
              usageMetadata: { promptTokenCount: 10 },
            },
            {
              ...gemini(
                audio ? [text, { inlineData: { mimeType: "audio/wav", data: "AAAA" } }] : [text],
                "STOP",
              ),
              usageMetadata: {
                ...(audio
                  ? { candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 100 }] }
                  : {}),
                ...(candidates !== undefined
                  ? { candidatesTokenCount: candidates, totalTokenCount: 10 + candidates }
                  : {}),
              },
            },
          ]),
          {
            operation: "gemini",
            fields: geminiFields,
            stream: true,
            fast,
            modelMaxOutputTokens: 256,
            configOverrides: { streamEstimatedSettlement: true },
          },
        );
      const pureText = await run(false);
      expect(pureText.finalized).toEqual(["SETTLED"]);
      expect(pureText.estimatedStreamSettlements).toBe(1);
      const incomplete = await run(true);
      expect(incomplete.finalized, incomplete.wire).toEqual(["UNKNOWN"]);
      expect(incomplete.settledUsages).toEqual([]);
      const exact = await run(true, 210);
      expect(exact.finalized, exact.wire).toEqual(["SETTLED"]);
      expect(exact.settledUsages).toEqual([
        { input_tokens: "10", output_tokens: "210", audio_output_tokens: "100" },
      ]);
    }
  },
);

test("property: standard Chat storage and prompt cache metadata preserve pure-text settlement evidence", async () => {
  const response = JSON.stringify({ ...JSON.parse(jsonBody), usage: { completion_tokens: 3 } });
  for (const controls of [
    { store: false },
    { prompt_cache_key: "conversation" },
    { store: false, prompt_cache_key: null },
  ]) {
    const run = (content: unknown) =>
      invokeInference(response, { fields: { ...controls, messages: [{ role: "user", content }] } });
    const text = await run("Summarize the current conversation.");
    expect(text.finalized, text.wire).toEqual(["SETTLED"]);
    expect(text.estimatedStreamSettlements).toBe(1);
    const image = await run([
      { type: "text", text: "Summarize the current conversation." },
      { type: "image_url", image_url: { url: "https://example.invalid/picture.png" } },
    ]);
    expect(image.finalized, image.wire).toEqual(["UNKNOWN"]);
  }
});

test.each([false, true])(
  "property: the Gemini terminal total can confirm split output counters after a provisional frame (buffered=%s)",
  async (fast) => {
    for (const total of [15, 16, 18]) {
      const preliminary = {
        ...gemini([{ text: "ok" }]),
        usageMetadata: {
          promptTokenCount: 10,
          toolUsePromptTokenCount: 1,
          cachedContentTokenCount: 2,
          candidatesTokenCount: 5,
          thoughtsTokenCount: 2,
          candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 3 }],
        },
      };
      const terminal = {
        ...gemini([], "STOP"),
        usageMetadata: { totalTokenCount: total },
      };
      const result = await invokeInference(sourceFrames([preliminary, terminal]), {
        operation: "gemini",
        fields: geminiFields,
        stream: true,
        fast,
        configOverrides: { streamEstimatedSettlement: false },
      });
      if (total === 15) {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("usage_alias_conflict");
      } else {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          {
            input_tokens: "9",
            cached_input_tokens: "2",
            output_tokens: String(total - 11),
            reasoning_tokens: "2",
          },
        ]);
        expect(result.estimatedStreamSettlements).toBe(0);
      }
    }
  },
);

test.each(["on_stream_chunk", "on_stream_end"] as const)(
  "property: blocked %s output needs actual counts when native Chat emitted audio",
  async (outputPolicy) => {
    const run = (audio: boolean) =>
      invokeInference(
        sourceFrames(
          [
            { ...chat({ role: "assistant" }), usage: { prompt_tokens: 10 } },
            chat(
              { content: "blocked", ...(audio ? { audio: { id: "voice", data: "AAAA" } } : {}) },
              "stop",
            ),
          ],
          true,
        ),
        {
          stream: true,
          outputPolicy,
          transformStreamContent: (text) => (text.includes("blocked") ? null : text),
        },
      );
    const pureText = await run(false);
    expect(pureText.finalized).toEqual(["SETTLED"]);
    expect(pureText.settledUsages[0]?.input_tokens).toBe("10");
    const mixed = await run(true);
    expect(mixed.wire).toContain("content_blocked");
    expect(mixed.finalized, mixed.wire).toEqual(["UNKNOWN"]);
    expect(mixed.settledUsages).toEqual([]);
  },
);
