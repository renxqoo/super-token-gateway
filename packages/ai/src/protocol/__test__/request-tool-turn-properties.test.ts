import { expect, test } from "bun:test";
import { decodeRequest, encodeRequest } from "../request.ts";

type Protocol = "chat" | "messages" | "gemini" | "responses";
type Json = Record<string, unknown>;
type Call = { id: string; name: string; args: Json; result: string };
type Turn = { user: string; text: string; calls: Call[]; order: number[] };
type Event =
  | { kind: "user" | "assistant"; text: string }
  | { kind: "call"; index: number; name: string; args: unknown }
  | { kind: "result"; index: number; value: string };

const SEED = 20261203;
const ROUNDS = 200;
const protocols = ["chat", "messages", "gemini", "responses"] as const;
const names = ["lookup", "weather", "search"];

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * max);
  };
}

function randomTurns(pick: (max: number) => number, withIds: boolean): Turn[] {
  let serial = 0;
  return Array.from({ length: 1 + pick(3) }, (_, turn) => {
    const calls = Array.from({ length: pick(4) }, (): Call => {
      serial++;
      return {
        id: `tool_${serial}`,
        name: names[pick(names.length)]!,
        args: pick(3) === 0 ? {} : { city: `城市${serial}`, nested: { n: pick(9) } },
        result: pick(4) === 0 ? "" : `result ${serial} 🙂`,
      };
    });
    const order = calls.map((_, index) => index);
    if (withIds) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = pick(i + 1);
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
    } else {
      const rank = new Map(names.map((name) => [name, pick(100)]));
      order.sort((a, b) => rank.get(calls[a]!.name)! - rank.get(calls[b]!.name)! || a - b);
    }
    return { user: `question ${turn}`, text: pick(2) ? `answer ${turn}` : "", calls, order };
  });
}

function buildRequest(source: Protocol, turns: Turn[], withIds: boolean, split: boolean): Json {
  const entries: unknown[] = [];
  for (const { user, text, calls, order } of turns) {
    const results = order.map((index) => calls[index]!);
    if (source === "chat") {
      entries.push({ role: "user", content: user });
      if (text || calls.length) {
        entries.push({
          role: "assistant",
          content: text || null,
          ...(calls.length
            ? {
                tool_calls: calls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.args) },
                })),
              }
            : {}),
        });
      }
      for (const call of results) {
        const content = split
          ? call.result.split(" ").map((part) => ({ type: "text", text: part }))
          : call.result;
        entries.push({ role: "tool", tool_call_id: call.id, content });
      }
    } else if (source === "responses") {
      entries.push({ role: "user", content: user });
      if (text) entries.push({ role: "assistant", content: text });
      for (const call of calls) {
        entries.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.args),
        });
      }
      for (const call of results) {
        const output = split
          ? call.result.split(" ").map((part) => ({ type: "input_text", text: part }))
          : call.result;
        entries.push({ type: "function_call_output", call_id: call.id, output });
      }
    } else if (source === "messages") {
      entries.push({ role: "user", content: user });
      const content = [
        ...(text ? [{ type: "text", text }] : []),
        ...calls.map(({ id, name, args }) => ({ type: "tool_use", id, name, input: args })),
      ];
      if (content.length) entries.push({ role: "assistant", content });
      if (results.length) {
        entries.push({
          role: "user",
          content: results.map((call) => ({
            type: "tool_result",
            tool_use_id: call.id,
            content: split
              ? call.result.split(" ").map((part) => ({ type: "text", text: part }))
              : call.result,
          })),
        });
      }
    } else {
      const identity = (call: Call) => (withIds ? { id: call.id } : {});
      entries.push({ role: "user", parts: [{ text: user }] });
      const parts = [
        ...(text ? [{ text }] : []),
        ...calls.map((call) => ({
          functionCall: { ...identity(call), name: call.name, args: call.args },
        })),
      ];
      if (parts.length) entries.push({ role: "model", parts });
      if (results.length) {
        entries.push({
          role: "user",
          parts: results.map((call) => ({
            functionResponse: {
              ...identity(call),
              name: call.name,
              response: { output: call.result },
            },
          })),
        });
      }
    }
  }
  if (source === "responses") return { input: entries };
  return source === "gemini" ? { contents: entries } : { messages: entries };
}

