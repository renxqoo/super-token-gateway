import { expect, test } from "bun:test";
import { gemini, geminiFields, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each([true, false])(
  "symptom: a successful empty audio response incurs a character charge (streamBody=%s)",
  async (streamBody) => {
    const rates = { characters: { numerator: "1", denominator: "1" } };
    for (const body of ["ID3audio", ""]) {
      const result = await invokeInference(body, {
        operation: "speech",
        fields: { input: "draw a line", voice: "alloy" },
        responseContentType: "audio/mpeg",
        customerBasis: "INPUT_CHARACTERS",
        supplierBasis: "INPUT_CHARACTERS",
        customerRates: rates,
        supplierRates: rates,
        streamBody,
      });
      expect(result.status).toBe(200);
      expect(result.wire).toBe(body);
      if (body) expect(result.settledInputs).toMatchObject([{ input_characters: "11" }]);
      else {
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
      }
    }
  },
);

test("symptom: an empty image list incurs a per-request charge", async () => {
  const rates = { requests: { numerator: "1", denominator: "1" } };
  for (const data of [[{ b64_json: "AQID" }], [], [{ url: false }]]) {
    const result = await invokeInference(JSON.stringify({ data }), {
      operation: "images",
      fields: { prompt: "draw a line", n: 1 },
      customerBasis: "REQUEST_COMPLETION",
      supplierBasis: "REQUEST_COMPLETION",
      customerRates: rates,
      supplierRates: rates,
    });
    expect(result.status, result.wire).toBe(200);
    if (data[0] && "b64_json" in data[0]) expect(result.finalized).toEqual(["SETTLED"]);
    else {
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.settledInputs).toEqual([]);
      expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
    }
  }
});

test.each(["speech", "images"] as const)(
  "symptom: a standalone %s SSE terminal incurs a per-request charge without media",
  async (operation) => {
    const rates = { requests: { numerator: "1", denominator: "1" } };
    for (const present of [true, false]) {
      const speech = operation === "speech";
      const wire = sourceFrames(
        speech
          ? [
              ...(present ? [{ type: "speech.audio.delta", audio: "aQ==" }] : []),
              { type: "speech.audio.done" },
            ]
          : [{ type: "image_generation.completed", ...(present && { b64_json: "aQ==" }) }],
      );
      const result = await invokeInference(wire, {
        stream: true,
        operation,
        fields: speech
          ? { input: "draw a line", voice: "alloy", stream_format: "sse" }
          : { prompt: "draw a line", n: 1, stream: true },
        customerBasis: "REQUEST_COMPLETION",
        supplierBasis: "REQUEST_COMPLETION",
        customerRates: rates,
        supplierRates: rates,
      });
      expect(result.wire).toContain(speech ? "speech.audio.done" : "image_generation.completed");
      if (present) expect(result.finalized).toEqual(["SETTLED"]);
      else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
        expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
      }
    }
  },
);

test.each([true, false])(
  "symptom: empty Gemini parts count as delivered output (stream=%s)",
  async (stream) => {
    for (const part of [{ text: "ok" }, {}, { inlineData: { mimeType: "image/png", data: "" } }]) {
      const response = gemini([part], "STOP");
      const result = await invokeInference(
        stream ? sourceFrames([response]) : JSON.stringify(response),
        { stream, operation: "gemini", fields: geminiFields },
      );
      if (part.text) expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
        expect(result.settledInputs).toEqual([]);
      }
    }
  },
);

