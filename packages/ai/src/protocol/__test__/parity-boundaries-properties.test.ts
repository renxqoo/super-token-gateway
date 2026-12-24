import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";
import { publicUsage } from "../response.ts";

test("property: Gemini usage adds prompt, completion and thought counts across partial usage", () => {
  for (const input of [0, 17, 1000]) {
    for (const reasoning of [0, 1, 21]) {
      for (const candidates of [undefined, 0, 9]) {
        const upstream = {
          input_tokens: String(input),
          reasoning_tokens: String(reasoning),
          ...(candidates === undefined ? {} : { output_tokens: String(candidates + reasoning) }),
        };
        expect(publicUsage(upstream, "gemini")).toEqual({
          promptTokenCount: input,
          candidatesTokenCount: candidates ?? 0,
          thoughtsTokenCount: reasoning,
          cachedContentTokenCount: 0,
          totalTokenCount: input + reasoning + (candidates ?? 0),
        });
      }
    }
  }
});

test("property: Messages cache creation partitions sum to total and retain present zero values", () => {
  for (const short of [undefined, 0, 5, 100]) {
    for (const long of [undefined, 0, 7, 50]) {
      if (short === undefined && long === undefined) continue;
      const total = (short ?? 0) + (long ?? 0);
      for (const explicitTotal of [false, true]) {
        const usage = publicUsage(
          {
            input_tokens: "11",
            output_tokens: "7",
            ...(short === undefined ? {} : { cache_write_5m_tokens: String(short) }),
            ...(long === undefined ? {} : { cache_write_1h_tokens: String(long) }),
            ...(explicitTotal ? { cache_write_tokens: String(total) } : {}),
          },
          "messages",
        );
        expect(usage).toEqual({
          input_tokens: 11,
          output_tokens: 7,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: total,
          cache_creation: {
            ...(short === undefined ? {} : { ephemeral_5m_input_tokens: short }),
            ...(long === undefined ? {} : { ephemeral_1h_input_tokens: long }),
          },
        });
      }
    }
  }
});

test("property: every Chat SSE byte split preserves text and bills usage independently of visibility", () => {
  const completion = { choices: [{ index: 0, delta: { content: "星🌟" }, finish_reason: "stop" }] };
  const tail = {
    choices: [],
    usage: { prompt_tokens: 17, completion_tokens: 3, total_tokens: 20 },
  };
  const original = Buffer.from(
    `data: ${JSON.stringify(completion)}\n\ndata: ${JSON.stringify(tail)}\n\ndata: [DONE]\n\n`,
  );
  for (const includeChatUsage of [false, true]) {
    for (let cut = 0; cut <= original.byteLength; cut++) {
      const translator = new StreamTranslator("chat", "chat", "openai", "client", {
        includeChatUsage,
      });
      const input = new SSEParser();
      const chunks = [
        ...input.feed(original.subarray(0, cut)),
        ...input.feed(original.subarray(cut), true),
      ].flatMap((event) => translator.consume(event).chunks);
      chunks.push(...translator.finalize());
      const output = new SSEParser().feed(Buffer.concat(chunks), true).map((event) => event.data);
      const parsed = output.map((data) => (data === "[DONE]" ? data : JSON.parse(data)));
      expect(parsed).toEqual([
        {
          ...completion,
          object: "chat.completion.chunk",
          created: expect.any(Number),
        },
        ...(includeChatUsage
          ? [
              {
                ...tail,
                object: "chat.completion.chunk",
                created: expect.any(Number),
              },
            ]
          : []),
        "[DONE]",
      ]);
      expect(translator.usage).toMatchObject({ input_tokens: "17", output_tokens: "3" });
    }
  }
});

test("property: Chat to Responses delivers parallel tool calls in declared index order", () => {
  for (const arrival of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    const translator = new StreamTranslator("chat", "responses", "openai", "client");
    const consume = (data: string) =>
      translator.consume({ event: "message", id: "", data, wire: `data: ${data}\n\n` }).chunks;
    const chunks = arrival.flatMap((index, position) =>
      consume(
        JSON.stringify({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index,
                    id: `call_${index}`,
                    function: {
                      name: `function_${index}`,
                      arguments: `{"i":${index}}`,
                    },
                  },
                ],
              },
              finish_reason: position === arrival.length - 1 ? "tool_calls" : null,
            },
          ],
        }),
      ),
    );
    chunks.push(...consume("[DONE]"), ...translator.finalize());
    const output = new SSEParser().feed(Buffer.concat(chunks), true);
    const completed = output.find((event) => event.event === "response.completed");
    expect(completed).toBeDefined();
    expect(JSON.parse(completed!.data).response.output).toMatchObject([
      { name: "function_0", call_id: "call_0", arguments: '{"i":0}' },
      { name: "function_1", call_id: "call_1", arguments: '{"i":1}' },
      { name: "function_2", call_id: "call_2", arguments: '{"i":2}' },
    ]);
  }
});
