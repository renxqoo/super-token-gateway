import { expect, test } from "bun:test";
import { decodeRequest, encodeRequest } from "../index.ts";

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
