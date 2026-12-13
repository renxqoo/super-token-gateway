import { expect, test } from "bun:test";
import { SSEParser } from "@gateway/ai";
import { createMockApp } from "../../apps/mock-providers/src/app.ts";

test.each([1, 3, 17])(
  "property: Responses completion retains all %i streamed text fragments",
  async (repeat) => {
    const mock = createMockApp(crypto.randomUUID());
    const output = "结果 🌏 ";
    mock.scenarios.set("fragmented", { output, repeat, chunkBytes: 7 });
    await using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mock.app.fetch });
    const response = await fetch(new URL("/openai/v1/responses", server.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fragmented", input: "hello", stream: true }),
    });
    expect(response.status).toBe(200);
    const frames = new SSEParser()
      .feed(new Uint8Array(await response.arrayBuffer()), true)
      .map(({ data }) => JSON.parse(data));
    const deltas = frames.filter((frame) => frame.type === "response.output_text.delta");
    expect(deltas).toHaveLength(repeat);
    const text = deltas.map((frame) => frame.delta).join("");
    expect(text).toBe(output.repeat(repeat));
    expect(frames.at(-1)).toMatchObject({
      type: "response.completed",
      response: { status: "completed", output: [{ content: [{ type: "output_text", text }] }] },
    });
  },
);
