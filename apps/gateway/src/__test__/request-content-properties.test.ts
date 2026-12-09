import { expect, test } from "bun:test";
import { optionalObject, type Operation } from "@gateway/ai/values";
import { parseClientJson, stringifyExact, transformRequestTexts } from "@gateway/ai";
import { invokeInference } from "./proxy-response-harness.ts";

const requestCases = [
  [
    "chat",
    '{"messages":[{"role":"system","content":"@one","extension":9007199254740993},{"role":"user","content":[{"type":"text","text":"@two","extension":9007199254740993},{"type":"image_url","image_url":{"url":"https://image.invalid"}}]},{"role":"assistant","tool_calls":[{"id":"one","function":{"name":"run","arguments":"@opaque"}}]},{"role":"tool","tool_call_id":"one","content":"@three"}]}',
  ],
  [
    "messages",
    '{"system":[{"type":"text","text":"@one","extension":9007199254740993}],"messages":[{"role":"user","extension":9007199254740993,"content":[{"type":"text","text":"@two"},{"type":"tool_result","tool_use_id":"one","content":"@three","extension":9007199254740993}]},{"role":"assistant","content":[{"type":"tool_use","id":"one","name":"run","input":{"arg":"@opaque"}}]}]}',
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
  "symptom: a %s request field hides another field from input review",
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
          [prompt, input].filter((text) => text === "first" || text === "second"),
        );
        expect(result).toEqual({
          prompt: prompt === "first" ? "FIRST" : prompt,
          input: input === "second" ? "SECOND" : input,
        });
      }
    }
  },
);

const flatWire =
  '{"prompt":["@one",""],"suffix":"@two","input":[9007199254740993,"@three",[1,2]],"max_tokens":9007199254740993}';

test("symptom: text in Completions prompt arrays and suffixes skips input review", async () => {
  const body = optionalObject(parseClientJson(flatWire));
  for (const rejected of [null, ...textSlots]) {
    const visited: string[] = [];
    const result = await transformRequestTexts(body, "completions", async (text) => {
      visited.push(text);
      return { blocked: text === rejected, text: text.toUpperCase() };
    });
    const boundary = rejected === null ? textSlots.length : textSlots.indexOf(rejected) + 1;
    expect(visited).toEqual(textSlots.slice(0, boundary));
    expect(result.blocked).toBe(rejected !== null);
    if (rejected === null) {
      const expected = flatWire.replace(/@(?:one|two|three)/g, (slot) => slot.toUpperCase());
      expect(stringifyExact(result.body)).toBe(expected);
    } else {
      expect(result.body).toBe(body);
    }
    expect(stringifyExact(body)).toBe(flatWire);
  }
  const identity = await transformRequestTexts(body, "completions", async (text) => ({
    blocked: false,
    text,
  }));
  expect(identity.body).toBe(body);
});

test.each([
  { name: "a prompt array", operation: "completions", fields: { prompt: ["a secret"] } },
  { name: "a suffix", operation: "completions", fields: { prompt: "ok", suffix: "a secret" } },
  {
    name: "speech input behind a prompt",
    operation: "speech",
    fields: { prompt: "ok", input: "a secret", voice: "v" },
  },
  {
    name: "a Responses tool output string",
    operation: "responses",
    fields: {
      input: [{ type: "function_call_output", call_id: "call_1", output: "a secret" }],
    },
  },
  {
    name: "a Responses tool output text part after an image",
    operation: "responses",
    fields: {
      input: [
        {
          type: "function_call_output",
          call_id: "call_1",
          output: [
            { type: "input_image", image_url: "https://image.invalid" },
            { type: "input_text", text: "a secret" },
          ],
        },
      ],
    },
  },
] as const)("symptom: $name reaches the upstream without input review", async (entry) => {
  const { operation, fields } = entry;
  const send = (transformStreamContent: (text: string) => string | null) =>
    invokeInference("{}", {
      operation,
      fields,
      outputPolicy: "on_request",
      transformStreamContent,
    });
  const redacted = await send((text) => text.replaceAll("secret", "[hidden]"));
  expect(redacted.dispatchedBodies).toHaveLength(1);
  expect(redacted.dispatchedBodies[0]).toContain("a [hidden]");
  expect(redacted.dispatchedBodies[0]).not.toContain("secret");
  const blocked = await send((text) => (text.includes("secret") ? null : text));
  expect(blocked.dispatches).toBe(0);
  expect(blocked.holds).toBe(0);
  expect(blocked.wire).toContain("fixture_block");
});

