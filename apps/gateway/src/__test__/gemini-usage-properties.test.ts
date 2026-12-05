import { expect, test } from "bun:test";
import { geminiFields, options, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each(["unary", "buffered", "realtime"] as const)(
  "symptom: %s Gemini settles an explicit candidate count that contradicts totalTokenCount",
  async (mode) => {
    for (const toolInput of [0, 3]) {
      for (const cachedInput of [0, 2]) {
        for (const totalOffset of [-4, -1, 0, 1]) {
          const candidates = [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }];
          const body = {
            candidates,
            usageMetadata: {
              promptTokenCount: 5,
              cachedContentTokenCount: cachedInput,
              toolUsePromptTokenCount: toolInput,
              candidatesTokenCount: 4,
              thoughtsTokenCount: 2,
              totalTokenCount: 11 + toolInput + totalOffset,
            },
          };
          const result = await invokeInference(
            mode === "unary" ? JSON.stringify(body) : sourceFrames([body]),
            {
              ...options,
              stream: mode !== "unary",
              fast: mode === "realtime",
              operation: "gemini",
              fields: geminiFields,
            },
          );
          const scenario = JSON.stringify({ mode, toolInput, cachedInput, totalOffset });
          if (totalOffset === 0) {
            expect(result.status, scenario).toBe(200);
            expect(result.finalized, scenario).toEqual(["SETTLED"]);
            expect(result.settledUsages, scenario).toEqual([
              {
                input_tokens: String(5 + toolInput - cachedInput),
                cached_input_tokens: String(cachedInput),
                output_tokens: "6",
                reasoning_tokens: "2",
              },
            ]);
          } else {
            expect(result.wire, scenario).toContain("usage_alias_conflict");
            expect(result.finalized, scenario).toEqual(["UNKNOWN"]);
            expect(result.settledUsages, scenario).toEqual([]);
          }
        }
      }
    }
  },
);

test.each(["unary", "buffered", "realtime"] as const)(
  "symptom: %s Gemini bills tool input as cached prompt tokens",
  async (mode) => {
    for (const toolInput of [1, 8]) {
      for (const cachedInput of [4, 5, 5 + toolInput]) {
        const body = {
          candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
          usageMetadata: {
            promptTokenCount: 5,
            toolUsePromptTokenCount: toolInput,
            cachedContentTokenCount: cachedInput,
            candidatesTokenCount: 3,
            totalTokenCount: 8 + toolInput,
          },
        };
        const result = await invokeInference(
          mode === "unary" ? JSON.stringify(body) : sourceFrames([body]),
          {
            ...options,
            stream: mode !== "unary",
            fast: mode === "buffered",
            operation: "gemini",
            fields: geminiFields,
          },
        );
        if (cachedInput <= 5) {
          expect(result.finalized).toEqual(["SETTLED"]);
          expect(result.settledUsages).toEqual([
            {
              input_tokens: String(5 + toolInput - cachedInput),
              cached_input_tokens: String(cachedInput),
              output_tokens: "3",
            },
          ]);
        } else {
          expect(result.wire).toContain("invalid_upstream_usage");
          expect(result.finalized).toEqual(["UNKNOWN"]);
          expect(result.settledUsages).toHaveLength(0);
        }
      }
    }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: a second Gemini terminal total erases contradictory evidence when streaming to %s",
  async (operation) => {
    for (const fast of [false, true]) {
      for (const [prompt, cached, tool, candidates, thoughts] of [
        [5, 0, 0, 4, 0],
        [8, 3, 2, 1, 4],
      ] as const) {
        const expected = prompt + tool + candidates + thoughts;
        for (const [first, second] of [
          [expected, expected],
          [expected + 1, expected],
          [expected - 1, expected],
          [expected, expected + 1],
        ]) {
          for (const split of [false, true]) {
            const usage = {
              promptTokenCount: prompt,
              cachedContentTokenCount: cached,
              toolUsePromptTokenCount: tool,
              candidatesTokenCount: candidates,
              thoughtsTokenCount: thoughts,
            };
            const result = await invokeInference(
              sourceFrames([
                {
                  candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
                  usageMetadata: { ...(split ? {} : usage), totalTokenCount: first },
                },
                { usageMetadata: { ...(split ? usage : {}), totalTokenCount: second } },
                { usageMetadata: { totalTokenCount: expected } },
              ]),
              {
                ...options,
                operation,
                upstreamKind: "gemini",
                fast,
                fields:
                  operation === "gemini"
                    ? geminiFields
                    : operation === "responses"
                      ? { input: "Hi" }
                      : {},
              },
            );
            const scenario = JSON.stringify({ fast, prompt, first, second, split, expected });
            if (first === expected && second === expected) {
              expect(result.finalized, scenario).toEqual(["SETTLED"]);
              expect(result.settledUsages, scenario).toEqual([
                {
                  input_tokens: String(prompt + tool - cached),
                  cached_input_tokens: String(cached),
                  output_tokens: String(candidates + thoughts),
                  reasoning_tokens: String(thoughts),
                },
              ]);
            } else {
              expect(result.wire, scenario).toContain("usage_alias_conflict");
              expect(result.finalized, scenario).toEqual(["UNKNOWN"]);
              expect(result.settledUsages, scenario).toEqual([]);
            }
          }
        }
      }
    }
  },
);

test.each([false, true])(
  "valid cumulative Gemini usage advances after STOP (buffered=%s)",
  async (fast) => {
    for (const extra of [1, 3]) {
      const result = await invokeInference(
        sourceFrames([
          {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
          },
          { usageMetadata: { candidatesTokenCount: 2 + extra, totalTokenCount: 7 + extra } },
        ]),
        { ...options, fast, operation: "gemini", fields: geminiFields },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        { input_tokens: "5", output_tokens: String(2 + extra) },
      ]);
    }
  },
);

