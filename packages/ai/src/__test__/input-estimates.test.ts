import { expect, test } from "bun:test";
import type { Protocol } from "../values/vocabulary.ts";
import { estimateTextInputForProtocol } from "../input-estimate.ts";
import { estimateRequestTokens, stringifyExact } from "../index.ts";

const SEED = 20261206;
const alphabet = ["a", "Z", " ", "。", "中", "한", "か", "€", "😀", "\n"];
const dialects = { chat: "openai", responses: "openai", messages: "anthropic", gemini: "gemini" };

test("property: increasing the declared output schema cannot leave the visible input count unchanged", () => {
  for (const protocol of ["chat", "responses", "messages", "gemini"] as const) {
    const body = textRequest(protocol, "", ["hello"]);
    const count = (size: number) => {
      const schema = { type: "object", properties: { ["x".repeat(size)]: { type: "string" } } };
      const fields = {
        chat: { response_format: { type: "json_schema", json_schema: { schema } } },
        responses: { text: { format: { type: "json_schema", schema } } },
        messages: { output_config: { format: { type: "json_schema", schema } } },
        gemini: { generationConfig: { responseJsonSchema: schema } },
      };
      return estimateRequestTokens(protocol, { ...body, ...fields[protocol] });
    };
    for (const size of [4, 40, 400]) {
      expect(count(size + 8), `${protocol}, ${size}`).toBeGreaterThan(count(size));
    }
  }
});

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function textRequest(protocol: Protocol, system: string, turns: string[]) {
  if (protocol === "responses")
    return {
      model: "m",
      instructions: system,
      input: turns.map((content) => ({ role: "user", content })),
    };
  if (protocol === "messages")
    return {
      model: "m",
      max_tokens: 16,
      system,
      messages: turns.map((content) => ({ role: "user", content })),
    };
  if (protocol === "gemini")
    return {
      systemInstruction: { parts: [{ text: system }] },
      contents: turns.map((text) => ({ role: "user", parts: [{ text }] })),
    };
  return {
    model: "m",
    messages: [
      { role: "system", content: system },
      ...turns.map((content) => ({ role: "user", content })),
    ],
  };
}

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: new inline message labels force a %s ceiling while remote references must stay unbounded",
  (protocol) => {
    const payload = textRequest(protocol, "", ["hello"]);
    const turn = (payload.messages ?? payload.contents ?? payload.input)!.at(-1)!;
    const estimate = () =>
      estimateTextInputForProtocol(protocol, dialects[protocol], payload, JSON.stringify(payload));
    const initial = estimate();
    expect(initial).toBeGreaterThan(0);
    const bytes = Buffer.byteLength(JSON.stringify(payload));
    Object.assign(turn, { displayLabel: "雪🌱", timelinePosition: 7, expanded: false });
    expect(estimate()).toBe(initial! + Buffer.byteLength(JSON.stringify(payload)) - bytes);
    for (const key of [
      "previous_response_id",
      "contextId",
      "file_id",
      "imageUrl",
      "imageUrls",
      "imageURLs",
      "images",
      "fileUuid",
      "asset_id",
      "resourceUris",
      "cachedContent",
      "cachedContentId",
      "cached_content_id",
      "attachment_id",
      "tool_choice",
    ]) {
      Object.assign(turn, { [key]: "remote" });
      expect(estimate(), key).toBeUndefined();
      Reflect.deleteProperty(turn, key);
    }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  `property: the %s reservation bound covers the published token count (seed ${SEED})`,
  (protocol) => {
    const random = rng(SEED);
    const text = () =>
      Array.from(
        { length: Math.floor(random() * 400) },
        () => alphabet[Math.floor(random() * alphabet.length)],
      ).join("");
    for (let sample = 0; sample < 200; sample++) {
      const body = textRequest(
        protocol,
        text(),
        Array.from({ length: 1 + Math.floor(random() * 4) }, text),
      );
      const bound = estimateTextInputForProtocol(
        protocol,
        dialects[protocol],
        body,
        stringifyExact(body),
      );
      expect(bound, `${protocol} sample ${sample}`).toBeNumber();
      expect(bound!, `${protocol} sample ${sample}`).toBeGreaterThanOrEqual(
        estimateRequestTokens(protocol, body),
      );
    }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "property: media-shaped JSON in %s tool schemas and results was counted as attachments",
  (protocol) => {
    for (const type of ["image", "image_url", "input_image"]) {
      for (const count of [2, 5, 10]) {
        const body = (size: number, itemType = type) => {
          const items = Array.from({ length: size }, () => ({ type: itemType }));
          const parameters = {
            type: "object",
            properties: { item: { type: "object", examples: items } },
          };
          if (protocol === "gemini") {
            return {
              contents: [
                { role: "user", parts: [{ text: "check inventory" }] },
                { role: "model", parts: [{ functionCall: { name: "inventory", args: {} } }] },
                {
                  role: "user",
                  parts: [{ functionResponse: { name: "inventory", response: { items } } }],
                },
              ],
            };
          }
          if (protocol === "messages") {
            return {
              ...textRequest(protocol, "", ["check inventory"]),
              tools: [{ name: "inventory", input_schema: parameters }],
            };
          }
          return {
            ...textRequest(protocol, "", ["check inventory"]),
            tools: [
              {
                type: "function",
                ...(protocol === "chat"
                  ? { function: { name: "inventory", parameters } }
                  : { name: "inventory", parameters }),
              },
            ],
          };
        };
        const payload = body(count);
        const counted = estimateRequestTokens(protocol, payload);
        expect(counted, `${type}, ${count}`).toBe(
          estimateRequestTokens(protocol, body(count, "x".repeat(type.length))),
        );
        expect(counted, `${type}, ${count}`).toBeGreaterThan(
          estimateRequestTokens(protocol, body(0)),
        );
        expect(
          estimateTextInputForProtocol(
            protocol,
            dialects[protocol],
            payload,
            stringifyExact(payload),
          )!,
        ).toBeGreaterThanOrEqual(counted);
      }
    }
  },
);

test.each([
  [
    "chat",
    { messages: [{ role: "user", content: [] }] },
    {
      messages: [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "https://example.invalid/image.png" } }],
        },
      ],
    },
  ],
  [
    "responses",
    { input: [{ role: "user", content: [] }] },
    {
      input: [
        {
          role: "user",
          content: [{ type: "input_image", image_url: "https://example.invalid/image.png" }],
        },
      ],
    },
  ],
  [
    "messages",
    { messages: [{ role: "user", content: [] }] },
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "url", url: "https://example.invalid/image.png" } },
          ],
        },
      ],
    },
  ],
  [
    "gemini",
    { contents: [{ role: "user", parts: [] }] },
    {
      contents: [
        { role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "AAAA" } }] },
      ],
    },
  ],
] as const)(
  "property: %s counts a native media part independently of its encoded data",
  (protocol, empty, image) => {
    expect(estimateRequestTokens(protocol, image) - estimateRequestTokens(protocol, empty)).toBe(
      256,
    );
  },
);
