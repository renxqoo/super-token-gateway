import { describe, expect, test } from "bun:test";
import type { Protocol, UsageDialect } from "@gateway/kernel";
import {
  decodeRequest,
  decodeResponse,
  encodeRequest,
  encodeResponse,
  formatProtocolSseError,
  publicUsage,
  SSEParser,
  StreamTranslator,
} from "../index.ts";

const PROTOCOLS: readonly Protocol[] = ["chat", "responses", "messages", "gemini"];

function dialectOf(protocol: Protocol): UsageDialect {
  if (protocol === "messages") return "anthropic";
  if (protocol === "gemini") return "gemini";
  return "openai";
}

function parseSseWire(chunks: Uint8Array[]) {
  const parser = new SSEParser();
  const raw = Buffer.concat(chunks);
  return parser.feed(raw);
}

function sampleRequest(protocol: Protocol): Record<string, unknown> {
  if (protocol === "chat") {
    return {
      model: "m1",
      stream: false,
      temperature: 0.3,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "What is the weather in Tokyo?" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Lookup weather",
            parameters: {
              type: "object",
              properties: { city: { type: "string" } },
              required: ["city"],
            },
          },
        },
      ],
    };
  }
  if (protocol === "responses") {
    return {
      model: "m1",
      stream: false,
      temperature: 0.3,
      instructions: "Be brief.",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "What is the weather in Tokyo?" }],
        },
      ],
      tools: [
        {
          type: "function",
          name: "get_weather",
          description: "Lookup weather",
          parameters: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      ],
    };
  }
  if (protocol === "messages") {
    return {
      model: "m1",
      max_tokens: 256,
      stream: false,
      temperature: 0.3,
      system: "Be brief.",
      messages: [
        { role: "user", content: [{ type: "text", text: "What is the weather in Tokyo?" }] },
      ],
      tools: [
        {
          name: "get_weather",
          description: "Lookup weather",
          input_schema: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
      ],
    };
  }
  return {
    systemInstruction: { parts: [{ text: "Be brief." }] },
    contents: [{ role: "user", parts: [{ text: "What is the weather in Tokyo?" }] }],
    generationConfig: { temperature: 0.3 },
    tools: [
      {
        functionDeclarations: [
          {
            name: "get_weather",
            description: "Lookup weather",
            parameters: {
              type: "OBJECT",
              properties: { city: { type: "STRING" } },
              required: ["city"],
            },
          },
        ],
      },
    ],
  };
}

function sampleUnaryResponse(protocol: Protocol): Record<string, unknown> {
  if (protocol === "chat") {
    return {
      id: "chatcmpl_1",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Sunny 22C" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
    };
  }
  if (protocol === "responses") {
    return {
      id: "resp_1",
      object: "response",
      status: "completed",
      output: [
        {
          id: "msg_0",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Sunny 22C", annotations: [] }],
        },
      ],
      usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
    };
  }
  if (protocol === "messages") {
    return {
      id: "msg_1",
      type: "message",
      role: "assistant",
      content: [{ type: "text", text: "Sunny 22C" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 12, output_tokens: 5 },
    };
  }
  return {
    candidates: [
      {
        index: 0,
        content: { role: "model", parts: [{ text: "Sunny 22C" }] },
        finishReason: "STOP",
      },
    ],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 },
  };
}

