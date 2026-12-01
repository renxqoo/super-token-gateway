import { expect, test } from "bun:test";
import { prepareFlatProviderUsage, type HostedToolDimension } from "@gateway/kernel";
import type { DeclarativeProviderConfig } from "@gateway/ledger";
import { createGatewayRuntime } from "../app.ts";
import { estimateStreamTokens } from "../inference/stream-tokenizer.ts";
import type { AttemptResponse } from "../inference/attempt-response.ts";
import { chatStream, sourceFrames } from "./conversation-moderation-fixture.ts";
import { makeConfig } from "./proxy-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each([
  ["web_search_calls", { type: "web_search" }, "response.usage.web_search_calls"],
  [
    "code_interpreter_sessions",
    { type: "code_interpreter" },
    "response.usage.code_interpreter_sessions",
  ],
  ["file_search_calls", { type: "file_search" }, "response.usage.file_search_calls"],
] as const)(
  "property: relayMediaStream leaves requested %s missing while completing unrequested tool dimensions as 0",
  async (dimension: HostedToolDimension, tool: Record<string, unknown>, sourcePath: string) => {
    const upstreamConfig: DeclarativeProviderConfig = {
      base_dialect: "passthrough",
      usage_dialect: "openai",
      auth: { scheme: "none" },
      endpoints: { default: { path: "/v1/responses" } },
      usage_aliases: [{ target: dimension, source_path: sourcePath }],
      media_stream_terminal: { event: "response.completed" },
    };
    const wire = sourceFrames([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
    ]);
    const rates = {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
      [dimension]: { numerator: "100", denominator: "1" },
    };
    const requested = await invokeInference(wire, {
      operation: "responses",
      stream: true,
      upstreamConfig,
      fields: { input: "run", tools: [tool] },
      customerRates: rates,
      supplierRates: rates,
    });
    expect(requested.settledUsages[0]?.[dimension]).toBeUndefined();
    expect(() =>
      prepareFlatProviderUsage(requested.settledUsages[0]!, { currency: "USD", rates }),
    ).toThrow("Upstream omitted usage required by pricing");

    const unrequested = await invokeInference(wire, {
      operation: "responses",
      stream: true,
      upstreamConfig,
      fields: { input: "plain" },
      customerRates: rates,
      supplierRates: rates,
    });
    expect(unrequested.settledUsages[0]?.[dimension]).toBe("0");
    expect(
      prepareFlatProviderUsage(unrequested.settledUsages[0]!, { currency: "USD", rates })[
        dimension
      ],
    ).toBe("0");
  },
);

test.each([
  ["on_response", false, "reasoning_content", "redact"],
  ["on_response", false, "reasoning_content", "block"],
  ["on_response", false, "reasoning", "redact"],
  ["on_response", false, "reasoning", "block"],
  ["on_stream_chunk", true, "reasoning_content", "redact"],
  ["on_stream_chunk", true, "reasoning_content", "block"],
  ["on_stream_chunk", true, "reasoning", "redact"],
  ["on_stream_chunk", true, "reasoning", "block"],
  ["on_stream_end", true, "reasoning_content", "redact"],
  ["on_stream_end", true, "reasoning_content", "block"],
] as const)(
  "property: Chat moderation (%s, stream=%s, field=%s, action=%s) never leaks unapproved reasoning",
  async (outputPolicy, stream, field, action) => {
    const upstreamConfig: DeclarativeProviderConfig = {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "none" },
      endpoints: { default: { path: "/v1/chat/completions" } },
      reasoning_field: field,
    };
    const wire = stream
      ? chatStream({ [field]: "classified secret", content: "normal answer" })
      : JSON.stringify({
          id: "chat_1",
          object: "chat.completion",
          model: "test-chat",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                [field]: "classified secret",
                content: "normal answer",
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 8, total_tokens: 13 },
        });
    const res = await invokeInference(wire, {
      operation: "chat",
      stream,
      upstreamConfig,
      outputPolicy,
      transformStreamContent: (text) =>
        action === "block"
          ? text.includes("secret")
            ? null
            : text
          : text.replaceAll("secret", "[redacted]"),
    });
    expect(res.finalized, res.wire).toEqual(["SETTLED"]);
    expect(res.wire).not.toContain("secret");
    if (action === "block") {
      expect(res.wire).toContain("content_blocked");
    } else {
      expect(res.wire).toContain("[redacted]");
      expect(res.wire).toContain("normal answer");
    }
  },
);

