import { describe, expect, test } from "bun:test";
import {
  compileProviderBinding,
  createGeminiJsonArrayStreamTransform,
  createProviderUnaryBody,
  encodeGeminiJsonArrayStream,
  estimateRequestTokens,
  formatProtocolError,
  prepareUpstreamRequest,
  resolveOutputReservationBounds,
  validateProtocolRequest,
  type DeclarativeProvider,
} from "../../index.ts";
import { normalizeModelCapabilities } from "../../values/index.ts";
import { encodeResponse } from "../response.ts";
import { encodeSSE, SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";

const signer = { staticHeader: () => null, sign: async () => {} };

function makeProvider(
  baseDialect: DeclarativeProvider["config"]["base_dialect"],
  usageDialect: DeclarativeProvider["config"]["usage_dialect"],
  path: string,
): DeclarativeProvider {
  return {
    name: "fixture",
    version: "1.0.0",
    source: "builtin",
    plugin_id: null,
    kind: "DECLARATIVE",
    config: {
      base_dialect: baseDialect,
      usage_dialect: usageDialect,
      auth: { scheme: "none" },
      endpoints: { default: { path } },
    },
  };
}

describe("Field-trial protocol and metering regressions", () => {
  test("symptom: validateProtocolRequest accepts missing or empty required inputs across chat, responses, messages, gemini, completions, and embeddings", () => {
    const invalidCases: Array<
      [Parameters<typeof validateProtocolRequest>[0], Record<string, unknown>]
    > = [
      ["chat", { model: "m1" }],
      ["chat", { model: "m1", messages: [] }],
      ["chat", { model: "m1", messages: "hello" }],
      ["responses", { model: "m1" }],
      ["responses", { model: "m1", input: null }],
      ["responses", { model: "m1", input: "" }],
      ["responses", { model: "m1", input: [] }],
      ["responses", { model: "m1", input: {} }],
      ["responses", { model: "m1", input: { foo: 1 } }],
      ["responses", { model: "m1", input: { role: "user", content: "hi" } }],
      ["responses", { model: "m1", prompt: "" }],
      ["responses", { model: "m1", prompt: {} }],
      ["messages", { model: "m1", max_tokens: 16 }],
      ["messages", { model: "m1", max_tokens: 16, messages: [] }],
      ["messages", { model: "m1", messages: [{ role: "user", content: "hi" }] }],
      ["messages", { model: "m1", max_tokens: 0, messages: [{ role: "user", content: "hi" }] }],
      ["messages", { model: "m1", max_tokens: -5, messages: [{ role: "user", content: "hi" }] }],
      ["messages", { model: "m1", max_tokens: 1.5, messages: [{ role: "user", content: "hi" }] }],
      ["messages", { model: "m1", max_tokens: "16", messages: [{ role: "user", content: "hi" }] }],
      ["gemini", {}],
      ["gemini", { contents: [] }],
      ["completions", { model: "m1" }],
      ["completions", { model: "m1", prompt: "" }],
      ["completions", { model: "m1", prompt: [] }],
      ["embeddings", { model: "m1" }],
      ["embeddings", { model: "m1", input: "" }],
      ["embeddings", { model: "m1", input: [] }],
      ["images", { model: "m1" }],
      ["images", { model: "m1", prompt: "" }],
      ["images", { model: "m1", prompt: "   " }],
      ["videos", { model: "m1" }],
      ["videos", { model: "m1", prompt: "" }],
      ["speech", { model: "m1" }],
      ["speech", { model: "m1", input: "" }],
      ["music", { model: "m1" }],
      ["music", { model: "m1", prompt: "" }],
      ["moderations", { model: "m1" }],
      ["moderations", { model: "m1", input: "" }],
      ["moderations", { model: "m1", input: [] }],
      ["rerank", { model: "m1", documents: ["doc"] }],
      ["rerank", { model: "m1", query: "", documents: ["doc"] }],
      ["rerank", { model: "m1", query: "q" }],
      ["rerank", { model: "m1", query: "q", documents: [] }],
    ];
    for (const [op, body] of invalidCases) {
      expect(() => validateProtocolRequest(op, body), `${op}: ${JSON.stringify(body)}`).toThrow(
        expect.objectContaining({ status: 400, code: "invalid_request" }),
      );
    }

    const validCases: Array<
      [Parameters<typeof validateProtocolRequest>[0], Record<string, unknown>]
    > = [
      ["chat", { model: "m1", messages: [{ role: "user", content: "hi" }] }],
      ["responses", { model: "m1", input: "hi" }],
      ["responses", { model: "m1", input: [{ role: "user", content: "hi" }] }],
      ["responses", { model: "m1", prompt: { id: "pmpt_1" } }],
      ["responses", { model: "m1", prompt: "stored-prompt" }],
      ["messages", { model: "m1", max_tokens: 16, messages: [{ role: "user", content: "hi" }] }],
      ["gemini", { contents: [{ role: "user", parts: [{ text: "hi" }] }] }],
      ["completions", { model: "m1", prompt: "hi" }],
      ["completions", { model: "m1", prompt: ["hi"] }],
      ["embeddings", { model: "m1", input: "hi" }],
      ["embeddings", { model: "m1", input: ["hi"] }],
      ["images", { model: "m1", prompt: "a red fox" }],
      ["image_edits", { model: "m1" }],
      ["videos", { model: "m1", prompt: "ocean wave" }],
      ["speech", { model: "m1", input: "hello world" }],
      ["music", { model: "m1", prompt: "ambient synth" }],
      ["moderations", { model: "m1", input: "check text" }],
      ["moderations", { model: "m1", input: ["check text"] }],
      ["rerank", { model: "m1", query: "search", documents: ["doc a"] }],
    ];
    for (const [op, body] of validCases) {
      expect(
        () => validateProtocolRequest(op, body),
        `${op}: ${JSON.stringify(body)}`,
      ).not.toThrow();
    }
  });

  test("symptom: resolveOutputReservationBounds allows requested max output tokens exceeding model hardModelOutputLimit while clamping reservation cap", () => {
    for (const [op, body, field] of [
      ["chat", { max_tokens: 1_000_000 }, "max_tokens"],
      ["chat", { max_completion_tokens: 1_000_000 }, "max_completion_tokens"],
      ["responses", { max_output_tokens: 1_000_000 }, "max_output_tokens"],
      ["messages", { max_tokens: 1_000_000 }, "max_tokens"],
      [
        "gemini",
        { generationConfig: { maxOutputTokens: 1_000_000 } },
        "generationConfig.maxOutputTokens",
      ],
      ["completions", { max_tokens: 1_000_000 }, "max_tokens"],
    ] as const) {
      expect(() => resolveOutputReservationBounds(body, op, 1_024, 0, 16_384)).toThrow(
        expect.objectContaining({
          status: 400,
          code: "invalid_request",
          message: `Requested ${field} (1000000) exceeds model max_output_tokens (16384)`,
        }),
      );
    }

    const clampedByCap = resolveOutputReservationBounds(
      { max_tokens: 16_384 },
      "chat",
      1_024,
      0,
      32_768,
    );
    expect(clampedByCap).toEqual({ outputBound: 1_024, maxOutputBound: 1_024 });
  });

  test("symptom: prepareUpstreamRequest fails to clamp explicit outbound output limits across chat, responses, messages, gemini, and completions", async () => {
    const controller = new AbortController();
    const cases = [
      {
        provider: makeProvider("openai_chat", "openai", "/v1/chat/completions"),
        operation: "chat" as const,
        clientBody: { model: "m1", messages: [{ role: "user", content: "hi" }], max_tokens: 4000 },
        check: (parsed: Record<string, unknown>) => expect(parsed.max_tokens).toBe(120),
      },
      {
        provider: makeProvider("openai_chat", "openai", "/v1/chat/completions"),
        operation: "chat" as const,
        clientBody: {
          model: "m1",
          messages: [{ role: "user", content: "hi" }],
          max_completion_tokens: 4000,
        },
        check: (parsed: Record<string, unknown>) => expect(parsed.max_completion_tokens).toBe(120),
      },
      {
        provider: makeProvider("openai_responses", "openai", "/v1/responses"),
        operation: "responses" as const,
        clientBody: { model: "m1", input: "hi", max_output_tokens: 4000 },
        check: (parsed: Record<string, unknown>) => expect(parsed.max_output_tokens).toBe(120),
      },
      {
        provider: makeProvider("anthropic_messages", "anthropic", "/v1/messages"),
        operation: "messages" as const,
        clientBody: { model: "m1", messages: [{ role: "user", content: "hi" }], max_tokens: 4000 },
        check: (parsed: Record<string, unknown>) => expect(parsed.max_tokens).toBe(120),
      },
      {
        provider: makeProvider(
          "gemini",
          "gemini",
          "/v1beta/models/${encoded_model}:generateContent",
        ),
        operation: "gemini" as const,
        clientBody: {
          contents: [{ role: "user", parts: [{ text: "hi" }] }],
          generationConfig: { maxOutputTokens: 4000 },
        },
        check: (parsed: Record<string, unknown>) =>
          expect((parsed.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(120),
      },
      {
        provider: makeProvider("openai_chat", "openai", "/v1/completions"),
        operation: "completions" as const,
        clientBody: { model: "m1", prompt: "hi", max_tokens: 4000 },
        check: (parsed: Record<string, unknown>) => expect(parsed.max_tokens).toBe(120),
      },
    ];
    for (const c of cases) {
      const binding = compileProviderBinding(c.provider, {
        baseUrl: "https://upstream.example.test",
        upstreamModel: "m1",
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      });
      const prepared = await prepareUpstreamRequest({
        binding,
        signer,
        operation: c.operation,
        clientBody: c.clientBody,
        outputBound: 120,
        isStream: false,
        signal: controller.signal,
      });
      const parsed = JSON.parse(String(prepared.body)) as Record<string, unknown>;
      c.check(parsed);
    }
  });

  test("symptom: estimateRequestTokens underestimates tiny conversational prompts by omitting message framing overhead", () => {
    const chatTiny = estimateRequestTokens("chat", {
      messages: [{ role: "user", content: "a" }],
    });
    const chatTwo = estimateRequestTokens("chat", {
      messages: [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ],
    });
    const messagesTiny = estimateRequestTokens("messages", {
      max_tokens: 1,
      messages: [{ role: "user", content: "a" }],
    });
    const responsesTiny = estimateRequestTokens("responses", {
      input: "a",
    });
    const geminiTiny = estimateRequestTokens("gemini", {
      contents: [{ role: "user", parts: [{ text: "a" }] }],
    });
    expect(chatTiny).toBe(8);
    expect(chatTwo - chatTiny).toBe(5);
    expect(messagesTiny).toBe(8);
    expect(responsesTiny).toBe(8);
    expect(geminiTiny).toBe(8);
  });

  test("symptom: Chat passthrough unary and streaming responses omit object and created fields", async () => {
    const binding = compileProviderBinding(
      makeProvider("openai_chat", "openai", "/v1/chat/completions"),
      {
        baseUrl: "https://upstream.example.test",
        upstreamModel: "upstream-m",
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      },
    );
    const prepared = await prepareUpstreamRequest({
      binding,
      signer,
      operation: "chat",
      clientBody: { model: "logical-m", messages: [{ role: "user", content: "hi" }] },
      isStream: false,
      signal: new AbortController().signal,
    });
    const unary = createProviderUnaryBody(
      prepared,
      {
        id: "chatcmpl-1",
        model: "upstream-m",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      },
      {},
    );
    const rendered = unary.render("chat", "logical-m", unary.readUsage());
    expect(rendered.modified).toBe(true);
    expect(rendered.body.object).toBe("chat.completion");
    expect(typeof rendered.body.created).toBe("number");
    expect(rendered.body.model).toBe("logical-m");

    const translator = new StreamTranslator("chat", "chat", "openai", "logical-m", {
      includeChatUsage: true,
    });
    const frames = [
      JSON.stringify({
        id: "c1",
        model: "upstream-m",
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      }),
      JSON.stringify({
        id: "c1",
        model: "upstream-m",
        choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
      }),
      JSON.stringify({
        id: "c1",
        model: "upstream-m",
        choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }),
      "[DONE]",
    ];
    const outChunks: Uint8Array[] = [];
    for (const data of frames) {
      outChunks.push(
        ...translator.consume({ event: "message", id: "", data, wire: `data: ${data}\n\n` }).chunks,
      );
    }
    outChunks.push(...translator.finalize());
    const parsed = new SSEParser()
      .feed(Buffer.concat(outChunks), true)
      .filter((e) => e.data !== "[DONE]")
      .map((e) => JSON.parse(e.data) as Record<string, unknown>);
    expect(parsed.length).toBeGreaterThanOrEqual(3);
    const createdValues = new Set(parsed.map((item) => item.created));
    expect(createdValues.size).toBe(1);
    for (const item of parsed) {
      expect(item.object).toBe("chat.completion.chunk");
      expect(typeof item.created).toBe("number");
    }
  });

  test("symptom: Gemini stream completion omits candidates[0].content and non-SSE stream framing fails to emit valid JSON array", async () => {
    const converted = new StreamTranslator("chat", "gemini", "openai", "logical-gem");
    const convChunks = [
      ...converted.consume({
        event: "message",
        id: "",
        wire: "",
        data: JSON.stringify({
          choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }],
        }),
      }).chunks,
      ...converted.consume({ event: "message", id: "", wire: "", data: "[DONE]" }).chunks,
      ...converted.finalize(),
    ];
    const convEvents = new SSEParser().feed(Buffer.concat(convChunks), true);
    const finalConv = JSON.parse(convEvents.at(-1)!.data) as {
      candidates: Array<{ content?: { role?: string; parts?: unknown[] }; finishReason?: string }>;
    };
    expect(finalConv.candidates[0]?.finishReason).toBe("STOP");
    expect(finalConv.candidates[0]?.content).toEqual({ role: "model", parts: [] });

    const passthrough = new StreamTranslator("gemini", "gemini", "gemini", "logical-gem");
    const passChunks = [
      ...passthrough.consume({
        event: "message",
        id: "",
        wire: "",
        data: JSON.stringify({
          candidates: [{ index: 0, content: { role: "model", parts: [{ text: "hello" }] } }],
        }),
      }).chunks,
      ...passthrough.consume({
        event: "message",
        id: "",
        wire: "",
        data: JSON.stringify({
          candidates: [{ index: 0, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
        }),
      }).chunks,
      ...passthrough.finalize(),
    ];
    const jsonArrayBytes = encodeGeminiJsonArrayStream(passChunks);
    const decodedArray = JSON.parse(new TextDecoder().decode(jsonArrayBytes)) as Array<{
      candidates: Array<{ content?: { role?: string; parts?: unknown[] } }>;
    }>;
    expect(decodedArray).toHaveLength(2);
    expect(decodedArray[1]?.candidates[0]?.content).toEqual({ role: "model", parts: [] });

    const combined = Buffer.concat(passChunks);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < combined.byteLength; i += 7) {
          controller.enqueue(combined.subarray(i, Math.min(i + 7, combined.byteLength)));
        }
        controller.close();
      },
    }).pipeThrough(createGeminiJsonArrayStreamTransform());
    const streamedText = await new Response(stream).text();
    expect(JSON.parse(streamedText)).toEqual(decodedArray);

    expect(new TextDecoder().decode(encodeGeminiJsonArrayStream([]))).toBe("[]");
  });

  test("symptom: cross-protocol Anthropic message_start reports input_tokens 0 instead of estimatedInputTokens while message_delta reports final upstream usage", () => {
    const translator = new StreamTranslator("chat", "messages", "openai", "logical-claude", {
      estimatedInputTokens: 42,
    });
    const chunks = [
      ...translator.consume({
        event: "message",
        id: "",
        wire: "",
        data: JSON.stringify({
          choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }],
        }),
      }).chunks,
      ...translator.consume({
        event: "message",
        id: "",
        wire: "",
        data: JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 55, completion_tokens: 9, total_tokens: 64 },
        }),
      }).chunks,
      ...translator.consume({ event: "message", id: "", wire: "", data: "[DONE]" }).chunks,
      ...translator.finalize(),
    ];
    const events = new SSEParser().feed(Buffer.concat(chunks), true);
    const start = JSON.parse(events.find((e) => e.event === "message_start")!.data) as {
      message: { usage: { input_tokens: number } };
    };
    const delta = JSON.parse(events.find((e) => e.event === "message_delta")!.data) as {
      usage: { input_tokens: number; output_tokens: number };
    };
    expect(start.message.usage.input_tokens).toBe(42);
    expect(delta.usage.input_tokens).toBe(55);
    expect(delta.usage.output_tokens).toBe(9);
  });

  test("symptom: OpenAI Responses unary and streaming events omit error, metadata, or monotonic sequence_number", async () => {
    const encoded = encodeResponse(
      {
        id: "resp_1",
        parts: [{ type: "text", text: "ok" }],
        finish: "stop",
        usage: { input_tokens: "5", output_tokens: "2" },
      },
      "responses",
      "logical-r",
    );
    expect(encoded.error).toBeNull();
    expect(encoded.metadata).toEqual({});

    const binding = compileProviderBinding(
      makeProvider("openai_responses", "openai", "/v1/responses"),
      {
        baseUrl: "https://upstream.example.test",
        upstreamModel: "logical-r",
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      },
    );
    const prepared = await prepareUpstreamRequest({
      binding,
      signer,
      operation: "responses",
      clientBody: { model: "logical-r", input: "hi" },
      isStream: false,
      signal: new AbortController().signal,
    });
    const unary = createProviderUnaryBody(
      prepared,
      {
        id: "resp_pass",
        object: "response",
        status: "completed",
        model: "logical-r",
        output: [
          {
            id: "msg_0",
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "ok" }],
          },
        ],
      },
      {},
    );
    const rendered = unary.render("responses", "logical-r", undefined);
    expect(rendered.body.error).toBeNull();
    expect(rendered.body.metadata).toEqual({});

    const translator = new StreamTranslator("responses", "responses", "openai", "logical-r");
    const rawEvents = [
      [
        "response.created",
        { type: "response.created", response: { id: "r1", status: "in_progress", output: [] } },
      ],
      [
        "response.in_progress",
        { type: "response.in_progress", response: { id: "r1", status: "in_progress", output: [] } },
      ],
      [
        "response.output_text.delta",
        { type: "response.output_text.delta", output_index: 0, delta: "a" },
      ],
      [
        "response.completed",
        {
          type: "response.completed",
          response: {
            id: "r1",
            status: "completed",
            output: [
              {
                id: "msg_0",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "a", annotations: [] }],
              },
            ],
            usage: { input_tokens: 2, output_tokens: 1 },
          },
        },
      ],
    ] as const;
    const out: Uint8Array[] = [];
    for (const [ev, body] of rawEvents) {
      const data = JSON.stringify(body);
      out.push(
        ...translator.consume({ event: ev, id: "", data, wire: `event: ${ev}\ndata: ${data}\n\n` })
          .chunks,
      );
    }
    const parsed = new SSEParser()
      .feed(Buffer.concat(out), true)
      .map((e) => JSON.parse(e.data) as Record<string, unknown>);
    expect(parsed.map((p) => p.sequence_number)).toEqual([0, 1, 2, 3]);
    expect((parsed[0]?.response as Record<string, unknown> | undefined)?.error).toBeNull();
    expect((parsed[0]?.response as Record<string, unknown> | undefined)?.metadata).toEqual({});
    expect((parsed[3]?.response as Record<string, unknown> | undefined)?.error).toBeNull();
    expect((parsed[3]?.response as Record<string, unknown> | undefined)?.metadata).toEqual({});
  });

  test("symptom: normalizeModelCapabilities returns raw operation names instead of normalized capabilities", () => {
    expect(normalizeModelCapabilities(["chat", "responses", "messages", "gemini"])).toEqual([
      "text",
    ]);
    expect(normalizeModelCapabilities(["chat", "embeddings", "images"])).toEqual([
      "text",
      "image",
      "embedding",
    ]);
    expect(normalizeModelCapabilities(["text", "video"])).toEqual(["text", "video"]);
    expect(normalizeModelCapabilities([])).toEqual(["text"]);
    expect(normalizeModelCapabilities(null)).toEqual(["text"]);
  });

  test("symptom: encodeSSE allows raw newlines in string data and CRLF in event names", () => {
    const encoded = encodeSSE("line1\r\nline2\nline3\rline4", "custom\r\nevent\ninjected");
    const wire = new TextDecoder().decode(encoded);
    expect(wire).toBe(
      "event: customeventinjected\ndata: line1\ndata: line2\ndata: line3\ndata: line4\n\n",
    );
    const parsed = new SSEParser().feed(encoded, true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.event).toBe("customeventinjected");
    expect(parsed[0]?.data).toBe("line1\nline2\nline3\nline4");
  });

  test("symptom: formatProtocolError maps HTTP 402 to permission_error instead of insufficient_quota (OpenAI) and billing_error (Anthropic)", () => {
    expect(formatProtocolError("chat", 402, "insufficient_balance", "No balance", "req-1")).toEqual(
      {
        error: {
          type: "insufficient_quota",
          code: "insufficient_balance",
          message: "No balance",
          request_id: "req-1",
        },
      },
    );
    expect(
      formatProtocolError("responses", 402, "member_allocation_exceeded", "Exceeded", "req-2"),
    ).toEqual({
      error: {
        type: "insufficient_quota",
        code: "member_allocation_exceeded",
        message: "Exceeded",
        request_id: "req-2",
      },
    });
    expect(
      formatProtocolError("messages", 402, "insufficient_balance", "No balance", "req-3"),
    ).toEqual({
      type: "error",
      error: {
        type: "billing_error",
        code: "insufficient_balance",
        message: "No balance",
        request_id: "req-3",
      },
    });
    expect(formatProtocolError("chat", 403, "forbidden", "Denied", "req-4")).toEqual({
      error: {
        type: "permission_error",
        code: "forbidden",
        message: "Denied",
        request_id: "req-4",
      },
    });
    expect(formatProtocolError("messages", 403, "forbidden", "Denied", "req-5")).toEqual({
      type: "error",
      error: {
        type: "permission_error",
        code: "forbidden",
        message: "Denied",
        request_id: "req-5",
      },
    });
  });
});
