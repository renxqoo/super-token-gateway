import { expect, test } from "bun:test";
import { chat, jsonFrames, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const chatUpstream = {
  base_dialect: "openai_chat",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
} as const;

test.each([false, true])(
  "symptom: native Chat forwards stale token counts after a partial final update (buffered=%s)",
  async (fast) => {
    for (const [prompt, output, cached] of [
      [7, 3, 2],
      [13, 5, 5],
    ] as const) {
      for (const changed of ["input", "output"] as const) {
        for (const partial of [false, true]) {
          for (const increase of [0, 2]) {
            const counts = {
              prompt_tokens: prompt + (changed === "input" ? increase : 0),
              completion_tokens: output + (changed === "output" ? increase : 0),
              total_tokens: prompt + output + increase,
            };
            const details = { prompt_tokens_details: { cached_tokens: cached, audio_tokens: 1 } };
            const tail = partial
              ? changed === "input"
                ? { prompt_tokens: counts.prompt_tokens }
                : { completion_tokens: counts.completion_tokens }
              : { ...counts, ...details };
            const result = await invokeInference(
              sourceFrames(
                [
                  chat({ content: "answer" }),
                  chat({}, "stop"),
                  {
                    choices: [],
                    usage: {
                      prompt_tokens: prompt,
                      completion_tokens: output,
                      total_tokens: prompt + output,
                      ...details,
                    },
                  },
                  { choices: [], usage: tail },
                ],
                true,
              ),
              {
                stream: true,
                fast,
                upstreamConfig: chatUpstream,
                fields: { stream_options: { include_usage: true } },
              },
            );
            const scenario = `${changed}, partial=${partial}, delta=${increase}: ${result.wire}`;
            expect(result.finalized, scenario).toEqual(["SETTLED"]);
            expect(result.settledUsages).toEqual([
              {
                input_tokens: String(counts.prompt_tokens - cached),
                cached_input_tokens: String(cached),
                output_tokens: String(counts.completion_tokens),
                audio_input_tokens: "1",
              },
            ]);
            const tails = jsonFrames(result.wire).filter(
              (frame) => frame.usage && frame.choices.length === 0,
            );
            expect(tails, scenario).toHaveLength(1);
            expect(tails[0]!.usage, scenario).toMatchObject({ ...counts, ...details });
            expect(result.wire.trimEnd()).toEndWith("data: [DONE]");
          }
        }
      }
    }
  },
);