function sampleStreamFrames(protocol: Protocol): Array<{ event: string; data: string }> {
  if (protocol === "chat") {
    return [
      {
        event: "message",
        data: JSON.stringify({
          id: "c1",
          choices: [
            { index: 0, delta: { role: "assistant", content: "Sunny " }, finish_reason: null },
          ],
        }),
      },
      {
        event: "message",
        data: JSON.stringify({
          id: "c1",
          choices: [{ index: 0, delta: { content: "22C" }, finish_reason: "stop" }],
        }),
      },
      {
        event: "message",
        data: JSON.stringify({
          id: "c1",
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
        }),
      },
      { event: "message", data: "[DONE]" },
    ];
  }
  if (protocol === "responses") {
    return [
      {
        event: "response.created",
        data: JSON.stringify({
          type: "response.created",
          response: { id: "r1", status: "in_progress", output: [] },
        }),
      },
      {
        event: "response.output_text.delta",
        data: JSON.stringify({
          type: "response.output_text.delta",
          output_index: 0,
          content_index: 0,
          delta: "Sunny 22C",
        }),
      },
      {
        event: "response.completed",
        data: JSON.stringify({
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
                content: [{ type: "output_text", text: "Sunny 22C", annotations: [] }],
              },
            ],
            usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
          },
        }),
      },
    ];
  }
  if (protocol === "messages") {
    return [
      {
        event: "message_start",
        data: JSON.stringify({
          type: "message_start",
          message: {
            id: "m1",
            type: "message",
            role: "assistant",
            content: [],
            usage: { input_tokens: 12, output_tokens: 0 },
          },
        }),
      },
      {
        event: "content_block_start",
        data: JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        }),
      },
      {
        event: "content_block_delta",
        data: JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Sunny 22C" },
        }),
      },
      {
        event: "content_block_stop",
        data: JSON.stringify({ type: "content_block_stop", index: 0 }),
      },
      {
        event: "message_delta",
        data: JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: 5 },
        }),
      },
      {
        event: "message_stop",
        data: JSON.stringify({ type: "message_stop" }),
      },
    ];
  }
  return [
    {
      event: "message",
      data: JSON.stringify({
        candidates: [
          {
            index: 0,
            content: { role: "model", parts: [{ text: "Sunny 22C" }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5, totalTokenCount: 17 },
      }),
    },
  ];
}

describe("4x4 protocol conversion matrix", () => {
  for (const ingress of PROTOCOLS) {
    for (const upstream of PROTOCOLS) {
      test(`${ingress} -> ${upstream} converts request, unary response, and SSE stream cleanly`, () => {
        const decodedReq = decodeRequest(sampleRequest(ingress), ingress);
        const encodedReq = encodeRequest(decodedReq, upstream, "upstream-model");
        expect(encodedReq).toBeDefined();

        const decodedResp = decodeResponse(
          sampleUnaryResponse(upstream),
          upstream,
          dialectOf(upstream),
        );
        const encodedResp = encodeResponse(decodedResp, ingress, "client-model");
        expect(JSON.stringify(encodedResp)).toContain("Sunny 22C");

        const translator = new StreamTranslator(
          upstream,
          ingress,
          dialectOf(upstream),
          "client-model",
          {
            includeChatUsage: true,
          },
        );
        const chunks: Uint8Array[] = [];
        for (const frame of sampleStreamFrames(upstream)) {
          const wire = `event: ${frame.event}\ndata: ${frame.data}\n\n`;
          chunks.push(
            ...translator.consume({ event: frame.event, id: "", data: frame.data, wire }).chunks,
          );
        }
        chunks.push(...translator.finalize());
        const outWire = Buffer.concat(chunks).toString("utf8");
        expect(outWire).toContain("Sunny");
        expect(outWire).toContain("22C");
      });
    }
  }
});

describe("Stage 1A protocol bug regressions", () => {
  test("symptom: publicUsage(gemini) throws negative subtraction when reasoning_tokens is present without output_tokens", () => {
    const out = publicUsage({ input_tokens: "10", reasoning_tokens: "8" }, "gemini");
    expect(out).toEqual({
      promptTokenCount: 10,
      candidatesTokenCount: 0,
      thoughtsTokenCount: 8,
      cachedContentTokenCount: 0,
      totalTokenCount: 18,
    });
  });

  test("symptom: cross-protocol streaming to messages emits empty usage object without integer token counts or stop_sequence", () => {
    const translator = new StreamTranslator("chat", "messages", "openai", "claude-m1");
    const chunks: Uint8Array[] = [];
    for (const frame of sampleStreamFrames("chat")) {
      chunks.push(
        ...translator.consume({
          event: "message",
          id: "",
          data: frame.data,
          wire: `data: ${frame.data}\n\n`,
        }).chunks,
      );
    }
    chunks.push(...translator.finalize());
    const events = parseSseWire(chunks);
    const start = JSON.parse(events.find((e) => e.event === "message_start")!.data);
    expect(start.message.stop_sequence).toBeNull();
    expect(start.message.usage).toMatchObject({ input_tokens: 0, output_tokens: 0 });
    const delta = JSON.parse(events.find((e) => e.event === "message_delta")!.data);
    expect(delta.usage.output_tokens).toBe(5);
  });

  test("symptom: cross-protocol decoding and streaming crashes on Anthropic redacted_thinking and citations_delta", () => {
    const decoded = decodeResponse(
      {
        id: "msg_r",
        type: "message",
        role: "assistant",
        content: [
          { type: "redacted_thinking", data: "opaque_blob" },
          { type: "text", text: "Answer" },
        ],
        stop_reason: "pause_turn",
        usage: { input_tokens: 5, output_tokens: 3 },
      },
      "messages",
      "anthropic",
    );
    expect(decoded.finish).toBe("stop");
    expect(decoded.parts).toEqual([{ type: "text", text: "Answer" }]);

    const translator = new StreamTranslator("messages", "chat", "anthropic", "m1");
    const frames = [
      {
        type: "message_start",
        message: { id: "m1", usage: { input_tokens: 5, output_tokens: 0 } },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "redacted_thinking", data: "xyz" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "citations_delta", citation: { type: "char_location" } },
      },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Answer" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "pause_turn" }, usage: { output_tokens: 3 } },
      { type: "message_stop" },
    ];
    const chunks: Uint8Array[] = [];
    for (const f of frames) {
      const data = JSON.stringify(f);
      chunks.push(
        ...translator.consume({
          event: f.type,
          id: "",
          data,
          wire: `event: ${f.type}\ndata: ${data}\n\n`,
        }).chunks,
      );
    }
    chunks.push(...translator.finalize());
    expect(Buffer.concat(chunks).toString("utf8")).toContain("Answer");
  });

  test("symptom: cross-protocol Gemini response crashes on thoughtSignature-only parts and OTHER finishReason", () => {
    const decoded = decodeResponse(
      {
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [{ thoughtSignature: "sig_abc" }, { text: "Done" }],
            },
            finishReason: "OTHER",
          },
        ],
        usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
      },
      "gemini",
      "gemini",
    );
    expect(decoded.finish).toBe("stop");
    expect(decoded.parts).toEqual([{ type: "text", text: "Done" }]);
  });

  test("symptom: Gemini streaming deduplicates repeated ID-less functionCall snapshots while preserving distinct anonymous calls", () => {
    const translator = new StreamTranslator("gemini", "chat", "gemini", "m1");
    const duplicate = JSON.stringify({
      candidates: [
        {
          index: 0,
          content: {
            role: "model",
            parts: [{ functionCall: { name: "lookup", args: { q: "a" } } }],
          },
        },
      ],
    });
    const secondCall = JSON.stringify({
      candidates: [
        {
          index: 0,
          content: {
            role: "model",
            parts: [{ functionCall: { name: "lookup", args: { q: "b" } } }],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4 },
    });
    const chunks = [
      ...translator.consume({
        event: "message",
        id: "",
        data: duplicate,
        wire: `data: ${duplicate}\n\n`,
      }).chunks,
      ...translator.consume({
        event: "message",
        id: "",
        data: duplicate,
        wire: `data: ${duplicate}\n\n`,
      }).chunks,
      ...translator.consume({
        event: "message",
        id: "",
        data: secondCall,
        wire: `data: ${secondCall}\n\n`,
      }).chunks,
      ...translator.finalize(),
    ];
    const events = parseSseWire(chunks)
      .filter((e) => e.data !== "[DONE]")
      .map((e) => JSON.parse(e.data));
    const toolDeltas = events.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? []);
    expect(toolDeltas).toHaveLength(2);
    expect(toolDeltas[0].function.arguments).toBe('{"q":"a"}');
    expect(toolDeltas[1].function.arguments).toBe('{"q":"b"}');
  });

  test("symptom: decodeGeminiTools leaves legacy uppercase OpenAPI parameters unnormalized and accepts conflicting schema aliases", () => {
    const decoded = decodeRequest(sampleRequest("gemini"), "gemini");
    expect(decoded.tools[0]?.schema).toEqual({
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    });
    expect(() =>
      decodeRequest(
        {
          contents: [{ role: "user", parts: [{ text: "hi" }] }],
          tools: [
            {
              functionDeclarations: [
                {
                  name: "f",
                  parameters: { type: "OBJECT" },
                  parametersJsonSchema: { type: "object" },
                },
              ],
            },
          ],
        },
        "gemini",
      ),
    ).toThrow(expect.objectContaining({ status: 422, code: "conversion_loss" }));
  });

  test("symptom: responses -> messages and responses -> gemini drop .done-only text and zero-arg tools in output_item.done", () => {
    for (const target of ["messages", "gemini"] as const) {
      const translator = new StreamTranslator("responses", target, "openai", "m1");
      const frames = [
        {
          type: "response.output_text.done",
          output_index: 0,
          content_index: 0,
          text: "OnlyDoneText",
        },
        {
          type: "response.output_item.done",
          output_index: 1,
          item: { type: "function_call", call_id: "call_0", name: "ping", arguments: "" },
        },
        {
          type: "response.completed",
          response: {
            id: "r1",
            status: "completed",
            output: [
              { type: "message", content: [{ type: "output_text", text: "OnlyDoneText" }] },
              { type: "function_call", call_id: "call_0", name: "ping", arguments: "" },
            ],
            usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
          },
        },
      ];
      const chunks: Uint8Array[] = [];
      for (const f of frames) {
        const data = JSON.stringify(f);
        chunks.push(
          ...translator.consume({
            event: f.type,
            id: "",
            data,
            wire: `event: ${f.type}\ndata: ${data}\n\n`,
          }).chunks,
        );
      }
      chunks.push(...translator.finalize());
      const wire = Buffer.concat(chunks).toString("utf8");
      expect(wire).toContain("OnlyDoneText");
      expect(wire).toContain("ping");
    }
  });

  test("symptom: responses -> chat streaming duplicates reasoning when both summary and raw reasoning deltas arrive", () => {
    const translator = new StreamTranslator("responses", "chat", "openai", "m1");
    const frames = [
      { type: "response.reasoning_summary_text.delta", output_index: 0, delta: "Summary thought" },
      { type: "response.reasoning_text.delta", output_index: 0, delta: "Raw duplicate thought" },
      { type: "response.output_text.delta", output_index: 1, content_index: 0, delta: "Hi" },
      {
        type: "response.completed",
        response: {
          id: "r1",
          status: "completed",
          output: [
            {
              type: "reasoning",
              summary: [{ type: "summary_text", text: "Summary thought" }],
              content: [{ type: "reasoning_text", text: "Raw duplicate thought" }],
            },
            { type: "message", content: [{ type: "output_text", text: "Hi" }] },
          ],
          usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
        },
      },
    ];
    const chunks: Uint8Array[] = [];
    for (const f of frames) {
      const data = JSON.stringify(f);
      chunks.push(
        ...translator.consume({
          event: f.type,
          id: "",
          data,
          wire: `event: ${f.type}\ndata: ${data}\n\n`,
        }).chunks,
      );
    }
    chunks.push(...translator.finalize());
    const wire = Buffer.concat(chunks).toString("utf8");
    expect(wire).toContain("Summary thought");
    expect(wire).not.toContain("Raw duplicate thought");
  });

  test("symptom: formatProtocolSseError uses protocol-native error envelopes for responses and gemini", () => {
    const respWire = Buffer.from(
      formatProtocolSseError("responses", 502, "upstream_error", "boom", "req-1"),
    ).toString("utf8");
    expect(respWire).toContain("event: error\n");
    const respEvents = parseSseWire([
      formatProtocolSseError("responses", 502, "upstream_error", "boom", "req-1"),
    ]);
    expect(JSON.parse(respEvents[0]!.data)).toEqual({
      type: "error",
      code: "upstream_error",
      message: "boom",
      param: null,
      request_id: "req-1",
    });

    const geminiWire = Buffer.from(
      formatProtocolSseError("gemini", 502, "upstream_error", "boom", "req-2"),
    ).toString("utf8");
    expect(geminiWire).not.toContain("event: error");
    expect(geminiWire).toContain('"status":"INTERNAL"');
  });

  test("symptom: chat -> gemini tool result falls back to message.name when prior tool call turn is absent", () => {
    const decoded = decodeRequest(
      {
        model: "m1",
        messages: [
          {
            role: "tool",
            tool_call_id: "call_orphan",
            name: "get_weather",
            content: '{"temp":22}',
          },
        ],
      },
      "chat",
    );
    const encoded = encodeRequest(decoded, "gemini", "gemini-model");
    expect(JSON.stringify(encoded)).toContain('"name":"get_weather"');
  });

  test("symptom: same-protocol chat -> chat suppresses injected usage-only SSE chunk when includeChatUsage is false", () => {
    const translator = new StreamTranslator("chat", "chat", "openai", "m1", {
      includeChatUsage: false,
    });
    const chunks: Uint8Array[] = [];
    for (const frame of sampleStreamFrames("chat")) {
      chunks.push(
        ...translator.consume({
          event: "message",
          id: "",
          data: frame.data,
          wire: `data: ${frame.data}\n\n`,
        }).chunks,
      );
    }
    chunks.push(...translator.finalize());
    const wire = Buffer.concat(chunks).toString("utf8");
    expect(wire).not.toContain('"prompt_tokens"');
    expect(translator.usage).toMatchObject({ input_tokens: "12", output_tokens: "5" });
  });

  test("symptom: publicUsage(messages) preserves cache_creation 5m and 1h breakdown", () => {
    const out = publicUsage(
      {
        input_tokens: "10",
        output_tokens: "5",
        cache_write_5m_tokens: "100",
        cache_write_1h_tokens: "50",
        cache_write_tokens: "150",
      },
      "messages",
    );
    expect(out).toEqual({
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 150,
      cache_creation: {
        ephemeral_5m_input_tokens: 100,
        ephemeral_1h_input_tokens: 50,
      },
    });
  });

  test("symptom: chat -> responses deferred parallel tool calls preserve ascending call.index order", () => {
    const translator = new StreamTranslator("chat", "responses", "openai", "m1");
    const frames = [
      {
        id: "c1",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 1,
                  id: "call_second",
                  type: "function",
                  function: { name: "second", arguments: '{"n":2}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: "c1",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_first",
                  type: "function",
                  function: { name: "first", arguments: '{"n":1}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
    ];
    const chunks: Uint8Array[] = [];
    for (const f of frames) {
      const data = JSON.stringify(f);
      chunks.push(
        ...translator.consume({ event: "message", id: "", data, wire: `data: ${data}\n\n` }).chunks,
      );
    }
    chunks.push(
      ...translator.consume({ event: "message", id: "", data: "[DONE]", wire: "data: [DONE]\n\n" })
        .chunks,
    );
    chunks.push(...translator.finalize());
    const events = parseSseWire(chunks);
    const completed = JSON.parse(events.find((e) => e.event === "response.completed")!.data);
    expect(completed.response.output.map((item: { name: string }) => item.name)).toEqual([
      "first",
      "second",
    ]);
  });
});