function expectedEvents(source: Protocol, target: Protocol, turns: Turn[], split: boolean) {
  const events: Event[] = [];
  let base = 0;
  for (const { user, text, calls, order } of turns) {
    events.push({ kind: "user", text: user });
    if (text) events.push({ kind: "assistant", text });
    calls.forEach((call, index) =>
      events.push({ kind: "call", index: base + index, name: call.name, args: call.args }),
    );
    for (const index of order) {
      const { result } = calls[index]!;
      const value =
        source === "gemini"
          ? JSON.stringify({ output: result })
          : split
            ? result.replaceAll(" ", "\n")
            : result;
      events.push({ kind: "result", index: base + index, value });
    }
    base += calls.length;
  }
  return events;
}

function readText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (!Array.isArray(value)) throw new Error(`not text content: ${JSON.stringify(value)}`);
  return value.map((part) => String((part as Json).text)).join("\n");
}

function readRequest(target: Protocol, body: Json): Event[] {
  const events: Event[] = [];
  const open = new Set<string>();
  const indexes = new Map<string, number>();
  const say = (kind: "user" | "assistant", text: string) => {
    if (kind === "user" && open.size) throw new Error("user text before every tool result");
    if (text) events.push({ kind, text });
  };
  const call = (id: unknown, name: unknown, args: unknown) => {
    if (typeof id !== "string" || !id) throw new Error("tool call without an ID");
    if (indexes.has(id)) throw new Error(`duplicate tool call ID ${id}`);
    const index = indexes.size;
    indexes.set(id, index);
    open.add(id);
    events.push({ kind: "call", index, name: String(name), args });
  };
  const result = (id: unknown, value: string) => {
    if (typeof id !== "string" || !open.delete(id)) {
      throw new Error(`tool result ${JSON.stringify(id)} does not answer an open call`);
    }
    events.push({ kind: "result", index: indexes.get(id)!, value });
  };
  if (target === "chat") {
    for (const message of body.messages as Json[]) {
      if (message.role === "tool") result(message.tool_call_id, readText(message.content));
      else {
        say(message.role as "user" | "assistant", readText(message.content));
        for (const raw of (message.tool_calls ?? []) as Json[]) {
          const fn = raw.function as Json;
          call(raw.id, fn.name, JSON.parse(String(fn.arguments)));
        }
      }
    }
  } else if (target === "responses") {
    for (const item of body.input as Json[]) {
      if (item.type === "function_call") {
        call(item.call_id, item.name, JSON.parse(String(item.arguments)));
      } else if (item.type === "function_call_output") result(item.call_id, readText(item.output));
      else say(item.role as "user" | "assistant", readText(item.content));
    }
  } else {
    const entries = (target === "messages" ? body.messages : body.contents) as Json[];
    entries.forEach((entry, index) => {
      if (index && entries[index - 1]!.role === entry.role)
        throw new Error("roles do not alternate");
      for (const part of (target === "messages" ? entry.content : entry.parts) as Json[]) {
        const fn = part.functionCall as Json | undefined;
        const response = part.functionResponse as Json | undefined;
        if (part.type === "tool_use") call(part.id, part.name, part.input);
        else if (part.type === "tool_result") result(part.tool_use_id, readText(part.content));
        else if (fn) call(fn.id, fn.name, fn.args);
        else if (response) {
          const value = (response.response as Json).result;
          if (typeof value !== "string") throw new Error(`not text: ${JSON.stringify(value)}`);
          result(response.id, value);
        } else say(entry.role === "user" ? "user" : "assistant", String(part.text));
      }
    });
  }
  if (open.size) throw new Error(`unanswered tool calls ${[...open].join(", ")}`);
  return events;
}

const routes = protocols.flatMap((source) =>
  protocols
    .filter((target) => target !== source)
    .flatMap((target) =>
      (source === "gemini" ? [true, false] : [true]).map((withIds) => ({
        source,
        target,
        withIds,
        ids: withIds ? "with call IDs" : "without call IDs",
      })),
    ),
);

test.each(routes)(
  `property: $source tool turns converted to $target keep every call, result and pairing $ids (seed ${SEED})`,
  ({ source, target, withIds }) => {
    const pick = makeRng(SEED);
    for (let round = 0; round < ROUNDS; round++) {
      const turns = randomTurns(pick, withIds);
      const split = pick(2) === 0;
      const body = buildRequest(source, turns, withIds, split);
      const encoded = encodeRequest(decodeRequest(body, source), target, "test-model");
      const label = `round ${round}: ${JSON.stringify(body)} -> ${JSON.stringify(encoded)}`;
      expect(readRequest(target, encoded), label).toEqual(
        expectedEvents(source, target, turns, split),
      );
    }
  },
);

