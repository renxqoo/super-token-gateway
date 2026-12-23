import { describe, expect, spyOn, test } from "bun:test";
import {
  hasExactLiterals,
  numberLiteral,
  parseClientJson,
  parseProviderJson,
  stringifyExact,
} from "../json.ts";
import { isPlainChatMessage } from "../plaintext.ts";
import { SSEParser } from "../sse.ts";
import { encodeSameProtocolEvent } from "../stream-passthrough.ts";
import { createProviderStream } from "../../provider/stream.ts";
import { mergeAdapterOverrides } from "../../provider/declarative.ts";
import type { DeclarativeProviderConfig } from "../../provider/config.ts";

const passthroughConfig: DeclarativeProviderConfig = {
  base_dialect: "passthrough",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
};

describe("AI-1 exact JSON fast path vs reviver path", () => {
  test("skips JS reviver for common LLM request floats and safe integers", () => {
    const parseSpy = spyOn(JSON, "parse");
    try {
      const payload =
        '{"model":"m1","temperature":0.7,"top_p":0.9,"max_tokens":42,"presence_penalty":-0.5,"seed":1734912345678,"nested":[0.01,1.2,2.5,0]}';
      const clientParsed = parseClientJson(payload) as Record<string, unknown>;
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(parseSpy.mock.calls[0]?.[1]).toBeUndefined();
      expect(hasExactLiterals(clientParsed)).toBe(false);
      expect(clientParsed).toMatchObject({
        temperature: 0.7,
        top_p: 0.9,
        max_tokens: 42,
        presence_penalty: -0.5,
        seed: 1734912345678,
      });

      parseSpy.mockClear();
      const providerParsed = parseProviderJson(payload) as Record<string, unknown>;
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(parseSpy.mock.calls[0]?.[1]).toBeUndefined();
      expect(hasExactLiterals(providerParsed)).toBe(false);
      expect(stringifyExact(providerParsed)).toBe(payload);
    } finally {
      parseSpy.mockRestore();
    }
  });

  test("preserves exact literals and triggers reviver for lossy, formatted, unsafe, and signed-zero numbers", () => {
    const parseSpy = spyOn(JSON, "parse");
    try {
      for (const sample of [
        '{"v":1.00}',
        '{"v":9007199254740993}',
        '{"v":-0}',
        '{"v":1e5}',
        '{"v":0.10}',
        '{"v":0.1234567890123456789}',
        '{"v":1e-09}',
      ]) {
        parseSpy.mockClear();
        parseClientJson(sample);
        expect(parseSpy, sample).toHaveBeenCalledTimes(1);
        expect(typeof parseSpy.mock.calls[0]?.[1], sample).toBe("function");
      }

      const big = parseClientJson('{"id":9007199254740993,"prec":0.1234567890123456789}') as Record<
        string,
        unknown
      >;
      expect(hasExactLiterals(big)).toBe(true);
      expect(numberLiteral(big, "id")).toBe("9007199254740993");
      expect(numberLiteral(big, "prec")).toBe("0.1234567890123456789");
      expect(stringifyExact(big)).toBe('{"id":9007199254740993,"prec":0.1234567890123456789}');

      const sci = parseClientJson('{"eps":1e-9}') as Record<string, unknown>;
      expect(sci.eps).toBe(1e-9);
      expect(stringifyExact(sci)).toBe('{"eps":1e-9}');

      const negZero = parseClientJson('{"z":-0}') as Record<string, unknown>;
      expect(Object.is(negZero.z, -0)).toBe(true);

      const trailing = parseClientJson('{"x":1.00}') as Record<string, unknown>;
      expect(trailing.x).toBe(1);

      parseSpy.mockClear();
      const providerBigExp = parseProviderJson('{"tokens":1e+21}') as Record<string, unknown>;
      expect(typeof parseSpy.mock.calls[0]?.[1]).toBe("function");
      expect(hasExactLiterals(providerBigExp)).toBe(true);
      expect(numberLiteral(providerBigExp, "tokens")).toBe("1e+21");
    } finally {
      parseSpy.mockRestore();
    }
  });
});

