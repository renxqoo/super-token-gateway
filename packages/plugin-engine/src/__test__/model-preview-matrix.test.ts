import { expect, test } from "bun:test";
import { previewProviderRequest } from "@gateway/ai";
import { listBuiltinProviders, resolveProviderPlugin } from "../index.ts";

const prompt = "模型兼容🙂";
const message = { role: "user", content: prompt };
const inputs = {
  chat: { messages: [message] },
  responses: { input: prompt },
  messages: { messages: [message], max_tokens: 256 },
  gemini: { contents: [{ role: "user", parts: [{ text: prompt }] }] },
};

test.each(listBuiltinProviders().map(({ name }) => name))(
  "property: %s preserves a prompt and respects its streaming usage capability across client protocols",
  async (name) => {
    const resolved = resolveProviderPlugin(name, null, null)!;
    if (resolved.kind !== "DECLARATIVE") throw new Error("Expected a declarative provider");
    const models = Object.keys(resolved.config.model_profiles ?? {});
    for (const upstreamModel of models.length ? models : ["test-model"]) {
      for (const operation of ["chat", "responses", "messages", "gemini"] as const) {
        for (const stream of [true, false]) {
          const request = await previewProviderRequest({
            resolved,
            baseUrl: "https://provider.example.test",
            operation,
            upstreamModel,
            stream,
            clientBody: inputs[operation],
            outputBound: 2048,
          });
          const protocol = request.parameter_compatibility?.upstream_protocol;
          const { body, url } = request.prepared_request;
          const label = JSON.stringify({ upstreamModel, operation, stream, protocol, body, url });
          expect(JSON.stringify(body).split(prompt).length, label).toBe(2);
          if (protocol === "gemini") {
            const resource = upstreamModel.startsWith("models/")
              ? upstreamModel
              : "models/" + upstreamModel;
            expect(new URL(url).pathname, label).toEndWith(
              "/" + resource + (stream ? ":streamGenerateContent" : ":generateContent"),
            );
            expect(body, label).not.toHaveProperty("stream");
          } else if (name === "bedrock") {
            expect(new URL(url).pathname, label).toEndWith(
              stream ? "/invoke-with-response-stream" : "/invoke",
            );
            expect(body, label).not.toHaveProperty("stream");
          } else if (stream) expect(body.stream, label).toBe(true);
          if (protocol === "chat") {
            if (stream && resolved.config.include_stream_usage_option === true)
              expect(body.stream_options, label).toMatchObject({ include_usage: true });
            if (!stream || resolved.config.include_stream_usage_option === false)
              expect(body, label).not.toHaveProperty("stream_options");
          }
        }
      }
    }
  },
);

type ClientProtocol = keyof typeof inputs;
type Payload = Record<string, unknown>;

function profiledModels(provider: string) {
  const resolved = resolveProviderPlugin(provider, null, null)!;
  if (resolved.kind !== "DECLARATIVE") throw new Error("Expected a declarative provider");
  return Object.keys(resolved.config.model_profiles ?? {}).flatMap((model) =>
    [true, false].map((stream) => ({ provider, model, stream })),
  );
}

function previewCase({ provider, model, stream }: ReturnType<typeof profiledModels>[number]) {
  const resolved = resolveProviderPlugin(provider, null, null)!;
  return async (
    operation: ClientProtocol,
    fields: Payload,
    expected: Payload | "unsupported_capability" | "conversion_loss",
  ) => {
    const label = JSON.stringify({ provider, model, stream, operation, fields });
    const preview = previewProviderRequest({
      resolved,
      operation,
      clientBody: { ...inputs[operation], ...fields },
      stream,
      outputBound: 8192,
      upstreamModel: model,
      baseUrl: "https://provider.example.test",
    });
    if (typeof expected === "string") {
      await expect(preview, label).rejects.toMatchObject({ status: 422, code: expected });
    } else {
      const {
        prepared_request: { body },
      } = await preview;
      expect(body, label).toMatchObject(expected);
    }
  };
}

test.each([...profiledModels("gemini"), ...profiledModels("vertex")])(
  "property: $provider $model preserves low effort and native disable rules (stream=$stream)",
  async (row) => {
    const verify = previewCase(row);
    const model = row.model.replace(/^models\//, "");
    const thinkingConfig = model.startsWith("gemini-2.5-")
      ? { thinkingBudget: 1024 }
      : { thinkingLevel: "LOW" };
    const low = { generationConfig: { thinkingConfig } };
    await verify("chat", { reasoning_effort: "low" }, low);
    await verify("responses", { reasoning: { effort: "low" } }, low);
    await verify("gemini", low, low);
    const canDisable = model === "gemini-2.5-flash" || model === "gemini-2.5-flash-lite";
    const native = { generation_config: { thinking_config: { thinking_budget: 0 } } };
    await verify("gemini", native, canDisable ? native : "unsupported_capability");
    await verify(
      "chat",
      { reasoning_effort: "none" },
      canDisable
        ? { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }
        : "conversion_loss",
    );
  },
);

test.each(profiledModels("openai"))(
  "property: $model applies the same effort and sampling constraints to Chat and Responses (stream=$stream)",
  async (row) => {
    const verify = previewCase(row);
    const gpt52 = row.model.startsWith("gpt-5.2");
    for (const protocol of ["chat", "responses"] as const) {
      for (const level of ["low", "xhigh", "none"]) {
        const effort =
          protocol === "chat" ? { reasoning_effort: level } : { reasoning: { effort: level } };
        const supported = gpt52 || (row.model.startsWith("o3") && level === "low");
        await verify(protocol, effort, supported ? effort : "unsupported_capability");
        if (gpt52) {
          const sample = { ...effort, temperature: 0.3 };
          await verify(protocol, sample, level === "none" ? sample : "unsupported_capability");
        }
      }
    }
  },
);

test.each(profiledModels("anthropic"))(
  "property: $model preserves adaptive thinking and rejects incompatible sampling (stream=$stream)",
  async (row) => {
    const verify = previewCase(row);
    const adaptive = { thinking: { type: "adaptive" }, output_config: { effort: "high" } };
    await verify("messages", adaptive, adaptive);
    for (const fields of [{ temperature: 0.7 }, { thinking: { type: "disabled" } }]) {
      await verify(
        "messages",
        fields,
        row.model === "claude-opus-5-5" ? "unsupported_capability" : fields,
      );
    }
  },
);

test.each(profiledModels("deepseek"))(
  "property: $model normalizes thinking aliases only when supported (stream=$stream)",
  async (row) => {
    const verify = previewCase(row);
    const disabled = { thinking: { type: "disabled" } };
    for (const fields of [disabled, { reasoning_effort: "none" }]) {
      await verify(
        "chat",
        fields,
        row.model === "deepseek-reasoner" ? "unsupported_capability" : disabled,
      );
    }
    const enabled = { thinking: { type: "enabled" } };
    await verify("chat", enabled, enabled);
  },
);
