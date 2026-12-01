import { expect, test } from "bun:test";
import {
  invokeInference,
  jsonBody,
  messagesOkBody,
  geminiOkBody,
} from "./proxy-response-harness.ts";

test("unary JSON encoding preserves interior Unicode and removes an optional leading BOM", async () => {
  for (const [operation, template, needle] of [
    ["chat", jsonBody, "answer"],
    ["messages", messagesOkBody, "ok"],
    ["gemini", geminiOkBody, "ok"],
  ] as const) {
    for (const bom of ["", "\uFEFF"]) {
      for (const streamBody of [false, true]) {
        const text = "hello\uFEFF界🙂";
        const body = template.replace(needle, text);
        const result = await invokeInference(bom + body, {
          operation,
          streamBody,
          ...(operation === "gemini"
            ? { fields: { contents: [{ parts: [{ text: "Hi" }] }] } }
            : {}),
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(result.wire.charCodeAt(0)).not.toBe(0xfeff);
        expect(JSON.stringify(JSON.parse(result.wire))).toContain(text);
      }
    }
  }
});

test("omitted token limit uses the selected model through the historical clamp boundary", async () => {
  for (const cap of [1, 31, 32767, 32768, 32769, 65536]) {
    const result = await invokeInference(messagesOkBody, {
      operation: "chat",
      upstreamKind: "anthropic",
      modelMaxOutputTokens: cap,
      heldAtoms: "100000",
      customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
    });
    expect(result.status, result.wire).toBe(200);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(Number(result.requestedCustomerAtoms)).toBe(cap);
    expect(JSON.parse(result.dispatchedBodies[0]!).max_tokens).toBe(cap);
  }
});

test("adding streaming usage keeps all existing options and forces usage on", async () => {
  const stream =
    'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\ndata: [DONE]\n\n';
  for (const fast of [true, false]) {
    for (const include_obfuscation of [true, false]) {
      for (const previous of [undefined, false, true]) {
        const siblings = { include_obfuscation, extensions: { one: "two" } };
        const stream_options = {
          ...siblings,
          ...(previous === undefined ? {} : { include_usage: previous }),
        };
        const result = await invokeInference(stream, {
          stream: true,
          fast,
          fields: { stream_options },
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(JSON.parse(result.dispatchedBodies[0]!).stream_options).toEqual({
          ...siblings,
          include_usage: true,
        });
      }
    }
  }
});

test("unary billing requires each priced side's evidence before committing", async () => {
  const inputRate = { input_tokens: { numerator: "1", denominator: "1" } };
  const outputRate = { output_tokens: { numerator: "2", denominator: "1" } };
  for (const customerOutput of [false, true]) {
    for (const supplierOutput of [false, true]) {
      for (const reported of [true, false]) {
        const body = JSON.parse(jsonBody);
        if (!reported) delete body.usage.completion_tokens;
        const result = await invokeInference(JSON.stringify(body), {
          customerRates: { ...inputRate, ...(customerOutput ? outputRate : {}) },
          supplierRates: { ...inputRate, ...(supplierOutput ? outputRate : {}) },
        });
        const missing = !reported && (customerOutput || supplierOutput);
        expect(result.status, result.wire).toBe(missing ? 502 : 200);
        expect(result.finalized).toEqual([missing ? "UNKNOWN" : "SETTLED"]);
        if (missing) expect(JSON.parse(result.wire).error.code).toBe("invalid_upstream_usage");
      }
    }
  }
});
