import { expect, test } from "bun:test";
import { optionalObject } from "@gateway/contracts";
import type { Operation } from "@gateway/kernel";
import { parseClientJson, stringifyExact } from "@gateway/protocol";
import { transformRequestTexts } from "../upstream-content.ts";

const requestCases = [
  [
    "chat",
    '{"messages":[{"role":"system","content":"@one","extension":9007199254740993},{"role":"user","content":[{"type":"text","text":"@two","extension":9007199254740993},{"type":"image_url","image_url":{"url":"https://image.invalid"}}]},{"role":"assistant","tool_calls":[{"id":"one","function":{"name":"run","arguments":"@opaque"}}]},{"role":"tool","tool_call_id":"one","content":"@three"}]}',
  ],
  [
    "messages",
    '{"system":[{"type":"text","text":"@one","extension":9007199254740993}],"messages":[{"role":"user","extension":9007199254740993,"content":[{"type":"text","text":"@two"},{"type":"tool_result","tool_use_id":"one","content":"@opaque","extension":9007199254740993}]},{"role":"assistant","content":[{"type":"text","text":"@three"}]}]}',
  ],
  [
    "responses",
    '{"instructions":"@one","input":[{"role":"user","content":[{"type":"input_text","text":"@two","extension":9007199254740993}]},{"type":"function_call_output","call_id":"one","output":[{"type":"input_text","text":"@three","extension":9007199254740993},{"type":"input_image","image_url":"https://image.invalid"}]},{"type":"function_call","call_id":"two","arguments":"@opaque","extension":9007199254740993}]}',
  ],
  [
    "gemini",
    '{"systemInstruction":{"parts":[{"text":"@one","extension":9007199254740993}]},"contents":[{"role":"user","extension":9007199254740993,"parts":[{"text":"@two","extension":9007199254740993},{"inlineData":{"mimeType":"image/png","data":"QUJD"}}]},{"role":"model","parts":[{"functionCall":{"name":"run","args":{"data":"@opaque"}}},{"text":"@three"}]}]}',
  ],
] as const satisfies readonly (readonly [Operation, string])[];

const textSlots = ["@one", "@two", "@three"] as const;

test.each(requestCases)(
  "property: %s request transforms preserve opaque fields and exact numbers, with atomic rejection at every text slot",
  async (operation, wire) => {
    const body = optionalObject(parseClientJson(wire));
    for (const rejected of [null, ...textSlots]) {
      const visited: string[] = [];
      const result = await transformRequestTexts(body, operation, async (text) => {
        visited.push(text);
        return { blocked: text === rejected, text: text.toUpperCase() };
      });
      const boundary = rejected === null ? textSlots.length : textSlots.indexOf(rejected) + 1;
      expect(visited).toEqual(textSlots.slice(0, boundary));
      expect(result.blocked).toBe(rejected !== null);
      if (rejected === null) {
        const expected = wire.replace(/@(?:one|two|three)/g, (slot) => slot.toUpperCase());
        expect(stringifyExact(result.body)).toBe(expected);
      } else {
        expect(result.body).toBe(body);
      }
      expect(stringifyExact(body)).toBe(wire);
    }

    const identity = await transformRequestTexts(body, operation, async (text) => ({
      blocked: false,
      text,
    }));
    expect(identity.body).toBe(body);
  },
);

test.each(["chat", "embeddings", "speech"] as const)(
  "property: %s flat request uses the first string field, including empty prompt shadowing input",
  async (operation) => {
    for (const prompt of [null, "", "first"]) {
      for (const input of [null, "", "second"]) {
        const body = { prompt, input };
        const seen: string[] = [];
        const { blocked, body: result } = await transformRequestTexts(
          body,
          operation,
          async (text) => {
            seen.push(text);
            return { blocked: false, text: text.toUpperCase() };
          },
        );
        expect(blocked).toBe(false);
        expect(seen).toEqual(
          prompt === "first" ? ["first"] : prompt === null && input === "second" ? ["second"] : [],
        );
        expect(result).toEqual({
          prompt: prompt === "first" ? "FIRST" : prompt,
          input: prompt === null && input === "second" ? "SECOND" : input,
        });
      }
    }
  },
);
