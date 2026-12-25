import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";

type Protocol = "chat" | "messages" | "gemini" | "responses";
type Segment =
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; args: Record<string, unknown> };
type Frame = { event: string; data: string };

const SEED = 20261130;
const protocols: Protocol[] = ["chat", "messages", "gemini", "responses"];
const dialect = {
  chat: "openai",
  responses: "openai",
  messages: "anthropic",
  gemini: "gemini",
} as const;
const words = ["alpha", " beta", " 中文", " 🌍", " x", "\n", " done."];
const names = ["lookup", "get_weather", "search_docs"];

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function randomSegments(rng: () => number): Segment[] {
  const segments: Segment[] = [];
  const count = 1 + Math.floor(rng() * 5);
  let tools = 0;
  for (let i = 0; i < count; i++) {
    if (rng() < 0.5) {
      let text = "";
      const length = 1 + Math.floor(rng() * 4);
      for (let j = 0; j < length; j++) text += pick(rng, words);
      segments.push({ kind: "text", text });
    } else {
      segments.push({
        kind: "tool",
        id: `call_${tools++}`,
        name: pick(rng, names),
        args: { q: pick(rng, words), n: Math.floor(rng() * 1000), nested: { flag: rng() < 0.5 } },
      });
    }
  }
  return segments;
}

function fragments(text: string, rng: () => number): string[] {
  const out: string[] = [];
  const chars = [...text];
  let at = 0;
  while (at < chars.length) {
    const size = 1 + Math.floor(rng() * 6);
    out.push(chars.slice(at, at + size).join(""));
    at += size;
  }
  return out.length ? out : [""];
}

function frame(body: Record<string, unknown>, event = "message"): Frame {
  return { event: typeof body.type === "string" ? body.type : event, data: JSON.stringify(body) };
}

