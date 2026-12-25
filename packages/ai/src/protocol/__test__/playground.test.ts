import { expect, spyOn, test } from "bun:test";
import { encodeSSE } from "../sse.ts";
import {
  buildPlaygroundRequest,
  playgroundImageUrls,
  readPlaygroundDelta,
  readPlaygroundResponse,
  readPlaygroundStream,
  runPlayground,
} from "../playground.ts";

test.each([
  ["chat", "[DONE]"],
  ["responses", { type: "response.completed" }],
  ["messages", { type: "message_stop" }],
  ["gemini", { candidates: [{ finishReason: "STOP" }] }],
] as const)(
  "symptom: %s Playground treats clean EOF as success without the protocol terminal",
  async (protocol, terminal) => {
    const partial = { choices: [{ delta: { content: "部分答案" } }] };
    for (const sequence of [
      encodeSSE(partial),
      Buffer.concat([encodeSSE(partial), encodeSSE(terminal)]),
    ]) {
      const complete = sequence.byteLength > encodeSSE(partial).byteLength;
      for (let cut = 0; cut <= sequence.byteLength; cut++) {
        const seen: unknown[] = [];
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(sequence.subarray(0, cut));
            controller.enqueue(sequence.subarray(cut));
            controller.close();
          },
        });
        const result = readPlaygroundStream(body, protocol, (frame) => seen.push(frame));
        if (complete) await result;
        else await expect(result).rejects.toThrow("Stream ended before completion");
        expect(seen[0]).toEqual(partial);
        expect(body.locked).toBe(false);
      }
    }
  },
);

test("symptom: Playground loses valid SSE text before malformed UTF-8 from the same read", async () => {
  const first = { choices: [{ delta: { content: "序😀�" } }] };
  const firstEvent = encodeSSE(first);
  const bytes = Buffer.concat([
    Uint8Array.of(0xef, 0xbb, 0xbf),
    firstEvent,
    Uint8Array.of(0x64, 0x61, 0x74, 0x61, 0x3a, 0x20, 0xe0, 0x80, 0x80, 10, 10),
    encodeSSE({ choices: [{ delta: { content: "不应交付" } }] }),
  ]);
  for (let cut = 0; cut <= bytes.length; cut++) {
    const seen: unknown[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, cut));
        controller.enqueue(bytes.subarray(cut));
        controller.close();
      },
    });
    await expect(readPlaygroundStream(body, "chat", (frame) => seen.push(frame))).rejects.toThrow(
      "Invalid UTF-8 in upstream SSE",
    );
    expect(seen, `cut=${cut}`).toEqual([first]);
    expect(body.locked).toBe(false);
  }
});

const conversation = {
  model: "m",
  systemPrompt: "be brief",
  history: [
    { role: "user", content: "hi" },
    { role: "assistant", content: "hello" },
  ] as const,
  userPrompt: "again",
  maxTokens: 64,
  temperature: 0.2,
  stream: true,
};

test("a playground conversation keeps its turns in each protocol's own shape", () => {
  const chatStreamReq = buildPlaygroundRequest({ ...conversation, operation: "chat" });
  expect(chatStreamReq).toMatchObject({
    messages: [
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "user", content: "again" },
    ],
    max_tokens: 64,
    stream_options: { include_usage: true },
  });
  expect(chatStreamReq).not.toHaveProperty("usage");
  expect(buildPlaygroundRequest({ ...conversation, operation: "responses" })).toMatchObject({
    instructions: "be brief",
    input: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
      { role: "user", content: "again" },
    ],
    max_output_tokens: 64,
  });
  expect(buildPlaygroundRequest({ ...conversation, operation: "gemini" })).toEqual({
    systemInstruction: { parts: [{ text: "be brief" }] },
    contents: [
      { role: "user", parts: [{ text: "hi" }] },
      { role: "model", parts: [{ text: "hello" }] },
      { role: "user", parts: [{ text: "again" }] },
    ],
    generationConfig: { maxOutputTokens: 64, temperature: 0.2 },
  });
  const chatUnaryReq = buildPlaygroundRequest({
    ...conversation,
    operation: "chat",
    stream: false,
  });
  expect(chatUnaryReq).not.toHaveProperty("stream_options");
  expect(chatUnaryReq).not.toHaveProperty("usage");
});

test("a rerank playground request takes one document per non-empty system line", () => {
  expect(
    buildPlaygroundRequest({
      ...conversation,
      operation: "rerank",
      systemPrompt: " first \n\nsecond",
    }),
  ).toEqual({ model: "m", query: "again", documents: ["first", "second"] });
});

test.each([
  ["chat", { choices: [{ message: { content: "answer", reasoning_content: "why" } }] }],
  [
    "responses",
    {
      output: [
        { type: "reasoning", summary: [{ text: "why" }] },
        { type: "message", content: [{ type: "output_text", text: "answer" }] },
      ],
    },
  ],
  [
    "messages",
    {
      content: [
        { type: "thinking", thinking: "why" },
        { type: "text", text: "answer" },
      ],
    },
  ],
  [
    "gemini",
    { candidates: [{ content: { parts: [{ text: "why", thought: true }, { text: "answer" }] } }] },
  ],
] as const)("a %s playground response separates answer text from reasoning", (operation, body) => {
  expect(readPlaygroundResponse(operation, body)).toEqual({ text: "answer", reasoning: "why" });
});

