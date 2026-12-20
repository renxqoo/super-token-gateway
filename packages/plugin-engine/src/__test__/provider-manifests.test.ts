import { expect, test } from "bun:test";
import {
  bindingPartitionsCacheWrites,
  compileProviderBinding,
  evaluateErrorRules,
  planDeclarativeRequest,
  type DeclarativeProviderConfig,
} from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import { completeDeclarativeProviderConfigSchema } from "@gateway/contracts";
import kieClaude from "../../../../plugins/kie/kie-claude.plugin.json";
import kieChat from "../../../../plugins/kie/kie-openai.plugin.json";
import kieResponses from "../../../../plugins/kie/kie-responses.plugin.json";
import anthropic from "../../../../plugins/new-api/new-api-anthropic.plugin.json";
import gemini from "../../../../plugins/new-api/new-api-gemini.plugin.json";
import openai from "../../../../plugins/new-api/new-api-openai.plugin.json";

type Manifest = { name: string; version: string; provider_config: unknown };

function config(plugin: Manifest) {
  return completeDeclarativeProviderConfigSchema.parse(
    plugin.provider_config,
  ) as DeclarativeProviderConfig;
}

function bind(plugin: Manifest, upstreamModel: string) {
  return compileProviderBinding(
    {
      source: "db_pinned",
      plugin_id: "00000000-0000-0000-0000-000000000001",
      name: plugin.name,
      version: plugin.version,
      kind: "DECLARATIVE",
      config: config(plugin),
    },
    {
      baseUrl: "https://upstream.example.test",
      upstreamModel,
      channelAdapterConfig: {},
      routeAdapterOverrides: {},
      requestPolicy: {},
    },
  );
}

function request(
  plugin: Manifest,
  model: string,
  operation: Operation,
  input: Record<string, unknown>,
) {
  const plan = planDeclarativeRequest({
    binding: bind(plugin, model),
    signer: {
      staticHeader: (auth) => ({
        name: auth.scheme === "bearer" ? "authorization" : auth.header_name,
        value: "test",
        valid: true,
      }),
      async sign() {},
    },
    operation,
    clientBody: { model, ...input },
    outputBound: 64,
    isStream: false,
    estimateInputTokens: true,
    tenantId: "test",
  });
  if (!plan || !("body" in plan)) throw new Error("Expected a provider request");
  const text = typeof plan.body === "string" ? plan.body : new TextDecoder().decode(plan.body);
  return { body: JSON.parse(text), measurement: plan.inputMeasurement };
}

const chat = { messages: [{ role: "user", content: "hello" }], max_tokens: 64 };

for (const plugin of [kieClaude, anthropic]) {
  test.each(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5"])(
    plugin.name + " must drop sampling parameters rejected by %s",
    (model) => {
      const input = { ...chat, temperature: 0.7, top_p: 0.8, top_k: 10 };
      const { body } = request(plugin, model, "messages", input);
      expect(body.messages).toHaveLength(1);
      for (const name of ["temperature", "top_p", "top_k"]) expect(body).not.toHaveProperty(name);
      expect(request(plugin, "other-model", "messages", input).body).toMatchObject({
        temperature: 0.7,
        top_p: 0.8,
        top_k: 10,
      });
    },
  );

  test(plugin.name + " must preserve disabled thinking across Chat conversion", () => {
    const { body } = request(plugin, "claude-haiku-5-5", "chat", {
      ...chat,
      thinking: { type: "disabled" },
    });
    expect(body.thinking).toEqual({ type: "disabled" });
  });
}

for (const plugin of [kieResponses, openai]) {
  test(plugin.name + " must remove unsupported sampling only for the selected GPT model", () => {
    const input = { ...chat, temperature: 0.7, top_p: 0.9 };
    const { body } = request(plugin, "gpt-6-sol", "chat", input);
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
    expect(request(plugin, "gpt-6.1-sol", "chat", input).body).toMatchObject({
      temperature: 0.7,
      top_p: 0.9,
    });
  });

  test(plugin.name + " declares cache writes for input reservation", () => {
    expect(bindingPartitionsCacheWrites(bind(plugin, "gpt-6-sol"))).toBe(true);
  });
}

for (const plugin of [kieChat, kieClaude, kieResponses]) {
  test(
    plugin.name + " must distinguish errors wrapped in HTTP 200 from a successful response",
    () => {
      const rules = config(plugin).error_rules ?? [];
      const classify = (code: number) =>
        evaluateErrorRules(200, { code, msg: "status" }, rules)?.retry_kind;
      expect(classify(200)).toBeUndefined();
      expect(classify(401)).toBe("auth_error");
      expect(classify(429)).toBe("rate_limit");
      expect(classify(503)).toBe("retryable");
      expect(classify(400)).toBe("client_error");
    },
  );
}

for (const plugin of [openai, anthropic, gemini]) {
  test.each([404, 503])(
    plugin.name + " missing model on HTTP %i must only isolate its route",
    (status) => {
      const rules = config(plugin).error_rules ?? [];
      const classify = (code: string) => evaluateErrorRules(status, { error: { code } }, rules);
      expect(classify("model_not_found")).toMatchObject({
        retry_kind: "model_unavailable",
        health_scope: "route",
      });
      expect(classify("other_error")?.health_scope).not.toBe("route");
    },
  );
}

test("Gemini 4 must reject unsupported thinking budgets but allow a thinking level", () => {
  const plan = (thinkingConfig: Record<string, unknown>) =>
    request(gemini, "gemini-4-carbon", "gemini", {
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      generationConfig: { thinkingConfig },
    });
  expect(plan({ thinkingLevel: "LOW" }).body.generationConfig.thinkingConfig.thinkingLevel).toBe(
    "LOW",
  );
  expect(() => plan({ thinkingBudget: 1024 })).toThrow(
    expect.objectContaining({ code: "unsupported_capability" }),
  );
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
const dataUrl = "data:image/png;base64," + png;
const messages = (part: unknown) => ({
  messages: [{ role: "user", content: [{ type: "text", text: "describe" }, part] }],
  max_tokens: 64,
});
const imageChat = (url: string) => messages({ type: "image_url", image_url: { url } });
const imageMessages = messages({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: png },
});
const imageResponses = {
  input: [{ role: "user", content: [{ type: "input_image", image_url: dataUrl }] }],
};
const imageGemini = {
  contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: png } }] }],
};
for (const [plugin, operation, model, input, tokens] of [
  [openai, "chat", "gpt-6-sol", imageChat(dataUrl), 36000],
  [openai, "responses", "gpt-6-sol", imageResponses, 36000],
  [kieResponses, "responses", "gpt-6-sol", imageResponses, 36000],
  [kieChat, "chat", "gemini-4-carbon", imageChat(dataUrl), 3354],
  [anthropic, "messages", "claude-opus-5-5", imageMessages, 4787],
  [kieClaude, "messages", "claude-opus-5-5", imageMessages, 4787],
  [gemini, "gemini", "gemini-4-carbon", imageGemini, 3354],
] as const) {
  test(
    plugin.name + " " + operation + " inline image must not reserve the full context window",
    () => {
      expect(request(plugin, model, operation, input).measurement).toMatchObject({
        reservationBasis: "wire_with_images",
        mediaEstimateTokens: tokens,
      });
    },
  );
}

test("remote image URLs still use the full ceiling when image size is unknown", () => {
  const { measurement } = request(
    openai,
    "gpt-6-sol",
    "chat",
    imageChat("https://example.test/sample.png"),
  );
  expect(measurement?.reservationBasis).toBe("ceiling");
});