function sourceFrames(source: Protocol, segments: Segment[], rng: () => number): Frame[] {
  const hasTool = segments.some((segment) => segment.kind === "tool");
  const frames: Frame[] = [];
  if (source === "chat") {
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
      frames.push(frame({ id: "c", choices: [{ index: 0, delta, finish_reason: finish }] }));
    chunk({ role: "assistant" });
    let toolIndex = 0;
    for (const segment of segments) {
      if (segment.kind === "text") {
        for (const piece of fragments(segment.text, rng)) chunk({ content: piece });
        continue;
      }
      const index = toolIndex++;
      const nameParts =
        rng() < 0.3 ? [segment.name.slice(0, 3), segment.name.slice(3)] : [segment.name];
      const argParts = fragments(JSON.stringify(segment.args), rng);
      nameParts.forEach((name, i) =>
        chunk({
          tool_calls: [
            {
              index,
              ...(i === 0 ? { id: segment.id, type: "function" } : {}),
              function: { name, ...(i === 0 ? { arguments: "" } : {}) },
            },
          ],
        }),
      );
      for (const piece of argParts)
        chunk({ tool_calls: [{ index, function: { arguments: piece } }] });
    }
    chunk({}, hasTool ? "tool_calls" : "stop");
    frames.push(frame({ id: "c", choices: [], usage: { prompt_tokens: 3, completion_tokens: 9 } }));
    frames.push({ event: "message", data: "[DONE]" });
    return frames;
  }
  if (source === "messages") {
    frames.push(frame({ type: "message_start", message: { id: "m", usage: { input_tokens: 3 } } }));
    segments.forEach((segment, index) => {
      if (segment.kind === "text") {
        frames.push(
          frame({ type: "content_block_start", index, content_block: { type: "text", text: "" } }),
        );
        for (const piece of fragments(segment.text, rng)) {
          frames.push(
            frame({
              type: "content_block_delta",
              index,
              delta: { type: "text_delta", text: piece },
            }),
          );
        }
      } else {
        frames.push(
          frame({
            type: "content_block_start",
            index,
            content_block: { type: "tool_use", id: segment.id, name: segment.name, input: {} },
          }),
        );
        for (const piece of fragments(JSON.stringify(segment.args), rng)) {
          frames.push(
            frame({
              type: "content_block_delta",
              index,
              delta: { type: "input_json_delta", partial_json: piece },
            }),
          );
        }
      }
      frames.push(frame({ type: "content_block_stop", index }));
    });
    frames.push(
      frame({
        type: "message_delta",
        delta: { stop_reason: hasTool ? "tool_use" : "end_turn" },
        usage: { output_tokens: 9 },
      }),
    );
    frames.push(frame({ type: "message_stop" }));
    return frames;
  }
  if (source === "gemini") {
    const parts: Record<string, unknown>[] = [];
    for (const segment of segments) {
      if (segment.kind === "text")
        for (const piece of fragments(segment.text, rng)) parts.push({ text: piece });
      else parts.push({ functionCall: { id: segment.id, name: segment.name, args: segment.args } });
    }
    const finish = { finishReason: "STOP" };
    const usage = { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 9 } };
    const coalesced = rng() < 0.5;
    let at = 0;
    while (at < parts.length) {
      const size = 1 + Math.floor(rng() * 3);
      const group = parts.slice(at, at + size);
      at += size;
      const last = at >= parts.length && coalesced;
      frames.push(
        frame({
          candidates: [
            { index: 0, content: { role: "model", parts: group }, ...(last ? finish : {}) },
          ],
          ...(last ? usage : {}),
        }),
      );
    }
    if (!coalesced) frames.push(frame({ candidates: [{ index: 0, ...finish }], ...usage }));
    return frames;
  }
  frames.push(frame({ type: "response.created", response: { id: "r", status: "in_progress" } }));
  segments.forEach((segment, index) => {
    if (segment.kind === "text") {
      frames.push(
        frame({
          type: "response.output_item.added",
          output_index: index,
          item: { type: "message", role: "assistant", content: [] },
        }),
      );
      for (const piece of fragments(segment.text, rng)) {
        frames.push(
          frame({
            type: "response.output_text.delta",
            output_index: index,
            content_index: 0,
            delta: piece,
          }),
        );
      }
    } else {
      frames.push(
        frame({
          type: "response.output_item.added",
          output_index: index,
          item: { type: "function_call", call_id: segment.id, name: segment.name, arguments: "" },
        }),
      );
      for (const piece of fragments(JSON.stringify(segment.args), rng)) {
        frames.push(
          frame({
            type: "response.function_call_arguments.delta",
            output_index: index,
            delta: piece,
          }),
        );
      }
    }
    frames.push(frame({ type: "response.output_item.done", output_index: index }));
  });
  frames.push(
    frame({
      type: "response.completed",
      response: { id: "r", status: "completed", usage: { input_tokens: 3, output_tokens: 9 } },
    }),
  );
  return frames;
}

function translate(source: Protocol, target: Protocol, frames: Frame[]) {
  const translator = new StreamTranslator(source, target, dialect[source], "model");
  const chunks = frames.flatMap(
    ({ event, data }) => translator.consume({ event, data, id: "", wire: "" }).chunks,
  );
  return new SSEParser()
    .feed(Buffer.concat([...chunks, ...translator.finalize()]), true)
    .filter((event) => event.data !== "[DONE]")
    .map((event) => JSON.parse(event.data));
}

function normalize(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const segment of segments) {
    if (segment.kind === "text") {
      if (!segment.text) continue;
      const last = out.at(-1);
      if (last?.kind === "text") last.text += segment.text;
      else out.push({ ...segment });
    } else out.push({ ...segment });
  }
  return out;
}

type TargetEvents = ReturnType<typeof translate>;

