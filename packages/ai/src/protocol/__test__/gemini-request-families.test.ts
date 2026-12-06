import { expect, test } from "bun:test";
import { decodeRequest, encodeRequest } from "../request.ts";

test("independent Gemini request aliases can change spelling without changing their values", () => {
  const options = [
    ["maxOutputTokens", "max_output_tokens", 241],
    ["topP", "top_p", 0.625],
    ["topK", "top_k", 13],
    ["stopSequences", "stop_sequences", ["stop", "终"]],
  ] as const;
  for (const container of ["generationConfig", "generation_config"]) {
    for (let mask = 0; mask < 2 ** options.length; mask++) {
      const config = Object.fromEntries(
        options.map(([camel, snake, value], index) => [mask & (1 << index) ? snake : camel, value]),
      );
      const body = { contents: [{ role: "user", parts: [{ text: "go" }] }], [container]: config };
      const read = (fields: Record<string, unknown>) =>
        decodeRequest({ ...body, [container]: fields }, "gemini");
      expect(read(config)).toMatchObject({
        maxTokens: 241,
        topP: 0.625,
        topK: 13,
        stop: ["stop", "终"],
      });
      for (const [camel, snake, value] of options) {
        expect(() => read({ ...config, [camel]: value, [snake]: value })).toThrow(
          expect.objectContaining({ status: 422, code: "conversion_loss" }),
        );
      }
    }
  }
});

test("structured Gemini results keep their values and declared call IDs in Messages", () => {
  for (const count of [1, 2, 4]) {
    const calls = Array.from({ length: count }, (_, i) => ({
      id: "call-" + i,
      name: "lookup",
      args: { n: i },
    }));
    for (const structured of [false, true]) {
      const resultFor = (id: string) =>
        structured ? { detail: { id, entries: [id.length, id] }, ok: true } : { id };
      for (const order of [calls, calls.toReversed()]) {
        const request = {
          contents: [
            { role: "model", parts: calls.map((functionCall) => ({ functionCall })) },
            {
              role: "user",
              parts: order.map(({ id, name }) => ({
                functionResponse: { id, name, response: resultFor(id) },
              })),
            },
          ],
        };
        const encoded = encodeRequest(decodeRequest(request, "gemini"), "messages", "model");
        const messages = encoded.messages as {
          content: { type: string; tool_use_id: string; content: string }[];
        }[];
        expect(
          messages.at(-1)!.content.map((part) => ({
            type: part.type,
            id: part.tool_use_id,
            value: JSON.parse(part.content),
          })),
        ).toEqual(order.map(({ id }) => ({ type: "tool_result", id, value: resultFor(id) })));
      }
    }
  }
});

test("symptom: decodeGeminiTools leaves legacy uppercase OpenAPI parameters unnormalized and accepts conflicting schema aliases", () => {
  for (const [legacyType, jsonType] of [
    ["STRING", "string"],
    ["INTEGER", "integer"],
    ["BOOLEAN", "boolean"],
  ] as const) {
    for (const depth of [1, 2, 4]) {
      for (const snake of [false, true]) {
        const properties = ["type", "items", "nullable", "any_of"].slice(0, depth);
        let legacy: Record<string, unknown> = { type: legacyType, nullable: true };
        let canonical: Record<string, unknown> = { type: [jsonType, "null"] };
        for (const [i, key] of properties.entries()) {
          const alternatives = snake ? "any_of" : "anyOf";
          const minimum = snake ? "min_items" : "minItems";
          legacy = {
            type: "OBJECT",
            required: [key],
            properties: {
              [key]: {
                type: "ARRAY",
                [minimum]: String(i),
                items: { [alternatives]: [legacy, { type: "NUMBER" }] },
              },
            },
          };
          canonical = {
            type: "object",
            required: [key],
            properties: {
              [key]: {
                type: "array",
                minItems: i,
                items: { anyOf: [canonical, { type: "number" }] },
              },
            },
          };
        }
        const modern = { ...canonical, "x-provider-field": legacyType };
        const toolSchema = snake ? "parameters_json_schema" : "parametersJsonSchema";
        const responseSchema = snake ? "response_json_schema" : "responseJsonSchema";
        const legacyResponse = snake ? "response_schema" : "responseSchema";
        const decode = (tool: object, generation: object) =>
          decodeRequest(
            {
              contents: [{ role: "user", parts: [{ text: "hi" }] }],
              tools: [{ functionDeclarations: [{ name: "f", ...tool }] }],
              generationConfig: { responseMimeType: "application/json", ...generation },
            },
            "gemini",
          );
        const converted = decode({ parameters: legacy }, { [legacyResponse]: legacy });
        expect(converted.tools.map((tool) => tool.schema)).toEqual([canonical]);
        expect(converted.outputFormat).toEqual({ type: "json_schema", schema: canonical });
        const unchanged = decode({ [toolSchema]: modern }, { [responseSchema]: modern });
        expect(unchanged.tools.map((tool) => tool.schema)).toEqual([modern]);
        expect(unchanged.outputFormat).toEqual({ type: "json_schema", schema: modern });
        const conflict = expect.objectContaining({ status: 422, code: "conversion_loss" });
        expect(() =>
          decode({ parameters: legacy, [toolSchema]: canonical }, { [responseSchema]: modern }),
        ).toThrow(conflict);
        expect(() =>
          decode(
            { [toolSchema]: modern },
            { [legacyResponse]: legacy, [responseSchema]: canonical },
          ),
        ).toThrow(conflict);
      }
    }
  }
});
