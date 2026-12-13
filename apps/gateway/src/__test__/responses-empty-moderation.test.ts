import { expect, test } from "bun:test";
import { SSEParser } from "@gateway/ai";
import { invokeInference } from "./proxy-response-harness.ts";

const encoder = new TextEncoder();
const notice = "审核提示🙂";
const upstreamUsage = { input_tokens: 11, output_tokens: 0 } as const;
const settledUsage = { input_tokens: "11", output_tokens: "0" };
const call = {
  id: "msg_0",
  type: "function_call",
  name: "lookup",
  call_id: "call_fixture",
  arguments: '{"n":3}',
  status: "completed",
};
const request = {
  operation: "responses",
  fields: { input: "Check" },
  stream: true,
  outputPolicy: "on_stream_end",
  transformStreamContent: (text: string) => text || notice,
  configOverrides: { streamEstimatedSettlement: false },
} as const;

function frame(type: string, body: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;
}

function terminal(status: "completed" | "incomplete", output: { id: string }[] = []) {
  return {
    id: "resp_empty",
    object: "response",
    status,
    output,
    output_text: "",
    usage: upstreamUsage,
    ...(status === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
  };
}

function records(wire: string) {
  return new SSEParser()
    .feed(encoder.encode(wire), true)
    .filter((event) => event.data)
    .map(
      (event) =>
        JSON.parse(event.data) as {
          type: string;
          sequence_number?: number;
          output_index?: number;
          content_index?: number;
          item_id?: string;
          item?: { id: string };
          part?: Record<string, unknown>;
          delta?: string;
          text?: string;
          response?: { output: { id: string }[]; output_text?: string };
        },
    );
}

function expectNotice(wire: string, status: "completed" | "incomplete", outputIndex: number) {
  const events = records(wire);
  const terminal = events.at(-1)!;
  expect(terminal.type).toBe(`response.${status}`);
  expect(
    events.filter(({ type }) => type === "response.completed" || type === "response.incomplete"),
  ).toHaveLength(1);
  const lifecycle = events.slice(-7, -1);
  expect(lifecycle.map(({ type }) => type)).toEqual([
    "response.output_item.added",
    "response.content_part.added",
    "response.output_text.delta",
    "response.output_text.done",
    "response.content_part.done",
    "response.output_item.done",
  ]);

  const [added, partAdded, delta, done, partDone, itemDone] = lifecycle;
  const id = added!.item!.id;
  expect(typeof id).toBe("string");
  expect(id.length).toBeGreaterThan(0);
  expect(id).not.toBe(call.id);
  const finalPart = { type: "output_text", text: notice, annotations: [] };
  const item = {
    id,
    type: "message",
    status: "completed",
    role: "assistant",
    content: [finalPart],
  };
  expect(lifecycle.map(({ output_index }) => output_index)).toEqual(Array(6).fill(outputIndex));
  expect(added!.item).toMatchObject({
    id,
    type: "message",
    status: "in_progress",
    role: "assistant",
    content: [],
  });
  expect([partAdded, delta, done, partDone]).toEqual([
    expect.objectContaining({ item_id: id, content_index: 0, part: { ...finalPart, text: "" } }),
    expect.objectContaining({ item_id: id, content_index: 0, delta: notice }),
    expect.objectContaining({ item_id: id, content_index: 0, text: notice }),
    expect.objectContaining({ item_id: id, content_index: 0, part: finalPart }),
  ]);
  expect(itemDone!.item).toEqual(item);
  expect(terminal.response?.output).toHaveLength(outputIndex + 1);
  expect(terminal.response?.output[outputIndex]).toEqual(item);
  return { events, terminal, item };
}

test.each([
  ["completed", false],
  ["completed", true],
  ["incomplete", false],
  ["incomplete", true],
] as const)(
  "property: native Responses %s keeps one approved notice item and its exact usage (tool=%s)",
  async (status, tool) => {
    const output = tool ? [call] : [];
    const start = frame("response.created", {
      sequence_number: 30,
      response: { ...terminal(status), status: "in_progress" },
    });
    const toolFrames = tool
      ? frame("response.output_item.added", {
          sequence_number: 31,
          output_index: 0,
          item: { ...call, arguments: "", status: "in_progress" },
        }) +
        frame("response.output_item.done", { sequence_number: 32, output_index: 0, item: call })
      : "";
    const usage = tool ? { input_tokens: 11, output_tokens: 5 } : upstreamUsage;
    const snapshot = { ...terminal(status, output), usage };
    const wire =
      start +
      toolFrames +
      frame(`response.${status}`, {
        sequence_number: tool ? 33 : 31,
        response: snapshot,
      });
    const bytes = encoder.encode(wire);
    for (const fast of [false, true]) {
      const result = await invokeInference(wire, {
        ...request,
        fast,
        ...(!fast ? { streamChunks: [bytes.subarray(0, 13), bytes.subarray(13)] } : {}),
      });
      expect(result.status).toBe(200);
      expect(result.finalized, result.wire).toEqual([tool ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages).toEqual(
        tool ? [{ input_tokens: "11", output_tokens: "5" }] : [],
      );
      if (!tool)
        expect(result.deliveryReviews).toMatchObject([
          { reason: "NO_OUTPUT", measured: { usage: settledUsage } },
        ]);
      const { events, terminal, item } = expectNotice(result.wire, status, output.length);
      expect(terminal.response).toEqual({
        ...snapshot,
        output: [...output, item],
        output_text: notice,
      });
      expect(events.find(({ type }) => type === "response.created")?.response?.output).toEqual([]);
      expect(events.map(({ sequence_number }) => sequence_number)).toEqual(
        Array.from({ length: events.length }, (_, index) => 30 + index),
      );
      if (tool) expect(events.at(-8)?.item).toEqual(call);
    }
  },
);

test.each(["completed", "incomplete"] as const)(
  "property: translated %s Responses emits its creation before the approved notice and preserves usage",
  async (status) => {
    const wire =
      frame("message_start", {
        message: {
          id: "msg_upstream",
          role: "assistant",
          model: "test-chat",
          content: [],
          usage: upstreamUsage,
        },
      }) +
      frame("message_delta", {
        delta: { stop_reason: status === "incomplete" ? "max_tokens" : "end_turn" },
        usage: { output_tokens: 0 },
      }) +
      frame("message_stop", {});
    const result = await invokeInference(wire, { ...request, upstreamKind: "anthropic" });
    expect(result.status).toBe(200);
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
    expect(result.deliveryReviews).toMatchObject([
      { reason: "NO_OUTPUT", measured: { usage: settledUsage } },
    ]);
    const { events, terminal } = expectNotice(result.wire, status, 0);
    expect(events[0]?.type).toBe("response.created");
    expect(terminal.response?.output_text).toBeUndefined();
    expect(events.map(({ sequence_number }) => sequence_number)).toEqual(
      Array.from({ length: events.length }, (_, index) => index),
    );
  },
);

test.each([
  "valid",
  "missing usage",
  "missing terminal",
  "duplicate terminal",
  "malformed output",
  "exhausted sequence",
  "event after terminal",
  "settlement failure",
] as const)(
  "property: a WASM provider emits an approved notice only with a usable terminal and billing evidence (%s)",
  async (evidence) => {
    const wire = 'data: {"provider_done":true}\n\n';
    const ended = {
      type: "response.completed",
      response: {
        ...terminal("completed", [call]),
        ...(evidence === "malformed output" ? { output: { id: "malformed_fixture" } } : {}),
      },
      ...(evidence === "exhausted sequence" ? { sequence_number: Number.MAX_SAFE_INTEGER } : {}),
    };
    const chunks = evidence === "missing terminal" ? [] : [ended];
    if (evidence === "duplicate terminal") chunks.push(ended);
    if (evidence === "event after terminal") {
      chunks.push({ ...ended, type: "response.output_item.added" });
    }
    const toolUsage = { input_tokens: "11", output_tokens: "5" };
    const result = await invokeInference(wire, {
      ...request,
      failSettlement: evidence === "settlement failure",
      wasmStreamEvent: () => ({
        done: true,
        ...(evidence === "missing usage" ? {} : { usage: toolUsage }),
        chunks,
      }),
    });
    if (evidence === "valid") {
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([toolUsage]);
      const { events, terminal } = expectNotice(result.wire, "completed", 1);
      expect(terminal.response?.output[0]).toEqual(call);
      expect(terminal.response?.output_text).toBe(notice);
      expect(events.every(({ sequence_number }) => sequence_number === undefined)).toBe(true);
    } else {
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
      expect(result.wire).not.toContain(notice);
      expect(result.wire).not.toContain("response.completed");
      const code = {
        "missing usage": "invalid_upstream_usage",
        "missing terminal": "stream_truncated",
        "duplicate terminal": "unexpected_trailing_event",
        "malformed output": "invalid_upstream",
        "exhausted sequence": "invalid_upstream",
        "event after terminal": "unexpected_trailing_event",
        "settlement failure": "ledger_commit_failed",
      }[evidence];
      expect(result.wire).toContain(`"code":"${code}"`);
    }
  },
);

test("an empty moderation result preserves an empty Responses terminal", async () => {
  const wire = frame("response.completed", { response: terminal("completed") });
  const result = await invokeInference(wire, {
    ...request,
    transformStreamContent: (text) => text,
  });
  expect(result.finalized).toEqual(["UNKNOWN"]);
  expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
  expect(records(result.wire)).toEqual([
    { type: "response.completed", response: terminal("completed") },
  ]);
});

test("property: Responses notice sequences accept exact equivalents and reject rounded fractions", async () => {
  for (const literal of ["1e1", "10.0000000000000001"]) {
    const wire = frame("response.completed", {
      sequence_number: 10,
      response: terminal("completed"),
    }).replace('"sequence_number":10', `"sequence_number":${literal}`);
    const result = await invokeInference(wire, request);
    if (literal === "1e1") {
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
      const { events } = expectNotice(result.wire, "completed", 0);
      expect(events.map(({ sequence_number }) => sequence_number)).toEqual([
        10, 11, 12, 13, 14, 15, 16,
      ]);
    } else {
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.wire).toContain("invalid_upstream");
      expect(result.wire).not.toContain(notice);
    }
  }
});