function reassemble(target: Protocol, events: TargetEvents) {
  if (target === "chat") {
    let text = "";
    const tools = new Map<number, { id: string; name: string; args: string }>();
    let finish: string | null = null;
    for (const event of events) {
      for (const choice of event.choices ?? []) {
        if (typeof choice.delta?.content === "string") text += choice.delta.content;
        for (const call of choice.delta?.tool_calls ?? []) {
          const tool = tools.get(call.index) ?? { id: "", name: "", args: "" };
          tool.id ||= call.id ?? "";
          tool.name += call.function?.name ?? "";
          tool.args += call.function?.arguments ?? "";
          tools.set(call.index, tool);
        }
        finish = choice.finish_reason ?? finish;
      }
    }
    const ordered = [...tools.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, tool]) => ({ index, ...tool }));
    return {
      text,
      tools: ordered.map(({ id, name, args }) => ({
        kind: "tool",
        id,
        name,
        args: JSON.parse(args || "{}"),
      })),
      indexes: ordered.map(({ index }) => index),
      finish,
    };
  }
  const segments: Segment[] = [];
  if (target === "messages") {
    const blocks = new Map<number, { type: string; id: string; name: string; text: string }>();
    let finish: string | null = null;
    for (const event of events) {
      if (event.type === "content_block_start") {
        const block = event.content_block;
        blocks.set(event.index, {
          type: block.type,
          id: block.id ?? "",
          name: block.name ?? "",
          text: block.text ?? "",
        });
      } else if (event.type === "content_block_delta") {
        const block = blocks.get(event.index)!;
        block.text += event.delta.text ?? event.delta.partial_json ?? "";
      } else if (event.type === "message_delta") finish = event.delta?.stop_reason ?? finish;
    }
    for (const [, block] of [...blocks.entries()].sort(([a], [b]) => a - b)) {
      segments.push(
        block.type === "tool_use"
          ? { kind: "tool", id: block.id, name: block.name, args: JSON.parse(block.text || "{}") }
          : { kind: "text", text: block.text },
      );
    }
    return { segments: normalize(segments), finish };
  }
  if (target === "gemini") {
    let finish: string | null = null;
    for (const event of events) {
      const candidate = event.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.functionCall) {
          segments.push({
            kind: "tool",
            id: part.functionCall.id,
            name: part.functionCall.name,
            args: part.functionCall.args,
          });
        } else if (typeof part.text === "string") segments.push({ kind: "text", text: part.text });
      }
      finish = candidate?.finishReason ?? finish;
    }
    return { segments: normalize(segments), finish };
  }
  const items = new Map<
    number,
    { type: string; id: string; name: string; text: string; done?: string }
  >();
  let finish: string | null = null;
  for (const event of events) {
    if (event.type === "response.output_item.added") {
      const item = event.item;
      items.set(event.output_index, {
        type: item.type,
        id: item.call_id ?? "",
        name: item.name ?? "",
        text: "",
      });
    } else if (
      event.type === "response.output_text.delta" ||
      event.type === "response.function_call_arguments.delta"
    ) {
      items.get(event.output_index)!.text += event.delta;
    } else if (event.type === "response.function_call_arguments.done") {
      items.get(event.output_index)!.done = event.arguments;
    } else if (event.type === "response.completed" || event.type === "response.incomplete") {
      finish = event.response?.status ?? event.type;
    }
  }
  for (const [, item] of [...items.entries()].sort(([a], [b]) => a - b)) {
    if (item.type === "function_call") {
      segments.push({
        kind: "tool",
        id: item.id,
        name: item.name,
        args: JSON.parse(item.done ?? (item.text || "{}")),
      });
    } else if (item.type === "message") segments.push({ kind: "text", text: item.text });
  }
  return { segments: normalize(segments), finish };
}

const pairs = protocols.flatMap((source) => protocols.map((target) => [source, target] as const));

test.each(pairs)(
  "property: %s stream text and tool segments arrive in %s in source order, with Chat tools buffered after text for Responses, across arbitrary frame fragmentation (seed 20261130)",
  (source, target) => {
    const rng = makeRng(SEED + protocols.indexOf(source) * 4 + protocols.indexOf(target));
    for (let i = 0; i < 200; i++) {
      const segments = randomSegments(rng);
      const frames = sourceFrames(source, segments, rng);
      const label = `${source}->${target} ${JSON.stringify(segments)}`;
      const result = reassemble(target, translate(source, target, frames));
      const sourceOrder = normalize(segments);
      const tools = sourceOrder.filter((segment) => segment.kind === "tool");
      const expected =
        source === "chat" && target === "responses"
          ? normalize([...sourceOrder.filter((segment) => segment.kind === "text"), ...tools])
          : sourceOrder;
      if ("text" in result) {
        expect({ text: result.text, tools: result.tools, indexes: result.indexes }, label).toEqual({
          text: expected.map((segment) => (segment.kind === "text" ? segment.text : "")).join(""),
          tools,
          indexes: tools.map((_, index) => index),
        });
        expect(result.finish, label).toBe(tools.length ? "tool_calls" : "stop");
      } else {
        expect(result.segments, label).toEqual(expected);
        if (target === "messages")
          expect(result.finish, label).toBe(tools.length ? "tool_use" : "end_turn");
        if (target === "gemini") expect(result.finish, label).toBe("STOP");
        if (target === "responses") expect(result.finish, label).toBe("completed");
      }
    }
  },
);

