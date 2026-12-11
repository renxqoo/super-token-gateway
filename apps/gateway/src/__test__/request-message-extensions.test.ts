import { expect, test } from "bun:test";
import {
  geminiOkBody,
  invokeInference,
  jsonBody,
  messagesOkBody,
} from "./proxy-response-harness.ts";

test("symptom: Chat message stepSeq prevents conversion before dispatch", async () => {
  const options = {
    upstreamKind: "anthropic" as const,
    requestPolicy: { conversion_mode: "compat" },
    customerRates: {
      input_tokens: { numerator: "100", denominator: "1" },
      output_tokens: { numerator: "300", denominator: "1" },
    },
    supplierRates: {
      input_tokens: { numerator: "50", denominator: "1" },
      output_tokens: { numerator: "150", denominator: "1" },
    },
  };
  const messages = [
    { role: "system", content: "Use the tool result." },
    { role: "user", content: "Read the balance" },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "balance", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "42" },
  ];
  const fields = {
    messages,
    tools: [{ type: "function", function: { name: "balance", parameters: { type: "object" } } }],
  };
  const baseline = await invokeInference(messagesOkBody, { ...options, fields });
  expect(baseline.status, baseline.wire).toBe(200);
  const result = await invokeInference(messagesOkBody, {
    ...options,
    fields: {
      ...fields,
      messages: messages.map((message, stepSeq) => ({
        ...message,
        stepSeq,
        clientContext: { seq: stepSeq },
      })),
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect([result.dispatches, result.holds, result.finalized]).toEqual([1, 1, ["SETTLED"]]);
  expect(result.dispatchedBodies).toEqual(baseline.dispatchedBodies);
  expect(result.requestedCustomerAtoms).toBe(baseline.requestedCustomerAtoms);
  expect(result.responseHeaders.get("x-gateway-dropped-fields")).toBe(
    "message.stepSeq,message.clientContext",
  );
});

test("symptom: request-level names on historical Chat messages cause conversion loss", async () => {
  const options = {
    upstreamKind: "anthropic" as const,
    upstreamModel: "selected-model",
    requestPolicy: { conversion_mode: "compat" },
  };
  const messages = [
    { role: "user", content: "What is the balance?" },
    { role: "assistant", content: "Let me check." },
    { role: "user", content: "Use the latest result." },
  ];
  const baseline = await invokeInference(messagesOkBody, { ...options, fields: { messages } });
  expect(baseline.status, baseline.wire).toBe(200);
  const result = await invokeInference(messagesOkBody, {
    ...options,
    fields: {
      messages: messages.map((message) =>
        message.role === "assistant"
          ? { ...message, model: "historical-model", temperature: 0.3, metadata: { turn: 1 } }
          : message,
      ),
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies).toEqual(baseline.dispatchedBodies);
  expect(JSON.parse(result.dispatchedBodies[0]!).model).toBe("selected-model");
  expect(result.responseHeaders.get("x-gateway-dropped-fields")).toBe(
    "message.model,message.temperature,message.metadata",
  );
});

test("symptom: Chat text annotations prevent dispatch and count against ingress TPM", async () => {
  const options = {
    accountTpm: 150,
    upstreamKind: "anthropic" as const,
    requestPolicy: { conversion_mode: "compat" },
  };
  const messages = [
    { role: "assistant", content: [{ type: "text", text: "Paris" }] },
    { role: "user", content: "Repeat it." },
  ];
  const baseline = await invokeInference(messagesOkBody, { ...options, fields: { messages } });
  expect(baseline.status, baseline.wire).toBe(200);
  const result = await invokeInference(messagesOkBody, {
    ...options,
    fields: {
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Paris",
              annotations: [
                {
                  type: "url_citation",
                  url: "https://example.com/article",
                  start_index: 0,
                  end_index: 5,
                  title: "history".repeat(125),
                },
              ],
              logprobs: [{ token: "Paris", logprob: -0.1 }],
            },
          ],
        },
        messages[1],
      ],
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies).toEqual(baseline.dispatchedBodies);
  expect(result.requestedCustomerAtoms).toBe(baseline.requestedCustomerAtoms);
  expect(result.responseHeaders.get("x-gateway-dropped-fields")).toBe(
    "content.annotations,content.logprobs",
  );
});

test.each([{ accountTpm: 150 }, { keyTpm: 150 }, { channelTpm: 150 }])(
  "symptom: a discarded message extension consumes TPM capacity under %j",
  async (limits) => {
    const fields = { messages: [{ role: "user", content: "OK?" }] };
    const options = {
      ...limits,
      upstreamKind: "anthropic" as const,
      requestPolicy: { conversion_mode: "compat" },
    };
    const baseline = await invokeInference(messagesOkBody, { ...options, fields });
    expect(baseline.status, baseline.wire).toBe(200);
    const withExtension = { messages: [{ ...fields.messages[0], uiState: "a".repeat(800) }] };
    const result = await invokeInference(messagesOkBody, { ...options, fields: withExtension });
    expect(result.status, result.wire).toBe(200);
    expect(result.dispatchedBodies).toEqual(baseline.dispatchedBodies);
  },
);

test("a native route counts client extensions it can send against account TPM", async () => {
  const options = { accountTpm: 150, requestPolicy: { conversion_mode: "compat" } };
  const fields = { messages: [{ role: "user", content: "OK?" }] };
  expect((await invokeInference(jsonBody, { ...options, fields })).status).toBe(200);
  const native = await invokeInference(jsonBody, {
    ...options,
    fields: { messages: [{ ...fields.messages[0], uiState: "a".repeat(800) }] },
  });
  expect(native.status).toBe(429);
  expect(native.wire).toContain("rate_limit_tpm");
  expect(native.dispatches).toBe(0);
});

test("symptom: an output-priced channel counts omitted metadata against channel TPM", async () => {
  const rates = { output_tokens: { numerator: "100", denominator: "1" } };
  const options = {
    channelTpm: 150,
    upstreamKind: "anthropic" as const,
    requestPolicy: { conversion_mode: "compat" },
    customerRates: rates,
    supplierRates: rates,
  };
  const message = { role: "user", content: "OK?" };
  const baseline = await invokeInference(messagesOkBody, {
    ...options,
    fields: { messages: [message] },
  });
  expect(baseline.status, baseline.wire).toBe(200);
  const result = await invokeInference(messagesOkBody, {
    ...options,
    fields: { messages: [{ ...message, uiState: "a".repeat(800) }] },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies).toEqual(baseline.dispatchedBodies);
});

test("a strict conversion backup cannot cause metadata to consume account TPM", async () => {
  const options = {
    accountTpm: 150,
    upstreamKind: "anthropic" as const,
    requestPolicy: { conversion_mode: "compat" },
    backupRequestPolicy: { conversion_mode: "strict" },
  };
  const result = await invokeInference(messagesOkBody, {
    ...options,
    fields: { messages: [{ role: "user", content: "OK?", uiState: "a".repeat(800) }] },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.responseHeaders.get("x-gateway-dropped-fields")).toBe("message.uiState");
});

test("symptom: metadata omitted by shared WASM conversion can exceed the input price ceiling", async () => {
  const options: Parameters<typeof invokeInference>[1] = {
    upstreamKind: "gemini",
    requestPolicy: { conversion_mode: "compat" },
    wasmConfig: {
      base_dialect: "gemini",
      usage_dialect: "gemini",
      auth: { scheme: "none" },
      hooks: ["adapt_request"],
    },
    wasmRequestTransform: (body: Record<string, unknown>) => body,
    customerRates: { input_tokens: { numerator: "1", denominator: "1" } },
    supplierRates: { input_tokens: { numerator: "1", denominator: "1" } },
  };
  const message = { role: "user", content: "What is the balance?" };
  const baseline = await invokeInference(geminiOkBody, {
    ...options,
    fields: { messages: [message] },
  });
  expect(baseline.status, baseline.wire).toBe(200);
  const extended = await invokeInference(geminiOkBody, {
    ...options,
    fields: { messages: [{ ...message, uiState: "z".repeat(4000) }] },
  });
  expect(extended.status, extended.wire).toBe(200);
  expect(extended.dispatchedBodies).toEqual(baseline.dispatchedBodies);
  expect(extended.requestedCustomerAtoms).toBe(baseline.requestedCustomerAtoms);
});

test("property: typed OpenAI content never discards a conflicting sibling before dispatch", async () => {
  const img = "https://example.invalid/chart.png";
  const cases = [
    [{ type: "text", text: "Describe the chart" }, { image_url: { url: img } }, "image_url"],
    [{ type: "text", text: "Describe the chart" }, { detail: "high" }, "detail"],
    [{ type: "image_url", image_url: { url: img } }, { text: "Read this too" }, "text"],
  ] as const;
  for (const mode of ["strict", "compat"] as const) {
    for (const [valid, conflicting, field] of cases) {
      const run = (part: unknown) =>
        invokeInference(messagesOkBody, {
          upstreamKind: "anthropic",
          requestPolicy: { conversion_mode: mode },
          fields: { messages: [{ role: "user", content: [part] }] },
        });
      const accepted = await run(valid);
      expect([accepted.status, accepted.holds, accepted.dispatches]).toEqual([200, 1, 1]);
      const rejected = await run({ ...valid, ...conflicting });
      expect(rejected.status, rejected.wire).toBe(422);
      expect(rejected.wire).toContain("content." + field);
      expect([rejected.holds, rejected.dispatches]).toEqual([0, 0]);
    }
  }
});

test("property: Gemini audio with the default user role reserves and dispatches like an explicit user turn", async () => {
  const data = "UklGRiQAAABXQVZFZm10IA==";
  const run = (role: string | null | undefined) =>
    invokeInference(jsonBody, {
      operation: "gemini",
      upstreamKind: "openai",
      overrides: { model_profile: { input_audio_formats: { chat: ["wav"] } } },
      fields: {
        contents: [
          {
            role,
            parts: [
              { text: "What did you hear?" },
              { inlineData: { mimeType: "audio/wav", data } },
            ],
          },
        ],
      },
    });
  const explicit = await run("user");
  expect([explicit.status, explicit.holds, explicit.dispatches]).toEqual([200, 1, 1]);
  for (const role of [undefined, null, ""]) {
    const implicit = await run(role);
    expect(implicit.status, implicit.wire).toBe(200);
    expect(implicit.dispatchedBodies).toEqual(explicit.dispatchedBodies);
    expect(implicit.requestedCustomerAtoms).toBe(explicit.requestedCustomerAtoms);
  }
  const model = await run("model");
  expect(model.status, model.wire).toBe(422);
  expect([model.holds, model.dispatches]).toEqual([0, 0]);
});
