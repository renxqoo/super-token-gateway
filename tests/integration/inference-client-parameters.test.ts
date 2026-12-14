import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import type { InferenceRequestLog } from "@gateway/ledger";
import {
  chatRequest,
  db,
  makeConfig,
  registerBillingFixture,
  seed,
} from "./adversarial-billing-fixture.ts";

registerBillingFixture();

test("a supplier 503 loses the original client parameters before dispatch", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.error() });
  try {
    await runtime.start();
    const { call, customer, channel, key } = await seed(runtime, upstream.url.origin);
    const model = "unfunded-log";
    const supplier = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      rates: { output_tokens: { numerator: "100000", denominator: "1" } },
      ceilings: { output_tokens: "16384" },
    });
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      max_output_tokens: 16384,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: customer.id,
      cost_version_id: supplier.id,
    });
    const response = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "private-message" }],
        tools: [
          { type: "function", function: { name: "private_tool", parameters: { type: "object" } } },
        ],
        tool_choice: "auto",
        max_tokens: 16384,
        temperature: 0,
        top_p: 0.75,
        stream_options: { include_usage: false },
        stop: ["private-stop"],
        user: "private-user",
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "supplier_insufficient_balance" },
    });
    const id = response.headers.get("x-request-id");
    const page = await call("GET", `/internal/v1/request-logs?request_id=${id}`);
    const [entry] = page.items as InferenceRequestLog[];
    expect(entry?.diagnostics?.client_parameters).toEqual({
      stream: true,
      max_tokens: 16384,
      temperature: 0,
      top_p: 0.75,
      "stream_options.include_usage": false,
    });
    const detail = await call("GET", `/internal/v1/requests/${id}`);
    expect(detail).toMatchObject({
      hold: null,
      diagnostics: {
        request: { status: 503, client_parameters: { max_tokens: 16384, stream: true } },
        attempts: [{ dispatch: "not_sent" }],
      },
    });
    expect(JSON.stringify([page, detail])).not.toContain("private");
  } finally {
    await runtime.close();
    upstream.stop(true);
  }
});

test("client parameters keep only known scalar paths and never copy content or inferred defaults", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const { call, key } = await seed(runtime, "http://127.0.0.1:9088");
    const cases = [
      {
        path: "/v1/completions",
        params: { prompt: "private-prompt", suffix: "private-suffix", max_tokens: 16, seed: 0 },
        expected: { max_tokens: 16, seed: 0 },
      },
      {
        path: "/v1/responses",
        params: {
          input: [{ type: "function_call", name: "private-tool", arguments: "private-args" }],
          instructions: "private-instructions",
          client_metadata: { temperature: 1, name: "private-client" },
          reasoning: { effort: "high", summary: "private-summary" },
          text: { format: { type: "json_schema", schema: { title: "private-schema" } } },
          max_output_tokens: 512,
          store: false,
        },
        expected: {
          "reasoning.effort": "high",
          "text.format.type": "json_schema",
          max_output_tokens: 512,
          store: false,
        },
      },
      {
        path: "/v1beta/models/missing-model:streamGenerateContent?alt=sse",
        params: {
          contents: [{ parts: [{ text: "private-prompt" }] }],
          generationConfig: {
            maxOutputTokens: 128,
            topK: 3,
            stopSequences: ["private-stop"],
            thinkingConfig: { thinkingBudget: 64 },
          },
        },
        expected: {
          "generationConfig.maxOutputTokens": 128,
          "generationConfig.topK": 3,
          "generationConfig.thinkingConfig.thinkingBudget": 64,
        },
      },
      {
        path: "/v1/chat/completions",
        params: {
          messages: [{ role: "user", content: "private-message", max_tokens: 123 }],
          tool_calls: [{ function: { name: "private-call", arguments: "private-arguments" } }],
          tool: { name: "private-tool" },
          tool_choice: { type: "function", function: { name: "private-function" } },
          temperature: "private-temperature",
          max_tokens: { value: 256, note: "private-body" },
          top_p: ["private-sampling"],
          stream: "private-stream",
          reasoning_effort: "private-effort",
          response_format: { type: "private-format" },
          "private-key": 12,
          "reasoning.effort": "low",
          metadata: { max_tokens: 124 },
        },
        expected: undefined,
      },
    ];
    for (const { path, params, expected } of cases) {
      const result = await runtime.fetchPublic(
        new Request(`http://gateway.local${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "missing-model", ...params }),
        }),
      );
      expect(result.status, path).toBe(404);
      const id = result.headers.get("x-request-id");
      const page = await call("GET", `/internal/v1/request-logs?request_id=${id}`);
      const [entry] = page.items as InferenceRequestLog[];
      expect(entry?.status, path).toBe(404);
      expect(entry?.diagnostics?.client_parameters, path).toEqual(expected);
      expect(JSON.stringify(page), path).not.toContain("private");
    }
  } finally {
    await runtime.close();
  }
});