test.each(["speech", "images"] as const)(
  "symptom: HTTP 200 error documents are billed as %s output",
  async (operation) => {
    const speech = operation === "speech";
    const rates = { requests: { numerator: "1", denominator: "1" } };
    const fields = speech ? { input: "say hello", voice: "alloy" } : { prompt: "draw", n: 1 };
    for (const [responseContentType, body, delivered] of [
      [speech ? "audio/mpeg" : "image/png", speech ? "ID3audio" : "image-data", true],
      ["text/html; charset=utf-8", "<html>Service unavailable</html>", false],
      ["application/json", "{}", false],
    ] as const) {
      const result = await invokeInference(body, {
        operation,
        fields,
        responseContentType,
        customerBasis: "REQUEST_COMPLETION",
        supplierBasis: "REQUEST_COMPLETION",
        customerRates: rates,
        supplierRates: rates,
      });
      expect(result.finalized, JSON.stringify({ responseContentType, wire: result.wire })).toEqual([
        delivered ? "SETTLED" : "UNKNOWN",
      ]);
      if (!delivered) {
        expect(result.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
        expect(result.settledInputs).toEqual([]);
      }
    }
  },
);

const byRequest = {
  customerBasis: "REQUEST_COMPLETION",
  supplierBasis: "REQUEST_COMPLETION",
} as const;

function upload(stream = false, responseFormat?: string) {
  const body = new FormData();
  body.set("file", new File(["RIFFdata"], "sample.wav", { type: "audio/wav" }));
  body.set("model", "test-chat");
  if (stream) body.set("stream", "true");
  if (responseFormat) body.set("response_format", responseFormat);
  return body;
}

test.each([
  "transcription",
  "translation",
  "files",
  "batches",
  "moderations",
  "embeddings",
  "rerank",
] as const)("symptom: HTTP 200 without a %s result charges a request", async (operation) => {
  const good = {
    transcription: { text: "hello" },
    translation: { text: "bonjour" },
    files: { id: "file_1" },
    batches: { id: "batch_1" },
    moderations: { results: [{ flagged: false }] },
    embeddings: { data: [{ index: 0, embedding: [0, 1] }] },
    rerank: { results: [{ index: 0, relevance_score: 0.8 }] },
  }[operation];
  for (const [responseContentType, body, valid] of [
    ["application/json", JSON.stringify(good), true],
    ["application/json", "{}", false],
    ["text/html", "<html>Service unavailable</html>", false],
  ] as const) {
    const request =
      operation === "batches"
        ? { rawJsonBody: JSON.stringify({ input_file_id: "file_1" }) }
        : operation === "files" || operation === "transcription" || operation === "translation"
          ? { multipartBody: upload() }
          : {
              rawJsonBody: JSON.stringify({
                model: "test-chat",
                ...(operation === "rerank" ? { query: "q", documents: ["hi"] } : { input: "hi" }),
              }),
            };
    if (operation === "files" && request.multipartBody)
      request.multipartBody.set("purpose", "assistants");
    const r = await invokeInference(body, {
      ...byRequest,
      operation,
      ...request,
      headers: { "x-gateway-model": "test-chat" },
      responseContentType,
    });
    const label = JSON.stringify({ operation, responseContentType, wire: r.wire });
    expect(r.dispatches, label).toBe(1);
    expect(r.finalized, label).toEqual([valid ? "SETTLED" : "UNKNOWN"]);
    if (!valid) {
      expect(r.settledInputs).toEqual([]);
      expect(r.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
    }
  }
});

test.each(["text", "srt", "vtt"])(
  "symptom: %s transcription lost its valid text result to the media type check",
  async (format) => {
    const r = await invokeInference("speech", {
      ...byRequest,
      operation: "transcription",
      multipartBody: upload(false, format),
      responseContentType: "text/plain; charset=utf-8",
    });
    expect(r.wire).toBe("speech");
    expect(r.finalized).toEqual(["SETTLED"]);
  },
);

test.each(["speech", "transcription"] as const)(
  "symptom: empty %s SSE frames alone authorize a charge",
  async (operation) => {
    for (const content of ["aQ==", "", "  ", "\n\t"]) {
      const speech = operation === "speech";
      const wire = sourceFrames(
        speech
          ? [{ type: "speech.audio.delta", audio: content }, { type: "speech.audio.done" }]
          : [{ type: "transcript.text.delta", delta: content }, { type: "transcript.text.done" }],
      );
      const r = await invokeInference(wire, {
        ...byRequest,
        operation,
        stream: true,
        ...(speech
          ? { fields: { input: "hello", voice: "alloy", stream_format: "sse" } }
          : { multipartBody: upload(true) }),
      });
      expect(r.finalized, JSON.stringify({ operation, content, wire: r.wire })).toEqual([
        content.trim() ? "SETTLED" : "UNKNOWN",
      ]);
      if (!content.trim()) expect(r.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
    }
  },
);

test.each(["speech", "images", "transcription", "completions"] as const)(
  "symptom: confirmed %s SSE output is missing from the delivery log",
  async (operation) => {
    const frames = {
      speech: [{ type: "speech.audio.delta", audio: "aQ==" }, { type: "speech.audio.done" }],
      images: [{ type: "image_generation.completed", b64_json: "aQ==" }],
      transcription: [{ type: "transcript.text.done", text: "hello" }],
      completions: [{ choices: [{ index: 0, text: "hi", finish_reason: "stop" }] }],
    };
    const sent: unknown[] = [];
    const r = await invokeInference(sourceFrames(frames[operation], operation === "completions"), {
      ...byRequest,
      operation,
      stream: true,
      fields:
        operation === "speech"
          ? { input: "hi", voice: "alloy", stream_format: "sse" }
          : operation === "completions"
            ? { prompt: "hello", max_tokens: 8 }
            : { prompt: "a", n: 1 },
      ...(operation === "transcription" && { multipartBody: upload(true) }),
      recordRequest: (r) => sent.push(r.diagnostics?.business_output),
    });
    expect(r.finalized, r.wire).toEqual(["SETTLED"]);
    expect(sent).toEqual([true]);
  },
);

test.each(["transcription", "translation"] as const)(
  "symptom: whitespace in a plain text %s result triggers a charge",
  async (operation) => {
    for (const body of ["speech", " \t\r\n", "\u3000"]) {
      const r = await invokeInference(body, {
        ...byRequest,
        operation,
        multipartBody: upload(false, "text"),
        responseContentType: "text/plain; charset=utf-8",
      });
      expect(r.status, r.wire).toBe(200);
      expect(r.wire).toBe(body);
      if (body === "speech") expect(r.finalized).toEqual(["SETTLED"]);
      else {
        expect(r.finalized).toEqual(["UNKNOWN"]);
        expect(r.settledInputs).toEqual([]);
        expect(r.deliveryReviews).toMatchObject([{ reason: "NO_OUTPUT" }]);
      }
    }
  },
);