test.each([false, true])(
  "symptom: Gemini rewrites a contradicted candidate count or regresses a certified terminal component (buffered=%s)",
  async (fast) => {
    for (const [initial, trailer, settles] of [
      [
        { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 15 },
        { thoughtsTokenCount: 3 },
        true,
      ],
      [
        { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 15 },
        { candidatesTokenCount: 5 },
        false,
      ],
      [
        {
          promptTokenCount: 10,
          candidatesTokenCount: 2,
          thoughtsTokenCount: 4,
          totalTokenCount: 16,
        },
        { candidatesTokenCount: 10, thoughtsTokenCount: 0, totalTokenCount: 20 },
        false,
      ],
      [
        { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
        { promptTokenCount: 3, candidatesTokenCount: 10, totalTokenCount: 13 },
        false,
      ],
      [
        {
          promptTokenCount: 10,
          cachedContentTokenCount: 4,
          candidatesTokenCount: 2,
          totalTokenCount: 12,
        },
        { cachedContentTokenCount: 0, totalTokenCount: 12 },
        false,
      ],
    ] as const) {
      const result = await invokeInference(
        sourceFrames([
          {
            candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
            usageMetadata: initial,
          },
          { usageMetadata: trailer },
        ]),
        { ...options, fast, operation: "gemini", fields: geminiFields },
      );
      expect(result.finalized, JSON.stringify({ initial, trailer })).toEqual([
        settles ? "SETTLED" : "UNKNOWN",
      ]);
      if (settles)
        expect(result.settledUsages).toEqual([
          { input_tokens: "10", output_tokens: "5", reasoning_tokens: "3" },
        ]);
      else {
        expect(result.wire).toContain("usage_alias_conflict");
        expect(result.settledUsages).toEqual([]);
      }
    }
  },
);

const terminalCandidates = [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }];