describe("AI-2 zero-copy multi-line SSE passthrough and fast helpers", () => {
  test("preserves zero-copy wireBytes for Messages and Responses named SSE events and reuses them verbatim", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const messagesRaw =
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n';
    const responsesRaw =
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","output_index":0,"delta":"world"}\n\n';

    const messagesChunk = encoder.encode(messagesRaw);
    const messagesEvents = new SSEParser().feed(messagesChunk, true);
    expect(messagesEvents).toHaveLength(1);
    const msgEv = messagesEvents[0]!;
    expect(msgEv.event).toBe("content_block_delta");
    expect(msgEv.wireBytes).toBeInstanceOf(Uint8Array);
    expect(decoder.decode(msgEv.wireBytes)).toBe(messagesRaw);
    const msgOut = encodeSameProtocolEvent(
      "messages",
      "m1",
      false,
      msgEv,
      JSON.parse(msgEv.data) as Record<string, unknown>,
    );
    expect(msgOut).toBe(msgEv.wireBytes);

    const responsesChunk = encoder.encode(responsesRaw);
    const responsesEvents = new SSEParser().feed(responsesChunk, true);
    expect(responsesEvents).toHaveLength(1);
    const respEv = responsesEvents[0]!;
    expect(respEv.event).toBe("response.output_text.delta");
    expect(respEv.wireBytes).toBeInstanceOf(Uint8Array);
    expect(decoder.decode(respEv.wireBytes)).toBe(responsesRaw);
    const respOut = encodeSameProtocolEvent(
      "responses",
      "m1",
      false,
      respEv,
      JSON.parse(respEv.data) as Record<string, unknown>,
    );
    expect(respOut).toBe(respEv.wireBytes);
  });

  test("falls back to canonical encoding when wire contains comments, ids, CRLF, or rewritten model", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const commented = new SSEParser().feed(
      encoder.encode(
        'event: content_block_delta\n: hidden\ndata: {"type":"content_block_delta"}\n\n',
      ),
      true,
    )[0]!;
    expect(commented.wireBytes).toBeInstanceOf(Uint8Array);
    const cleaned = encodeSameProtocolEvent(
      "messages",
      "m1",
      false,
      commented,
      JSON.parse(commented.data) as Record<string, unknown>,
    )!;
    expect(decoder.decode(cleaned)).toBe(
      'event: content_block_delta\ndata: {"type":"content_block_delta"}\n\n',
    );

    const withId = new SSEParser().feed(
      encoder.encode('event: response.output_text.delta\ndata: {"delta":"a"}\nid: 99\n\n'),
      true,
    )[0]!;
    const cleanedId = encodeSameProtocolEvent(
      "responses",
      "m1",
      false,
      withId,
      JSON.parse(withId.data) as Record<string, unknown>,
    )!;
    expect(decoder.decode(cleanedId)).toBe(
      'event: response.output_text.delta\ndata: {"delta":"a"}\n\n',
    );

    const crlf = new SSEParser().feed(
      encoder.encode('event: content_block_delta\r\ndata: {"delta":"a"}\r\n\r\n'),
      true,
    )[0]!;
    expect(crlf.wireBytes).toBeUndefined();
    const cleanedCrlf = encodeSameProtocolEvent(
      "messages",
      "m1",
      false,
      crlf,
      JSON.parse(crlf.data) as Record<string, unknown>,
    )!;
    expect(decoder.decode(cleanedCrlf)).toBe('event: content_block_delta\ndata: {"delta":"a"}\n\n');

    const emptyEvent = new SSEParser().feed(
      encoder.encode('event:\ndata: {"delta":"a"}\n\n'),
      true,
    )[0]!;
    const cleanedEmpty = encodeSameProtocolEvent(
      "messages",
      "m1",
      false,
      emptyEvent,
      JSON.parse(emptyEvent.data) as Record<string, unknown>,
    )!;
    expect(decoder.decode(cleanedEmpty)).toBe('data: {"delta":"a"}\n\n');
  });

  test("isPlainChatMessage validates own properties without allocating", () => {
    expect(isPlainChatMessage({})).toBe(true);
    expect(isPlainChatMessage({ role: "assistant", content: "hi", refusal: null })).toBe(true);
    expect(isPlainChatMessage({ content: null })).toBe(true);
    expect(isPlainChatMessage({ role: "user", content: "hi" })).toBe(false);
    expect(isPlainChatMessage({ content: [{ type: "text", text: "hi" }] })).toBe(false);
    expect(isPlainChatMessage({ refusal: "blocked" })).toBe(false);
    expect(isPlainChatMessage({ tool_calls: [] })).toBe(false);

    const proto = { extra: "ignored" };
    const inherited = Object.assign(Object.create(proto) as Record<string, unknown>, {
      role: "assistant",
      content: "ok",
    });
    expect(isPlainChatMessage(inherited)).toBe(true);

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.role = "assistant";
    nullProto.content = "ok";
    expect(isPlainChatMessage(nullProto)).toBe(true);
    nullProto.extra = 1;
    expect(isPlainChatMessage(nullProto)).toBe(false);
  });

  test("createProviderStream parses each SSE JSON frame at most once with or without observeResponse", () => {
    const parseSpy = spyOn(JSON, "parse");
    try {
      const overrides = mergeAdapterOverrides(passthroughConfig, {});
      const data = JSON.stringify({
        id: "chatcmpl-1",
        choices: [{ index: 0, delta: { content: "hi" } }],
      });
      const event = { event: "message", id: "", data, wire: `data: ${data}\n\n` };

      const withoutObserve = createProviderStream({
        source: "chat",
        target: "chat",
        usageDialect: "openai",
        model: "m1",
        overrides,
        upstreamStatus: 200,
        includeChatUsage: false,
      });
      parseSpy.mockClear();
      withoutObserve.consume(event, false);
      expect(parseSpy).toHaveBeenCalledTimes(1);

      const observedIds: unknown[] = [];
      const withObserve = createProviderStream({
        source: "chat",
        target: "chat",
        usageDialect: "openai",
        model: "m1",
        overrides,
        upstreamStatus: 200,
        includeChatUsage: false,
        observeResponse: (body) => {
          observedIds.push(body?.id);
        },
      });
      parseSpy.mockClear();
      withObserve.consume(event, false);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(observedIds).toEqual(["chatcmpl-1"]);
    } finally {
      parseSpy.mockRestore();
    }
  });
});