const tokenIdPrompts = [
  { name: "a token list", prompt: "[15339,1917]" },
  { name: "a single token", prompt: "[0]" },
  { name: "a nested token list", prompt: "[[15339,1917]]" },
  { name: "an exact large token", prompt: "[9007199254740993]" },
] as const;

const sendCompletion = (
  prompt: string,
  options: Pick<
    NonNullable<Parameters<typeof invokeInference>[1]>,
    "outputPolicy" | "transformStreamContent"
  >,
  stream = false,
) =>
  invokeInference('{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}', {
    operation: "completions",
    rawJsonBody: `{"model":"test-chat","stream":${stream},"prompt":${prompt}}`,
    ...options,
  });

test.each(tokenIdPrompts.flatMap((entry) => [false, true].map((stream) => ({ ...entry, stream }))))(
  "symptom: $name as the prompt bypasses input review (stream: $stream)",
  async ({ prompt, stream }) => {
    const seen: string[] = [];
    const result = await sendCompletion(
      prompt,
      {
        outputPolicy: "on_request",
        transformStreamContent: (text) => {
          seen.push(text);
          return text;
        },
      },
      stream,
    );
    expect(result.dispatches).toBe(0);
    expect(result.holds).toBe(0);
    expect(seen).toEqual([]);
    expect(result.status).toBe(400);
    expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "invalid_request" } });
  },
);

test.each(tokenIdPrompts)(
  "property: $name as the prompt is forwarded unchanged when input review is off",
  async ({ prompt }) => {
    for (const options of [
      {},
      { outputPolicy: "disabled" },
      { outputPolicy: "on_response", transformStreamContent: (text: string) => text },
    ] as const) {
      const result = await sendCompletion(prompt, options);
      expect(result.dispatches).toBe(1);
      expect(result.dispatchedBodies[0]).toContain(`"prompt":${prompt}`);
    }
  },
);

test.each([
  { name: "text", prompt: '"15339"', sent: ["15339"] },
  { name: "a list holding digits as text", prompt: '["15339"]', sent: ["15339"] },
])(
  "property: a prompt of $name is reviewed as text, not rejected as Token IDs",
  async ({ prompt, sent }) => {
    const seen: string[] = [];
    const result = await sendCompletion(prompt, {
      outputPolicy: "on_request",
      transformStreamContent: (text) => {
        seen.push(text);
        return text;
      },
    });
    expect(seen).toEqual([...sent]);
    expect(result.dispatches).toBe(1);
  },
);

test.each(['["ok",15339]', '["ok",[15339]]', "[[15339],[1917]]"])(
  "property: a %s prompt is rejected before any of its text is reviewed",
  async (prompt) => {
    const seen: string[] = [];
    const review = transformRequestTexts(
      optionalObject(parseClientJson(`{"prompt":${prompt},"suffix":"tail"}`)),
      "images",
      async (text) => {
        seen.push(text);
        return { blocked: false, text };
      },
    );
    await expect(review).rejects.toMatchObject({ status: 400, code: "invalid_request" });
    expect(seen).toEqual([]);
  },
);

test.each([
  ["embeddings", '{"input":[[15339],[1917]]}'],
  ["chat", '{"prompt":[15339],"messages":[{"role":"user","content":"Hi"}]}'],
] as const)(
  "property: input review keeps numbers outside a %s request's reviewed prompt",
  async (operation, wire) => {
    const body = optionalObject(parseClientJson(wire));
    const result = await transformRequestTexts(body, operation, async (text) => ({
      blocked: false,
      text,
    }));
    expect(result).toEqual({ blocked: false, body });
    expect(stringifyExact(result.body)).toBe(wire);
  },
);
