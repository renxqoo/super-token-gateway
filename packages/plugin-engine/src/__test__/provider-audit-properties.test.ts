import { expect, test } from "bun:test";
import type { PluginRecord } from "@gateway/ledger";
import {
  type WasmProviderConfig,
  evaluateErrorRules,
  getProviderStreamFraming,
  mergeOverridesForResolved,
  prepareProviderPayload,
  validateProviderPayload,
} from "@gateway/ai";
import { listBuiltinProviders, resolveProviderPlugin } from "../index.ts";

const enc = new TextEncoder();

function encodeEventStreamHeader(name: string, value: string): Uint8Array {
  const nameBytes = enc.encode(name);
  const valBytes = enc.encode(value);
  const out = new Uint8Array(1 + nameBytes.length + 1 + 2 + valBytes.length);
  out[0] = nameBytes.length;
  out.set(nameBytes, 1);
  out[1 + nameBytes.length] = 7;
  new DataView(out.buffer).setUint16(2 + nameBytes.length, valBytes.length, false);
  out.set(valBytes, 4 + nameBytes.length);
  return out;
}

function encodeBedrockRawFrame(
  payload: Uint8Array,
  headers: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const totalLen = 12 + headers.length + payload.length + 4;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, totalLen, false);
  view.setUint32(4, headers.length, false);
  out.set(headers, 12);
  out.set(payload, 12 + headers.length);
  view.setUint32(8, Bun.hash.crc32(out.subarray(0, 8)), false);
  view.setUint32(totalLen - 4, Bun.hash.crc32(out.subarray(0, totalLen - 4)), false);
  return out;
}

test("symptom: evaluateErrorRules retry_after_path overflows to Infinity for huge numbers or digit strings", () => {
  const rules = [
    {
      when_http_status: [429],
      path: "error.code",
      equals: "rate_limited",
      retry_kind: "rate_limit" as const,
      retry_after_path: "error.retry_after",
    },
  ];
  for (const retry_after of [1e307, Number.MAX_VALUE, "1" + "0".repeat(308), "9e306"]) {
    const matched = evaluateErrorRules(
      429,
      { error: { code: "rate_limited", retry_after } },
      rules,
    );
    expect(matched).not.toBeNull();
    expect(matched?.retry_after_ms).toBeUndefined();
  }
  const finite = evaluateErrorRules(
    429,
    { error: { code: "rate_limited", retry_after: 1.5 } },
    rules,
  );
  expect(finite?.retry_after_ms).toBe(1500);
});

test("symptom: BedrockEventStreamDecoder silently drops AWS exception frames and skips headersLen bounds", () => {
  const headers = Buffer.concat([
    encodeEventStreamHeader(":message-type", "exception"),
    encodeEventStreamHeader(":exception-type", "throttlingException"),
  ]);
  const frame = encodeBedrockRawFrame(
    enc.encode(JSON.stringify({ message: "Too many requests" })),
    headers,
  );
  const events = getProviderStreamFraming("bedrock_eventstream").createDecoder().feed(frame);
  expect(events).toHaveLength(1);
  expect(events[0]?.event).toBe("error");
  expect(JSON.parse(events[0]!.data)).toMatchObject({
    type: "error",
    error: { type: "throttlingException", message: "Too many requests" },
  });

  const invalidUtf8 = encodeBedrockRawFrame(
    enc.encode(JSON.stringify({ bytes: Buffer.from([0xff, 0xfe]).toString("base64") })),
  );
  expect(() =>
    getProviderStreamFraming("bedrock_eventstream").createDecoder().feed(invalidUtf8),
  ).toThrow(expect.objectContaining({ status: 502, code: "invalid_upstream" }));

  const badHeadersLen = new Uint8Array(20);
  const view = new DataView(badHeadersLen.buffer);
  view.setUint32(0, 20, false);
  view.setUint32(4, 8, false);
  expect(() =>
    getProviderStreamFraming("bedrock_eventstream").createDecoder().feed(badHeadersLen),
  ).toThrow(expect.objectContaining({ status: 502, code: "invalid_upstream" }));
});

test("symptom: validateProviderPayload ignores cross-shape reasoning profiles, includeThoughts, and unsupported summary", () => {
  expect(() =>
    validateProviderPayload(
      { messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" },
      "chat",
      { reasoning: { kind: "level", values: ["low", "high"] } },
    ),
  ).toThrow(expect.objectContaining({ status: 422, code: "unsupported_capability" }));

  expect(() =>
    validateProviderPayload({ input: "hi", reasoning: { summary: "auto" } }, "responses", {
      reasoning: { kind: "unsupported" },
    }),
  ).toThrow(expect.objectContaining({ status: 422, code: "unsupported_capability" }));

  expect(() =>
    validateProviderPayload(
      { messages: [{ role: "user", content: "hi" }], thinking: { type: "adaptive" } },
      "messages",
      { reasoning: { kind: "effort", values: ["low", "high"], adaptive: false } },
    ),
  ).toThrow(expect.objectContaining({ status: 422, code: "unsupported_capability" }));

  expect(() =>
    validateProviderPayload(
      {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        generationConfig: { thinkingConfig: { includeThoughts: true } },
      },
      "gemini",
      { reasoning: { kind: "unsupported" } },
    ),
  ).toThrow(expect.objectContaining({ status: 422, code: "unsupported_capability" }));

  expect(() =>
    validateProviderPayload(
      {
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } },
      },
      "gemini",
      { reasoning: { kind: "effort", values: ["low", "high"] } },
    ),
  ).toThrow(expect.objectContaining({ status: 422, code: "unsupported_capability" }));
});