test.each([
  ["chat", { choices: [{ delta: { content: "a" } }] }, { text: "a", reasoning: "" }],
  [
    "chat",
    { choices: [{ delta: { content: [{ type: "text", text: "a" }] } }] },
    { text: "a", reasoning: "" },
  ],
  ["chat", { choices: [{ delta: { reasoning_content: "r" } }] }, { text: "", reasoning: "r" }],
  ["responses", { type: "response.output_text.delta", delta: "a" }, { text: "a", reasoning: "" }],
  [
    "responses",
    { type: "response.reasoning_summary_text.delta", delta: "r" },
    { text: "", reasoning: "r" },
  ],
  [
    "messages",
    { type: "content_block_start", content_block: { type: "text", text: "initial" } },
    { text: "initial", reasoning: "" },
  ],
  [
    "messages",
    { type: "content_block_start", content_block: { type: "thinking", thinking: "initial" } },
    { text: "", reasoning: "initial" },
  ],
  [
    "messages",
    { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "r" } },
    { text: "", reasoning: "r" },
  ],
  [
    "messages",
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { text: "", reasoning: "" },
  ],
] as const)("a %s stream frame %j contributes %j", (operation, body, expected) => {
  expect(readPlaygroundDelta(operation, body)).toEqual(expected);
});

test("symptom: Playground drops a Responses delta named only in the SSE event", async () => {
  const bytes = Buffer.concat([
    encodeSSE({ delta: "第一段" }, "response.output_text.delta"),
    encodeSSE({}, "response.completed"),
  ]);
  for (const cut of [0, 11, bytes.length - 1]) {
    const output: string[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, cut));
        controller.enqueue(bytes.subarray(cut));
        controller.close();
      },
    });
    await readPlaygroundStream(body, "responses", (frame) => {
      output.push(readPlaygroundDelta("responses", frame).text);
    });
    expect(output.join("")).toBe("第一段");
  }
});

test("symptom: Playground accepts a named SSE error with an empty body before completion", async () => {
  const body = new Response("event: error\n\ndata: [DONE]\n\n").body!;
  await expect(readPlaygroundStream(body, "chat", () => {})).rejects.toThrow("Stream failed");
});

test("a non-conversation playground response is shown as formatted JSON", () => {
  expect(readPlaygroundResponse("embeddings", { data: [] })).toEqual({
    text: '{\n  "data": []\n}',
    reasoning: "",
  });
});

test("playground images accept URLs, base64 payloads and nested URL lists", () => {
  expect(
    playgroundImageUrls({
      data: ["https://a.test/1.png", { url: "https://a.test/2.png" }, { b64_json: "AAAA" }],
    }),
  ).toEqual(["https://a.test/1.png", "https://a.test/2.png", "data:image/png;base64,AAAA"]);
  expect(playgroundImageUrls({ data: { image_urls: ["https://a.test/3.png", 4] } })).toEqual([
    "https://a.test/3.png",
  ]);
});

const invocation = {
  model: "public-model",
  apiKey: " fixture-key ",
  systemPrompt: " helpful ",
  userPrompt: "a prompt",
  maxTokens: "12",
  temperature: "0.3",
  stream: true,
  signal: new AbortController().signal,
};

test("the shared Playground runner delivers streamed text, reasoning and Gateway metadata", async () => {
  const updates: { text: string; reasoning: string }[] = [];
  const answer = { choices: [{ delta: { content: [{ type: "text", text: "answer" }] } }] };
  const thought = { choices: [{ delta: { reasoning_content: "reason" } }] };
  const result = await runPlayground({
    ...invocation,
    operation: "chat",
    captureFrames: true,
    onProgress: ({ text, reasoning }) => updates.push({ text, reasoning }),
    async send(request, signal) {
      expect(signal).toBe(invocation.signal);
      expect(request).toMatchObject({
        protocol: "chat",
        model: "public-model",
        api_key: "fixture-key",
        stream: true,
        body: { stream: true, max_tokens: 12, stream_options: { include_usage: true } },
      });
      return new Response(
        Buffer.concat([encodeSSE(thought), encodeSSE(answer), encodeSSE("[DONE]")]),
        {
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "x-request-id": "fixture-request",
            "x-gateway-routed-model": "public-model",
            "x-gateway-cost-decimal": "0.012",
            "x-gateway-cost-currency": "USD",
          },
        },
      );
    },
  });
  expect(updates).toEqual([
    { text: "", reasoning: "reason" },
    { text: "answer", reasoning: "reason" },
  ]);
  expect(result).toMatchObject({
    text: "answer",
    reasoning: "reason",
    ttftMs: expect.any(Number),
    raw: [thought, answer],
    meta: {
      status: 200,
      requestId: "fixture-request",
      routedModel: "public-model",
      cost: "0.012 USD",
    },
  });
});