test("property: stream-prelude ignores error_rules targeting non-200 statuses on HTTP 200 fast SSE", async () => {
  const upstreamConfig: DeclarativeProviderConfig = {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    auth: { scheme: "none" },
    endpoints: { default: { path: "/v1/chat/completions" } },
    error_rules: [
      {
        when_http_status: [429],
        path: "error.code",
        equals: "rate_limited",
        retry_kind: "rate_limit",
      },
    ],
  };
  const res = await invokeInference(chatStream({ content: "fast ok" }), {
    operation: "chat",
    stream: true,
    fast: true,
    upstreamConfig,
  });
  expect(res.status, res.wire).toBe(200);
  expect(res.finalized).toEqual(["SETTLED"]);
  expect(res.wire).toContain("fast ok");
});

test("property: estimateStreamTokens passes identical JSON request text for string and Uint8Array bodies while skipping multipart Uint8Array", async () => {
  const payload = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hello" }] });
  const bytes = new TextEncoder().encode(payload);
  const seenRequests: (string | undefined)[] = [];
  const tokenizerPluginId = "66666666-6666-4666-8666-666666666666";
  const tokenizerBytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const tokenizerDigest = new Bun.CryptoHasher("sha256").update(tokenizerBytes).digest("hex");

  for (const [body, isMultipartOp] of [
    [payload, false],
    [bytes, false],
    [bytes, true],
  ] as const) {
    const snap = {
      revokedPlugins: new Set<string>(),
      plugins: new Map([
        [
          tokenizerPluginId,
          {
            id: tokenizerPluginId,
            name: "tok",
            version: "1",
            capability: "TOKENIZER",
            kind: "WASM",
            digest: tokenizerDigest,
            wasm_bytes: tokenizerBytes,
            webhook_config: null,
            provider_config: null,
            signature: null,
            signing_key_id: null,
            manifest: { tokenizer: { provider: "openai", upstream_model: "m", protocol: "chat" } },
            enabled: true,
            builtin: false,
          },
        ],
      ]),
    };
    const fakeExecutor = {
      compile: () => undefined,
      invoke: async (_id: string, _hook: string, inputBytes: Uint8Array) => {
        const parsed = JSON.parse(new TextDecoder().decode(inputBytes)) as { request?: string };
        seenRequests.push(parsed.request);
        return new TextEncoder().encode(JSON.stringify({ input_tokens: 7 }));
      },
    };
    const ctx = {
      request: {
        deps: {
          config: makeConfig(),
          metrics: { isAccessLogEnabled: false },
          snapshot: { pluginRevisionSignal: () => new AbortController().signal },
          getTokenizerExecutor: () => fakeExecutor,
        },
        snap,
        billingAccount: { id: "acct" },
        isMultipartOp,
      },
      candidate: {
        route: {
          upstream_model: "m",
          adapter_overrides: {
            tokenizer: { plugin_id: tokenizerPluginId, mode: "estimated_fallback" },
          },
        },
      },
      prepared: {
        resolvedProvider: { name: "openai" },
        upstreamProtocol: "chat",
        body,
      },
      pluginSignal: new AbortController().signal,
      telemetry: { noteTokenizer: () => undefined },
    } as unknown as AttemptResponse;
    const pending = estimateStreamTokens(
      ctx,
      { asciiChars: 5, nonAsciiChars: 0, chunks: 1 },
      undefined,
      false,
      false,
    );
    if (pending) await pending;
  }
  expect(seenRequests).toEqual([payload, payload]);
});

test("property: Gemini public ingress returns 400 invalid_request for every malformed encoding or unsupported RPC method", async () => {
  const runtime = createGatewayRuntime({ db: {} as never, config: makeConfig() });
  const badPaths = [
    "/v1beta/models/no-colon",
    "/v1beta/models/:generateContent",
    "/v1beta/models/%ZZ:generateContent",
    "/v1beta/models/%E0%A4%A:streamGenerateContent",
    "/v1beta/models/gemini-2.5-pro:countTokens",
    "/v1beta/models/gemini-2.5-pro:embedContent",
    "/v1beta/models/gemini-2.5-pro:batchEmbedContents",
    "/v1beta/models/gemini-2.5-pro:",
  ];
  for (const path of badPaths) {
    const resp = await runtime.publicApp.fetch(
      new Request(`http://gw.local${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
      }),
    );
    expect(resp.status, path).toBe(400);
    expect(await resp.json(), path).toMatchObject({ error: { status: "INVALID_ARGUMENT" } });
  }
  await runtime.close();
});