function sourceProgress(source: Protocol, frames: Frame[]) {
  let text = "";
  const started = new Map<number, string>();
  const completed = new Set<string>();
  for (const { data } of frames) {
    const body = JSON.parse(data);
    if (source === "gemini") {
      for (const part of body.candidates?.[0]?.content?.parts ?? []) {
        if (typeof part.text === "string") text += part.text;
        if (part.functionCall) completed.add(part.functionCall.id);
      }
    } else if (source === "messages") {
      if (body.type === "content_block_start" && body.content_block.type === "tool_use") {
        started.set(body.index, body.content_block.id);
      } else if (body.type === "content_block_delta" && body.delta.type === "text_delta") {
        text += body.delta.text;
      } else if (body.type === "content_block_stop" && started.has(body.index)) {
        completed.add(started.get(body.index)!);
      }
    } else {
      if (body.type === "response.output_item.added" && body.item.type === "function_call") {
        started.set(body.output_index, body.item.call_id);
      } else if (body.type === "response.output_text.delta") {
        text += body.delta;
      } else if (body.type === "response.output_item.done" && started.has(body.output_index)) {
        completed.add(started.get(body.output_index)!);
      }
    }
  }
  return { text, completed };
}

function emittedProgress(target: Protocol, events: TargetEvents) {
  let text = "";
  const tools = new Set<string>();
  for (const event of events) {
    if (target === "chat") {
      for (const choice of event.choices ?? []) {
        if (typeof choice.delta?.content === "string") text += choice.delta.content;
        for (const call of choice.delta?.tool_calls ?? []) if (call.id) tools.add(call.id);
      }
    } else if (target === "messages") {
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        tools.add(event.content_block.id);
      } else if (event.type === "content_block_start" && event.content_block.type === "text") {
        text += event.content_block.text ?? "";
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        text += event.delta.text;
      }
    } else if (target === "gemini") {
      for (const part of event.candidates?.[0]?.content?.parts ?? []) {
        if (typeof part.text === "string") text += part.text;
        if (part.functionCall) tools.add(part.functionCall.id);
      }
    } else if (event.type === "response.output_text.delta") {
      text += event.delta;
    } else if (event.type === "response.output_item.added" && event.item.type === "function_call") {
      tools.add(event.item.call_id);
    }
  }
  return { text, tools };
}

const releasePairs = pairs.filter(([source]) => source !== "chat");

test.each(releasePairs)(
  "property: %s stream text and completed tools are released to %s by the source frame that completes them (seed 20261130)",
  (source, target) => {
    const rng = makeRng(SEED + 97 + protocols.indexOf(source) * 4 + protocols.indexOf(target));
    for (let i = 0; i < 200; i++) {
      const segments = randomSegments(rng);
      const frames = sourceFrames(source, segments, rng);
      const translator = new StreamTranslator(source, target, dialect[source], "model");
      const parser = new SSEParser();
      const events: TargetEvents = [];
      frames.forEach(({ event, data }, index) => {
        const { chunks } = translator.consume({ event, data, id: "", wire: "" });
        events.push(
          ...parser
            .feed(Buffer.concat(chunks))
            .filter((parsed) => parsed.data !== "[DONE]")
            .map((parsed) => JSON.parse(parsed.data)),
        );
        const consumed = sourceProgress(source, frames.slice(0, index + 1));
        const emitted = emittedProgress(target, events);
        const label = `${source}->${target} after frame ${index} ${data} of ${JSON.stringify(segments)}`;
        expect(emitted.text, label).toBe(consumed.text);
        for (const id of consumed.completed) {
          if (!emitted.tools.has(id)) throw new Error(`tool ${id} withheld: ${label}`);
        }
      });
    }
  },
);