test.each(routes)(
  `property: $source message extensions leave $target output and tool pairing intact $ids (seed ${SEED})`,
  ({ source, target, withIds }) => {
    const pick = makeRng(SEED);
    const field = source === "responses" ? "input" : source === "gemini" ? "contents" : "messages";
    const mode = { mode: "compat" } as const;
    for (let round = 0; round < ROUNDS; round++) {
      const turns = randomTurns(pick, withIds);
      const body = buildRequest(source, turns, withIds, false);
      const sampleValues = [null, false, round, "draft", [round, false], { progress: round }];
      const augmented = (body[field] as Json[]).map((entry, index) =>
        source === "responses" && entry.type && entry.type !== "message"
          ? entry
          : {
              ...entry,
              model: "historical-model",
              provider: "historical-provider",
              [`client_${round}_${index}`]: sampleValues[(round + index) % sampleValues.length],
            },
      );
      const decode = (request: Json) => decodeRequest(request, source, mode);
      const baseline = encodeRequest(decode(body), target, "test-model", mode);
      const extended = encodeRequest(
        decode({ ...body, [field]: augmented }),
        target,
        "test-model",
        mode,
      );
      expect(extended, `round ${round}`).toEqual(baseline);
      expect(readRequest(target, extended), `round ${round}`).toEqual(
        expectedEvents(source, target, turns, false),
      );
    }
  },
);

test("diagnostics cap and group arbitrary message extension paths", () => {
  const message = {
    role: "user",
    content: "hello",
    ...Object.fromEntries(Array.from({ length: 22 }, (_, index) => [`field_${index}`, index])),
    界面进度: 2,
  };
  const observed: string[] = [];
  const decoded = decodeRequest({ messages: [message, message] }, "chat", {
    mode: "compat",
    onFieldDropped(path, metricPath) {
      observed.push(metricPath ?? path);
    },
  });
  expect(decoded.droppedFields).toEqual([
    ...Array.from({ length: 16 }, (_, index) => `message.field_${index}`),
    "message.*",
  ]);
  expect(new Set(observed)).toEqual(new Set(["message.*"]));
});

test.each(["previous_response_id", "cachedContent", "conversation", "context_management"])(
  "compat cannot treat misplaced %s as client metadata",
  (field) => {
    expect(() =>
      decodeRequest(
        {
          input: [{ type: "message", role: "user", content: "hello", [field]: "reference" }],
        },
        "responses",
        { mode: "compat" },
      ),
    ).toThrow(`cannot preserve input.${field}`);
  },
);

test("property: mixed Gemini call IDs remain unique and pair with results in either order", () => {
  for (const explicitFirst of [false, true]) {
    for (const reverse of [false, true]) {
      const calls = [{ id: "gemini_call_0", name: "second" }, { name: "first" }];
      if (!explicitFirst) calls.reverse();
      const replies = reverse ? [...calls].reverse() : calls;
      const body = {
        contents: [
          { role: "model", parts: calls.map((call) => ({ functionCall: call })) },
          {
            role: "user",
            parts: replies.map((call) => ({
              functionResponse: { ...call, response: { value: call.name } },
            })),
          },
        ],
      };
      for (const target of ["chat", "messages", "responses"] as const) {
        const events = readRequest(
          target,
          encodeRequest(decodeRequest(body, "gemini"), target, "m"),
        );
        expect(events.filter((e) => e.kind === "result").map((e) => e.index)).toEqual(
          replies.map((c) => calls.indexOf(c)),
        );
      }
    }
  }
});

test("property: Chat conversion identifies content reordered across a tool call", () => {
  for (const source of ["messages", "responses"] as const) {
    const body =
      source === "messages"
        ? {
            messages: [
              {
                role: "assistant",
                content: [
                  { type: "tool_use", id: "c", name: "lookup", input: {} },
                  { type: "text", text: "after" },
                ],
              },
            ],
          }
        : {
            input: [
              { type: "function_call", call_id: "c", name: "lookup", arguments: "{}" },
              { role: "assistant", content: "after" },
            ],
          };
    const normalized = decodeRequest(body, source);
    expect(() => encodeRequest(normalized, "chat", "m")).toThrow("order");
    const droppedFields: string[] = [];
    encodeRequest(normalized, "chat", "m", { mode: "compat", droppedFields });
    expect(droppedFields).toContain("tool_calls.content_order");
  }
});