test.each(["unary", "buffered", "realtime"] as const)(
  "symptom: %s bills an impossible Gemini total when ordinary prompt usage is missing",
  async (mode) => {
    for (const operation of ["gemini", "chat"] as const)
      for (const [tool, cache, output, thoughts] of [
        [5, 0, 2, 0],
        [8, 2, 3, 1],
      ] as const)
        for (const offset of [-1, 1]) {
          const body = {
            candidates: terminalCandidates,
            usageMetadata: {
              toolUsePromptTokenCount: tool,
              cachedContentTokenCount: cache,
              candidatesTokenCount: output,
              thoughtsTokenCount: thoughts,
              totalTokenCount: tool + cache + output + thoughts + offset,
            },
          };
          const result = await invokeInference(
            mode === "unary" ? JSON.stringify(body) : sourceFrames([body]),
            {
              ...options,
              operation,
              upstreamKind: "gemini",
              fields: operation === "gemini" ? geminiFields : {},
              stream: mode !== "unary",
              fast: mode === "buffered",
              customerBasis: "REQUEST_COMPLETION",
              supplierBasis: "REQUEST_COMPLETION",
            },
          );
          const scenario = JSON.stringify({ mode, operation, tool, cache, offset });
          expect(result.finalized, scenario).toEqual([offset < 0 ? "UNKNOWN" : "SETTLED"]);
          if (offset < 0) {
            expect(result.wire, scenario).toContain("usage_alias_conflict");
            expect(result.settledUsages, scenario).toEqual([]);
          } else {
            expect(result.settledUsages, scenario).toHaveLength(1);
            expect(result.settledUsages[0]?.input_tokens, scenario).toBeUndefined();
          }
        }
  },
);