test.each(["images", "speech"] as const)(
  "the shared Playground runner reads %s without requesting SSE",
  async (operation) => {
    const audio = Uint8Array.of(1, 2, 3, 4);
    const image = "https://test.invalid/image.png";
    const result = await runPlayground({
      ...invocation,
      operation,
      async send(request) {
        expect(request.stream).toBe(false);
        expect(request.body).not.toHaveProperty("stream");
        return operation === "speech"
          ? new Response(audio, {
              headers: { "content-type": "audio/mpeg", "x-playground-latency-ms": "31" },
            })
          : Response.json({ data: [{ url: image }] });
      },
    });
    if (operation === "speech") {
      expect(result.audio?.type).toBe("audio/mpeg");
      expect(await result.audio?.bytes()).toEqual(audio);
      expect(result.meta.latencyMs).toBe(31);
      expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    } else {
      expect(result.imageUrls).toEqual([image]);
      expect(result.raw).toEqual({ data: [{ url: image }] });
    }
  },
);

test("symptom: image previews duplicate inline binary data in the Playground output", async () => {
  const inline = "data:image/jpeg;base64,QUJD";
  const body = {
    data: [{ b64_json: "REVG", revised_prompt: "a lighthouse" }, { url: inline }],
    created: 123,
  };
  const result = await runPlayground({
    ...invocation,
    operation: "images",
    async send() {
      return Response.json(body);
    },
  });
  expect(result.imageUrls).toEqual(["data:image/png;base64,REVG", inline]);
  expect(result.raw).toEqual(body);
  expect(result.text).toContain("a lighthouse");
  expect(result.text).not.toContain("REVG");
  expect(result.text).not.toContain("QUJD");
});

test("symptom: a timed-out unary Playground request publishes a late response", async () => {
  const deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const timedOut = new DOMException("Deadline exceeded", "TimeoutError");
  let cancelled = false;
  try {
    await expect(
      runPlayground({
        ...invocation,
        stream: false,
        operation: "chat",
        async send(_request, signal) {
          deadline.abort(timedOut);
          expect(signal.reason).toBe(timedOut);
          return new Response(
            new ReadableStream({
              cancel: () => {
                cancelled = true;
              },
            }),
          );
        },
      }),
    ).rejects.toBe(timedOut);
    expect(timeout).toHaveBeenCalledWith(60_000);
    expect(cancelled).toBe(true);
  } finally {
    timeout.mockRestore();
  }
});

test("the shared Playground runner cancels a non-SSE body and preserves operator error messages", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      cancelled = true;
    },
  });
  await expect(
    runPlayground({
      ...invocation,
      operation: "chat",
      send: async () => new Response(body, { headers: { "content-type": "text/plain" } }),
    }),
  ).rejects.toThrow("Gateway did not return an SSE response");
  expect(cancelled).toBe(true);
  await expect(
    runPlayground({
      ...invocation,
      operation: "chat",
      send: async () => Response.json({ error: { message: "fixture denied" } }, { status: 403 }),
    }),
  ).rejects.toThrow("HTTP 403: fixture denied");
});

test("symptom: runPlayground truncates JSON error bodies at 400 chars before JSON.parse", async () => {
  const longPadding = "x".repeat(500);
  await expect(
    runPlayground({
      ...invocation,
      operation: "chat",
      send: async () =>
        Response.json(
          {
            error: {
              details: longPadding,
              code: "rate_limit_exceeded",
              message: "Quota exhausted after padding",
            },
          },
          { status: 429 },
        ),
    }),
  ).rejects.toMatchObject({
    code: "rate_limit_exceeded",
    message: "HTTP 429 (rate_limit_exceeded): Quota exhausted after padding",
  });

  const longPlain = "E".repeat(600);
  await expect(
    runPlayground({
      ...invocation,
      operation: "chat",
      send: async () => new Response(longPlain, { status: 502 }),
    }),
  ).rejects.toThrow(`HTTP 502: ${"E".repeat(400)}`);
});

test.each(["speech", "music"] as const)(
  "Playground must preserve both binary and JSON %s responses",
  async (operation) => {
    const bytes = Uint8Array.of(73, 68, 51, 0, 255);
    for (const type of ["audio/mpeg", "audio/wav", "application/octet-stream"]) {
      const result = await runPlayground({
        ...invocation,
        operation,
        send: async () => new Response(bytes, { headers: { "content-type": type } }),
      });
      expect(result.audio?.type).toBe(type);
      expect(await result.audio?.bytes()).toEqual(bytes);
    }
    const data = { audio: "SUQzAP8=" };
    const json = await runPlayground({
      ...invocation,
      operation,
      send: async () => Response.json({ data }),
    });
    expect(json.audio).toBeUndefined();
    expect(json.raw).toEqual({ data });
  },
);