test.each([1, 2, 5])(
  "extending %i turns with a colliding explicit ID retains the encoded prefix",
  (turns) => {
    const contents = Array.from({ length: turns }, (_, i) => [
      { role: "model", parts: [{ functionCall: { name: "a" + i } }] },
      { role: "user", parts: [{ functionResponse: { name: "a" + i, response: { value: "a" } } }] },
    ]).flat();
    const convert = (value: unknown[]) =>
      encodeRequest(decodeRequest({ contents: value }, "gemini"), "chat", "m").messages as Json[];
    const prefix = convert(contents);
    const [call] = prefix[2 * (turns - 1)]!.tool_calls as { id: string }[];
    const rest = [
      { role: "model", parts: [{ functionCall: { id: call!.id, name: "b" } }] },
      {
        role: "user",
        parts: [{ functionResponse: { id: call!.id, name: "b", response: { value: "b" } } }],
      },
    ];
    const full = convert([...contents, ...rest]);
    expect(full.slice(0, prefix.length)).toEqual(prefix);
    expect(
      readRequest("chat", { messages: full })
        .filter((e) => e.kind === "result")
        .map((e) => e.index),
    ).toEqual(Array.from({ length: turns + 1 }, (_, i) => i));
  },
);

test("Gemini results cannot answer an already consumed call a second time", () => {
  const parts = [
    { functionCall: { name: "lookup", id: "first" } },
    { functionCall: { name: "lookup" } },
  ];
  const result = (id?: string) => ({
    functionResponse: { name: "lookup", id, response: { ok: true } },
  });
  const decode = (responses: unknown[]) =>
    decodeRequest(
      {
        contents: [
          { role: "model", parts },
          { role: "user", parts: responses },
        ],
      },
      "gemini",
    );
  expect(
    readRequest("chat", encodeRequest(decode([result("first"), result()]), "chat", "m")).filter(
      (e) => e.kind === "result",
    ),
  ).toHaveLength(2);
  expect(
    readRequest("chat", encodeRequest(decode([result(), result("first")]), "chat", "m"))
      .filter((e) => e.kind === "result")
      .map((e) => e.index),
  ).toEqual([1, 0]);
  expect(() => decode([result("first"), result("first")])).toThrow("tool result");
});

test.each(["chat", "messages", "responses"] as const)(
  "symptom: conversion from %s to Gemini admits calls and answers without a usable pairing ID",
  (source) => {
    const convert = (call: string | undefined, result: string | undefined) => {
      const name = "lookup";
      const body =
        source === "chat"
          ? {
              messages: [
                {
                  role: "assistant",
                  tool_calls: [{ type: "function", id: call, function: { name, arguments: "{}" } }],
                },
                { role: "tool", tool_call_id: result, name, content: "ok" },
              ],
            }
          : source === "messages"
            ? {
                messages: [
                  { role: "assistant", content: [{ type: "tool_use", name, id: call, input: {} }] },
                  {
                    role: "user",
                    content: [{ type: "tool_result", tool_use_id: result, content: "ok" }],
                  },
                ],
              }
            : {
                input: [
                  { type: "function_call", name, call_id: call, arguments: "{}" },
                  { type: "function_call_output", call_id: result, output: "ok" },
                ],
              };
      return encodeRequest(decodeRequest(body, source), "gemini", "m");
    };
    expect(convert("c1", "c1").contents).toMatchObject([
      { parts: [{ functionCall: { id: "c1", name: "lookup" } }] },
      { parts: [{ functionResponse: { id: "c1", name: "lookup" } }] },
    ]);
    for (const invalid of [undefined, "", " "]) {
      for (const [call, result] of [
        [invalid, "c1"],
        ["c1", invalid],
        [invalid, invalid],
      ]) {
        expect(() => convert(call, result), JSON.stringify({ call, result })).toThrow(
          expect.objectContaining({ status: 422, code: "conversion_loss" }),
        );
      }
    }
  },
);