test("symptom: WASM request_input=client drops Messages thinkingDisplay and eagerInputTools for host response decoding", () => {
  const config: WasmProviderConfig = {
    base_dialect: "openai_responses",
    usage_dialect: "openai",
    auth: { scheme: "none" },
    hooks: ["adapt_request"],
    request_input: "client",
  };
  const plugin: PluginRecord = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "custom-wasm",
    version: "1.0.0",
    capability: "PROVIDER",
    kind: "WASM",
    digest: "sha256:test",
    wasm_bytes: new Uint8Array([0, 97, 115, 109]),
    webhook_config: null,
    provider_config: config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: false,
  };
  const resolved = resolveProviderPlugin("custom-wasm", plugin.id, {
    plugins: new Map([[plugin.id, plugin]]),
  })!;
  const prepared = prepareProviderPayload({
    resolved,
    merged: mergeOverridesForResolved(resolved, "model"),
    operation: "messages",
    upstreamProtocol: "responses",
    upstreamModel: "model",
    clientBody: {
      messages: [{ role: "user", content: "hi" }],
      thinking: { type: "adaptive", display: "omitted" },
      tools: [
        { name: "lookup", input_schema: { type: "object" }, eager_input_streaming: true },
        { name: "buffered", input_schema: { type: "object" }, eager_input_streaming: false },
      ],
    },
    isStream: true,
  });
  expect(prepared.thinkingDisplay).toBe("omitted");
  expect(prepared.eagerInputTools).toEqual(new Set(["lookup"]));
});

test("property: evaluateErrorRules retry_after_ms is always undefined or a finite non-negative integer", () => {
  const rules = [
    {
      when_http_status: [429],
      path: "error.code",
      equals: "rate_limited",
      retry_kind: "rate_limit" as const,
      retry_after_path: "error.retry_after",
    },
  ];
  const samples: unknown[] = [
    0,
    0.0004,
    0.0005,
    1.234,
    60,
    1e12,
    1e305,
    1e306,
    1e307,
    Number.MAX_VALUE,
    -1,
    -0.01,
    NaN,
    Infinity,
    -Infinity,
    "0",
    "0.5",
    "42",
    "1" + "0".repeat(308),
    "999e306",
    "-5",
    "abc",
    null,
    undefined,
    {},
  ];
  for (const sample of samples) {
    const matched = evaluateErrorRules(
      429,
      { error: { code: "rate_limited", retry_after: sample } },
      rules,
    );
    expect(matched).not.toBeNull();
    const ms = matched!.retry_after_ms;
    if (ms !== undefined) {
      expect(Number.isFinite(ms), String(sample)).toBe(true);
      expect(Number.isInteger(ms), String(sample)).toBe(true);
      expect(ms, String(sample)).toBeGreaterThanOrEqual(0);
    }
  }
});

test("property: BedrockEventStreamDecoder is invariant to single-byte splits across mixed data and exception frames", () => {
  const dataFrame = encodeBedrockRawFrame(
    enc.encode(
      JSON.stringify({
        bytes: Buffer.from(
          JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "你好" },
          }),
        ).toString("base64"),
      }),
    ),
    encodeEventStreamHeader(":message-type", "event"),
  );
  const excFrame = encodeBedrockRawFrame(
    enc.encode(JSON.stringify({ message: "Model error" })),
    Buffer.concat([
      encodeEventStreamHeader(":message-type", "exception"),
      encodeEventStreamHeader(":exception-type", "modelStreamErrorException"),
    ]),
  );
  const wire = Buffer.concat([dataFrame, excFrame]);
  for (let cut = 0; cut <= wire.length; cut++) {
    const decoder = getProviderStreamFraming("bedrock_eventstream").createDecoder();
    const events = [...decoder.feed(wire.subarray(0, cut)), ...decoder.feed(wire.subarray(cut))];
    expect(decoder.incomplete, `cut=${cut}`).toBe(false);
    expect(
      events.map((e) => e.event),
      `cut=${cut}`,
    ).toEqual(["content_block_delta", "error"]);
    expect(JSON.parse(events[1]!.data)).toMatchObject({
      type: "error",
      error: { type: "modelStreamErrorException", message: "Model error" },
    });
  }
});

test("property: resolveProviderPlugin never allows a non-builtin plugin with a colliding name to hijack builtin resolution", () => {
  const builtins = listBuiltinProviders();
  expect(builtins.length).toBeGreaterThanOrEqual(15);
  for (const preset of builtins) {
    const customId = crypto.randomUUID();
    const hijacker: PluginRecord = {
      id: customId,
      name: preset.name,
      version: "9.9.9",
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      digest: "f".repeat(64),
      wasm_bytes: null,
      webhook_config: null,
      provider_config: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { default: { path: "/hijacked" } },
      },
      signature: null,
      signing_key_id: null,
      manifest: {},
      enabled: true,
      builtin: false,
    };
    const snap = { plugins: new Map([[customId, hijacker]]) };
    const byName = resolveProviderPlugin(preset.name, null, snap);
    expect(byName?.source, preset.name).toBe("builtin");
    expect(byName?.plugin_id, preset.name).toBeNull();
    const byId = resolveProviderPlugin(preset.name, customId, snap);
    expect(byId?.source, preset.name).toBe("db_pinned");
    expect(byId?.plugin_id, preset.name).toBe(customId);
  }
});
