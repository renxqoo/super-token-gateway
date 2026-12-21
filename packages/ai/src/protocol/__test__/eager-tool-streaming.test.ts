import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

const schema = { type: "object", properties: { value: { type: "string" } }, required: ["value"] };
const tool = { name: "first", input_schema: schema };

for (const stream of [false, true]) {
  test.each([false, true])(
    `Messages tool input streaming flag %s preserves the tool schema on Responses (stream=${stream})`,
    (eager) => {
      const decoded = decodeRequest(
        { stream, messages: [], tools: [{ ...tool, eager_input_streaming: eager }] },
        "messages",
      );
      expect(encodeRequest(decoded, "responses", "model").tools).toEqual([
        { type: "function", name: "first", description: "", parameters: schema },
      ]);
      expect(encodeRequest(decoded, "messages", "model").tools).toMatchObject([
        { name: "first", eager_input_streaming: eager },
      ]);
    },
  );
}

test.each([null, 1, "true"])("Messages rejects non-boolean tool streaming flag %j", (flag) => {
  expect(() =>
    decodeRequest({ messages: [], tools: [{ ...tool, eager_input_streaming: flag }] }, "messages"),
  ).toThrow("tool.eager_input_streaming");
});

test("Gemini cannot stream eager Messages arguments and must reject the conversion", () => {
  const request = decodeRequest(
    { stream: true, messages: [], tools: [{ ...tool, eager_input_streaming: true }] },
    "messages",
  );
  expect(() => encodeRequest(request, "gemini", "model")).toThrow("tool.eager_input_streaming");
});

function chatToolStream() {
  const translator = new StreamTranslator("chat", "messages", "openai", "model", {
    eagerInputTools: new Set(["read", "read_file"]),
  });
  const parser = new SSEParser();
  return (index: number, fn: Record<string, string>, id?: string) => {
    const delta = { tool_calls: [{ index, id, function: fn }] };
    const data = JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] });
    const { chunks } = translator.consume({ event: "", id: "", wire: "", data });
    return parser
      .feed(Buffer.concat(chunks))
      .map((e) => JSON.parse(e.data))
      .filter((f) => f.type !== "message_start");
  };
}

test("symptom: an eager Chat tool starts with a name prefix or delays its first arguments until completion", () => {
  const send = chatToolStream();
  expect(send(0, { name: "read", arguments: "" }, "call_1")).toEqual([]);
  expect(send(0, { name: "_file", arguments: '{"path":' })).toEqual([
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", name: "read_file", id: "call_1", input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"path":' },
    },
  ]);
  expect(send(1, { name: "read", arguments: "{}" }, "call_2")).toEqual([]);
  expect(send(0, { arguments: '"a"}' })).toEqual([
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '"a"}' },
    },
  ]);
});

test("symptom: Chat argument fragments are lost when the eager tool identity arrives late", () => {
  const send = chatToolStream();
  expect(send(0, { arguments: '{"path":' })).toEqual([]);
  expect(send(0, { name: "read" })).toEqual([]);
  expect(send(0, {}, "real_id")).toMatchObject([
    { content_block: { id: "real_id", name: "read" } },
    { delta: { partial_json: '{"path":' } },
  ]);
  expect(() => send(0, { arguments: '"other"}' }, "other_id")).toThrow("identity");
});

function toolStream() {
  const translator = new StreamTranslator("responses", "messages", "openai", "model", {
    eagerInputTools: new Set(["first"]),
  });
  const parser = new SSEParser();
  function feed(type: string, body: Record<string, unknown>) {
    const { chunks } = translator.consume({
      event: type,
      id: "",
      wire: "",
      data: JSON.stringify({ type, ...body }),
    });
    return parser.feed(Buffer.concat(chunks)).map((event) => JSON.parse(event.data));
  }
  return {
    start(index: number, name: string) {
      return feed("response.output_item.added", {
        output_index: index,
        item: { type: "function_call", name, call_id: "call_" + index },
      }).filter((frame) => frame.type !== "message_start");
    },
    args(index: number, delta: string) {
      return feed("response.function_call_arguments.delta", { output_index: index, delta });
    },
    done(index: number) {
      return feed("response.output_item.done", { output_index: index });
    },
  };
}

test("eager Messages tool arguments reach the client at every fragment boundary before item completion", () => {
  const args = JSON.stringify({ value: 'a"雪b' });
  for (let split = 1; split < args.length; split++) {
    const s = toolStream();
    expect(s.start(0, "first")).toMatchObject([
      { type: "content_block_start", index: 0, content_block: { id: "call_0", name: "first" } },
    ]);
    for (const piece of [args.slice(0, split), args.slice(split)]) {
      expect(s.args(0, piece)).toMatchObject([
        { index: 0, delta: { type: "input_json_delta", partial_json: piece } },
      ]);
    }
    expect(s.done(0)).toEqual([{ type: "content_block_stop", index: 0 }]);
  }
});

test.each([true, false])(
  "parallel tools keep Messages block order when the eager tool starts first=%s",
  (eagerFirst) => {
    const s = toolStream();
    const eager = eagerFirst ? 0 : 1;
    const buffered = 1 - eager;
    const start = s.start(0, eagerFirst ? "first" : "buffered");
    expect(start.length).toBe(eagerFirst ? 1 : 0);
    expect(s.start(1, eagerFirst ? "buffered" : "first")).toEqual([]);
    expect(s.args(buffered, '{"ok":true}')).toEqual([]);
    const early = s.args(eager, '{"unfinished":');
    expect(early.map((e) => e.delta.partial_json)).toEqual(eagerFirst ? ['{"unfinished":'] : []);
    expect(s.done(1)).toEqual([]);
    const tail = s.done(0);
    expect([...start, ...early, ...tail].map((e) => [e.index, e.type])).toEqual(
      [0, 1].flatMap((i) =>
        ["content_block_start", "content_block_delta", "content_block_stop"].map((type) => [
          i,
          type,
        ]),
      ),
    );
    expect([...early, ...tail].filter((e) => e.delta).map((e) => e.delta.partial_json)).toEqual(
      eagerFirst ? ['{"unfinished":', '{"ok":true}'] : ['{"ok":true}', '{"unfinished":'],
    );
  },
);
