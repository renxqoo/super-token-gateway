import { expect, test } from "bun:test";
import { invokeInference } from "./proxy-response-harness.ts";
import {
  chat,
  chatStream,
  completion,
  sourceFrames,
  options,
  passthrough,
  start,
  textBlock,
  messageEnd,
} from "./conversation-moderation-fixture.ts";

test.each(["chat", "completions"] as const)(
  "property: %s raw cumulative output cannot fall before settlement",
  async (operation) => {
    for (const count of [2, 8, 12]) {
      const make = (final: boolean) =>
        operation === "chat"
          ? chat(final ? {} : { content: "test" }, final ? "stop" : null)
          : completion(final ? "" : "test", { finish_reason: final ? "stop" : null });
      const wire = sourceFrames(
        [
          { ...make(false), usage: { prompt_tokens: 11, completion_tokens: 8 } },
          { ...make(true), usage: { prompt_tokens: 11, completion_tokens: count } },
        ],
        true,
      );
      const result = await invokeInference(wire, {
        ...options,
        operation,
        ...(operation === "chat" ? { upstreamConfig: passthrough } : { fields: { prompt: "hi" } }),
      });
      expect(result.finalized, result.wire).toEqual([count < 8 ? "UNKNOWN" : "SETTLED"]);
      if (count < 8) expect(result.wire).toContain("usage_alias_conflict");
      else expect(result.settledUsages[0]?.output_tokens).toBe(String(count));
    }
  },
);

test.each([false, true])(
  "property: passthrough Chat releases its stop frame only after settlement (failure=%s)",
  async (failSettlement) => {
    const result = await invokeInference(chatStream({ content: "prefix" }), {
      ...options,
      upstreamConfig: passthrough,
      failSettlement,
    });
    expect(result.wire).toContain("prefix");
    expect(result.finalized).toEqual([failSettlement ? "UNKNOWN" : "SETTLED"]);
    expect(result.wire.includes('"finish_reason":"stop"')).toBe(!failSettlement);
    expect(result.wire.includes("[DONE]")).toBe(!failSettlement);
  },
);

test.each(["event", "type"] as const)(
  "property: passthrough Responses fails on response.failed in the %s before a later completion",
  async (source) => {
    const data = JSON.stringify({
      type: source === "type" ? "response.failed" : "vendor_event",
      response: { error: { message: "private diagnostics" } },
    });
    const wire =
      (source === "event" ? "event: response.failed\n" : "") +
      "data: " +
      data +
      "\n\n" +
      sourceFrames([
        {
          type: "response.completed",
          response: { status: "completed", usage: { input_tokens: 3, output_tokens: 7 } },
        },
      ]);
    const result = await invokeInference(wire, {
      ...options,
      operation: "responses",
      fields: { input: "hi" },
      upstreamConfig: { ...passthrough, media_stream_terminal: { event: "response.completed" } },
    });
    expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
    expect(result.wire).not.toContain("private diagnostics");
    expect(result.wire).not.toContain("response.completed");
  },
);

const rate = { numerator: "1", denominator: "1" };
test.each([false, true])(
  "property: nonzero cache writes substantiate zero uncached Messages input (buffered=%s)",
  async (fast) => {
    for (const count of [1, 6, 13]) {
      const usage = {
        input_tokens: 0,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: count,
      };
      const result = await invokeInference(
        sourceFrames([
          { ...start, message: { ...start.message, usage } },
          ...textBlock(0, "hi"),
          ...messageEnd,
        ]),
        {
          ...options,
          fast,
          operation: "messages",
          customerRates: { input_tokens: rate, cache_write_tokens: rate, output_tokens: rate },
          supplierRates: { input_tokens: rate, cache_write_tokens: rate, output_tokens: rate },
        },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages[0]).toMatchObject({
        input_tokens: "0",
        cache_write_tokens: String(count),
        output_tokens: "8",
      });
    }
  },
);

test.each(["root", "message"] as const)(
  "property: passthrough Messages settles input reported at the %s of the start frame",
  async (placement) => {
    const { usage, ...message } = start.message;
    const initial = placement === "root" ? { ...start, message, usage } : start;
    const result = await invokeInference(
      sourceFrames([initial, ...textBlock(0, "hi"), ...messageEnd]),
      {
        ...options,
        operation: "messages",
        upstreamConfig: {
          ...passthrough,
          usage_dialect: "anthropic",
          media_stream_terminal: { event: "message_stop" },
        },
      },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages[0]).toMatchObject({ input_tokens: "11", output_tokens: "8" });
  },
);

test.each([false, true])(
  "property: a Messages start frame cannot finalize output usage even with a metering alias (alias=%s)",
  async (alias) => {
    const result = await invokeInference(
      sourceFrames([
        start,
        ...textBlock(0, "hi"),
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
        { type: "message_stop" },
      ]),
      {
        ...options,
        operation: "messages",
        upstreamConfig: {
          ...passthrough,
          usage_dialect: "anthropic",
          media_stream_terminal: { event: "message_stop" },
          usage_aliases: alias
            ? [{ target: "output_tokens", source_path: "message.usage.output_tokens" }]
            : [],
        },
      },
    );
    expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
    expect(result.wire).toContain("invalid_upstream_usage");
    expect(result.wire).not.toContain("event: message_stop");
  },
);

test("a configured Responses client error retains its circuit classification on a failed event", async () => {
  const result = await invokeInference(
    sourceFrames([
      { type: "response.output_text.delta", delta: "prefix" },
      { type: "response.failed", response: { error: { code: "bad_input" } } },
    ]),
    {
      ...options,
      operation: "responses",
      fields: { input: "hi" },
      circuitFailures: 1,
      upstreamConfig: {
        ...passthrough,
        error_rules: [
          { path: "response.error.code", equals: "bad_input", retry_kind: "client_error" },
        ],
      },
    },
  );
  expect(result.wire).toContain("upstream_stream_error");
  expect(result.channelAvailable).toBe(true);
  expect(result.finalized).toEqual(["UNKNOWN"]);
});

test.each([false, true])(
  "property: revoking the only cache evidence requires a fresh zero input for WASM (explicit=%s)",
  async (explicit) => {
    const body = sourceFrames([
      { chunks: [chat({ content: "text" })], usage: { input_tokens: 0, cache_write_tokens: 6 } },
      {
        done: true,
        usage: {
          cache_write_tokens: 0,
          output_tokens: 4,
          ...(explicit ? { input_tokens: 0 } : {}),
        },
      },
    ]);
    const result = await invokeInference(body, { ...options, wasmStreamEvent: JSON.parse });
    expect(result.finalized, result.wire).toEqual([explicit ? "SETTLED" : "UNKNOWN"]);
  },
);