test.each(["chat", "gemini"] as const)(
  "symptom: estimates streaming to %s charge less than measured Gemini tool input",
  async (operation) => {
    for (const fast of [true, false])
      for (const tool of [99, 100, 1200])
        for (const held of [String(tool + 1), String(tool + 2)]) {
          const result = await invokeInference(
            sourceFrames([
              {
                candidates: terminalCandidates,
                usageMetadata: { toolUsePromptTokenCount: tool, candidatesTokenCount: 2 },
              },
            ]),
            {
              ...options,
              fast,
              operation,
              upstreamKind: "gemini",
              fields: operation === "gemini" ? geminiFields : {},
              configOverrides: { streamEstimatedSettlement: true },
              heldAtoms: held,
            },
          );
          const scenario = JSON.stringify({ operation, fast, tool, held });
          const canSettle = tool <= 1000 && BigInt(held) >= BigInt(tool + 2);
          expect(result.finalized, scenario).toEqual([canSettle ? "SETTLED" : "UNKNOWN"]);
          expect(result.settledUsages, scenario).toEqual(
            canSettle ? [{ input_tokens: String(tool), output_tokens: "2" }] : [],
          );
        }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: terminal cache reclassification reduces measured Gemini uncached input on %s",
  async (operation) => {
    for (const fast of [false, true])
      for (const previousCache of [undefined, 0, 1])
        for (const additionalPrompt of [0, 3, 4]) {
          const nextCache = 4;
          const result = await invokeInference(
            sourceFrames([
              {
                candidates: terminalCandidates,
                usageMetadata: {
                  promptTokenCount: 5,
                  cachedContentTokenCount: previousCache,
                  candidatesTokenCount: 2,
                  totalTokenCount: 7,
                },
              },
              {
                usageMetadata: {
                  promptTokenCount: 5 + additionalPrompt,
                  cachedContentTokenCount: nextCache,
                  totalTokenCount: 7 + additionalPrompt,
                },
              },
            ]),
            {
              ...options,
              operation,
              upstreamKind: "gemini",
              fast,
              fields:
                operation === "gemini"
                  ? geminiFields
                  : operation === "responses"
                    ? { input: "hi" }
                    : {},
            },
          );
          const valid =
            previousCache === undefined || nextCache - previousCache <= additionalPrompt;
          const scenario = JSON.stringify({ operation, fast, previousCache, additionalPrompt });
          expect(result.finalized, scenario).toEqual([valid ? "SETTLED" : "UNKNOWN"]);
          expect(result.settledUsages, scenario).toEqual(
            valid
              ? [
                  {
                    input_tokens: String(5 + additionalPrompt - nextCache),
                    cached_input_tokens: "4",
                    output_tokens: "2",
                  },
                ]
              : [],
          );
          if (!valid) expect(result.wire, scenario).toContain("usage_alias_conflict");
        }
  },
);

test("symptom: partial Gemini terminal counters regress when the total or the prompt was omitted", async () => {
  for (const withPrompt of [false, true])
    for (const totalReported of [false, true])
      for (const toolDelta of [-1, 0, 1]) {
        const body = (prompt: number, tool: number) => ({
          ...(withPrompt ? { promptTokenCount: prompt } : {}),
          toolUsePromptTokenCount: tool,
          candidatesTokenCount: 2,
          ...(totalReported ? { totalTokenCount: 9 } : {}),
        });
        const result = await invokeInference(
          sourceFrames([
            { candidates: terminalCandidates, usageMetadata: body(3, 4) },
            { usageMetadata: body(3 - toolDelta, 4 + toolDelta) },
          ]),
          {
            ...options,
            upstreamKind: "gemini",
            operation: "chat",
            customerBasis: "REQUEST_COMPLETION",
            supplierBasis: "REQUEST_COMPLETION",
          },
        );
        const valid = toolDelta === 0 || (!withPrompt && !totalReported && toolDelta > 0);
        expect(result.finalized, JSON.stringify({ withPrompt, totalReported, toolDelta })).toEqual([
          valid ? "SETTLED" : "UNKNOWN",
        ]);
        if (!valid) expect(result.settledUsages).toEqual([]);
      }
});

test("symptom: additional tool input masks a regression in the uncached Gemini prompt", async () => {
  for (const toolAdvance of [2, 4])
    for (const promptAdvance of [0, 2, 4]) {
      const frame = (prompt: number, cache: number, tool: number) => ({
        promptTokenCount: prompt,
        cachedContentTokenCount: cache,
        toolUsePromptTokenCount: tool,
        candidatesTokenCount: 2,
        totalTokenCount: prompt + tool + 2,
      });
      const result = await invokeInference(
        sourceFrames([
          { candidates: terminalCandidates, usageMetadata: frame(5, 0, 1) },
          { usageMetadata: frame(5 + promptAdvance, 2, 1 + toolAdvance) },
        ]),
        { ...options, upstreamKind: "gemini" },
      );
      expect(result.finalized).toEqual([promptAdvance < 2 ? "UNKNOWN" : "SETTLED"]);
      if (promptAdvance < 2) expect(result.settledUsages).toEqual([]);
      else
        expect(result.settledUsages).toEqual([
          {
            input_tokens: String(4 + promptAdvance + toolAdvance),
            cached_input_tokens: "2",
            output_tokens: "2",
          },
        ]);
    }
});

test.each(["unary", "realtime", "buffered"] as const)(
  "symptom: %s alias cache can exceed the Gemini prompt or be counted twice",
  async (mode) => {
    for (const nativeCache of [undefined, 2])
      for (const alias of [0, 2, 6]) {
        const frame = {
          candidates: terminalCandidates,
          usageMetadata: {
            promptTokenCount: 5,
            toolUsePromptTokenCount: 2,
            cachedContentTokenCount: nativeCache,
            candidatesTokenCount: 2,
          },
          meter: { cache: alias },
        };
        const result = await invokeInference(
          mode === "unary" ? JSON.stringify(frame) : sourceFrames([frame]),
          {
            ...options,
            operation: "gemini",
            fields: geminiFields,
            stream: mode !== "unary",
            fast: mode === "buffered",
            overrides: {
              usage_aliases: [{ target: "cached_input_tokens", source_path: "meter.cache" }],
            },
          },
        );
        const valid = alias === (nativeCache ?? 0);
        expect(result.finalized, JSON.stringify({ mode, nativeCache, alias })).toEqual([
          valid ? "SETTLED" : "UNKNOWN",
        ]);
        if (valid)
          expect(result.settledUsages).toEqual([
            {
              input_tokens: String(7 - alias),
              cached_input_tokens: String(alias),
              output_tokens: "2",
            },
          ]);
        else expect(result.wire).toContain("usage_alias_conflict");
      }
  },
);

test("symptom: a later component can erase an arithmetically impossible complete Gemini receipt", async () => {
  for (const field of [
    "promptTokenCount",
    "toolUsePromptTokenCount",
    "candidatesTokenCount",
    "thoughtsTokenCount",
  ] as const)
    for (const offset of [-1, 1]) {
      const measured = {
        promptTokenCount: 5,
        toolUsePromptTokenCount: 2,
        candidatesTokenCount: 3,
        thoughtsTokenCount: 1,
      };
      const result = await invokeInference(
        sourceFrames([
          {
            candidates: terminalCandidates,
            usageMetadata: { ...measured, totalTokenCount: 11 + offset },
          },
          { usageMetadata: { [field]: measured[field] + offset, totalTokenCount: 11 + offset } },
        ]),
        { ...options, operation: "gemini", fields: geminiFields },
      );
      expect(result.finalized, JSON.stringify({ field, offset })).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
      expect(result.wire).toContain("usage_alias_conflict");
    }
});

test("symptom: the same Gemini total permits a previously measured component to grow while another component is missing", async () => {
  for (const [name, complement] of [
    ["promptTokenCount", "candidatesTokenCount"],
    ["toolUsePromptTokenCount", "candidatesTokenCount"],
    ["thoughtsTokenCount", "promptTokenCount"],
    ["candidatesTokenCount", "promptTokenCount"],
  ] as const) {
    for (const delta of [0, 1]) {
      const first = { [name]: 2, totalTokenCount: 6 };
      const completed = {
        promptTokenCount: 0,
        toolUsePromptTokenCount: 0,
        candidatesTokenCount: 0,
        thoughtsTokenCount: 0,
        totalTokenCount: 6,
        [name]: 2 + delta,
        [complement]: 4 - delta,
      };
      const result = await invokeInference(
        sourceFrames([
          { candidates: terminalCandidates, usageMetadata: first },
          { usageMetadata: completed },
        ]),
        {
          ...options,
          operation: "chat",
          upstreamKind: "gemini",
          customerBasis: "REQUEST_COMPLETION",
          supplierBasis: "REQUEST_COMPLETION",
        },
      );
      expect(result.finalized, JSON.stringify({ name, delta })).toEqual([
        delta ? "UNKNOWN" : "SETTLED",
      ]);
      if (delta) expect(result.settledUsages).toEqual([]);
    }
  }
});

function invokeSplitReceipt(
  base_dialect: "gemini" | "passthrough",
  fast: boolean,
  receipts: Record<string, unknown>[],
) {
  const frames = receipts.map((usageMetadata, index) =>
    index === 0 ? { candidates: terminalCandidates, usageMetadata } : { usageMetadata },
  );
  return invokeInference(sourceFrames(frames), {
    ...options,
    fast,
    operation: "gemini",
    fields: geminiFields,
    upstreamConfig: {
      base_dialect,
      usage_dialect: "gemini",
      auth: { scheme: "none" },
      endpoints: { default: { path: "/generateContent" } },
    },
  });
}

test.each(["gemini", "passthrough"] as const)(
  "symptom: %s freezes missing tool input when a terminal cache count is known",
  async (base_dialect) => {
    for (const fast of [false, true])
      for (const cache of [0, 1]) {
        const result = await invokeSplitReceipt(base_dialect, fast, [
          {
            promptTokenCount: 5,
            cachedContentTokenCount: cache,
            candidatesTokenCount: 2,
            totalTokenCount: 9,
          },
          { toolUsePromptTokenCount: 2, totalTokenCount: 9 },
        ]);
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          {
            input_tokens: String(7 - cache),
            cached_input_tokens: String(cache),
            output_tokens: "2",
          },
        ]);
      }
  },
);

test.each(["gemini", "passthrough"] as const)(
  "symptom: %s changes candidate count first disclosed after a fixed terminal total",
  async (base_dialect) => {
    for (const fast of [false, true])
      for (const last of [2, 3]) {
        const result = await invokeSplitReceipt(base_dialect, fast, [
          { totalTokenCount: 8 },
          { candidatesTokenCount: 2 },
          {
            totalTokenCount: 8,
            candidatesTokenCount: last,
            promptTokenCount: 8 - last,
            toolUsePromptTokenCount: 0,
            thoughtsTokenCount: 0,
          },
        ]);
        expect(result.finalized, result.wire).toEqual([last === 2 ? "SETTLED" : "UNKNOWN"]);
        if (last === 3) expect(result.settledUsages).toEqual([]);
        else
          expect(result.settledUsages).toEqual([
            { input_tokens: "6", output_tokens: "2", reasoning_tokens: "0" },
          ]);
      }
  },
);
