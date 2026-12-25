import { describe, expect, test } from "bun:test";
import { compileProviderBinding, prepareUpstreamRequest, type RequestSigner } from "@gateway/ai";
import { completeDeclarativeProviderConfigSchema, providerNameSchema } from "@gateway/contracts";
import {
  PROVIDER_PRESETS,
  getProviderPreset,
  hasProviderPreset,
  listProviderPresets,
  resolveChannelProvider,
  resolveProvider,
} from "../index.ts";

const EXPECTED_28_KEYS = [
  "openai",
  "anthropic",
  "gemini",
  "xai",
  "mistral",
  "azure",
  "bedrock",
  "vertex",
  "deepseek",
  "qwen",
  "zhipu",
  "moonshot",
  "minimax",
  "volcengine",
  "siliconflow",
  "baichuan",
  "stepfun",
  "openrouter",
  "groq",
  "together",
  "fireworks",
  "cohere",
  "perplexity",
  "cerebras",
  "sambanova",
  "novita",
  "ollama",
  "openai_compatible",
];

const testSigner: RequestSigner = {
  staticHeader(auth) {
    if (auth.scheme === "bearer") {
      return { name: "authorization", value: "Bearer test-api-key", valid: true };
    }
    return {
      name: auth.header_name.toLowerCase(),
      value: `${auth.prefix ?? ""}test-api-key`,
      valid: true,
    };
  },
  async sign(auth, request) {
    if (auth.scheme === "azure_key") {
      request.headers.set("api-key", "test-azure-key");
      request.url.searchParams.set("api-version", auth.default_api_version ?? "2024-10-21");
      return;
    }
    if (auth.scheme === "aws_sigv4") {
      request.headers.set(
        "authorization",
        "AWS4-HMAC-SHA256 Credential=test/20261221/us-east-1/bedrock/aws4_request",
      );
      request.headers.set("x-amz-date", "20261221T000000Z");
      return;
    }
    if (auth.scheme === "gcp_vertex_oauth") {
      request.headers.set("authorization", "Bearer test-gcp-token");
      return;
    }
    request.headers.set("authorization", "Bearer test-api-key");
  },
};

describe("built-in declarative provider presets", () => {
  test("exposes all 28 unique declarative presets validating against completeDeclarativeProviderConfigSchema", () => {
    const presets = listProviderPresets();
    expect(presets).toHaveLength(28);
    expect(PROVIDER_PRESETS).toHaveLength(28);

    const keys = presets.map((preset) => preset.key);
    expect(new Set(keys).size).toBe(28);
    expect(keys).toEqual(EXPECTED_28_KEYS);

    for (const preset of presets) {
      expect(providerNameSchema.safeParse(preset.key).success, preset.key).toBe(true);
      expect(preset.display_name.length, preset.key).toBeGreaterThan(0);
      expect(preset.digest).toMatch(/^[a-f0-9]{64}$/);
      const parsedUrl = new URL(preset.default_base_url);
      expect(parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:", preset.key).toBe(
        true,
      );
      const parsedConfig = completeDeclarativeProviderConfigSchema.safeParse(preset.config);
      expect(parsedConfig.success, preset.key).toBe(true);
      expect(hasProviderPreset(preset.key)).toBe(true);
    }

    expect(getProviderPreset("openai-compatible")?.key).toBe("openai_compatible");
    expect(hasProviderPreset("openai-compatible")).toBe(true);
    expect(getProviderPreset("unknown-provider")).toBeNull();
  });

  test("preserves authentic auth, framing, endpoint, reasoning, and cache details on ported presets", () => {
    expect(getProviderPreset("bedrock")?.config.stream_framing).toBe("bedrock_eventstream");
    expect(getProviderPreset("bedrock")?.config.auth).toEqual({
      scheme: "aws_sigv4",
      service: "bedrock",
    });
    expect(getProviderPreset("vertex")?.config.auth).toEqual({ scheme: "gcp_vertex_oauth" });
    expect(getProviderPreset("azure")?.config.auth).toEqual({
      scheme: "azure_key",
      default_api_version: "2024-10-21",
    });
    expect(getProviderPreset("anthropic")?.config.extra_headers).toEqual({
      "anthropic-version": "2023-06-01",
    });
    expect(getProviderPreset("deepseek")?.config.usage_cache_partition).toEqual({
      hit_field: "prompt_cache_hit_tokens",
      miss_field: "prompt_cache_miss_tokens",
    });
    expect(getProviderPreset("qwen")?.config.endpoints.chat?.path).toBe(
      "/compatible-mode/v1/chat/completions",
    );
    expect(getProviderPreset("minimax")?.config.endpoints.chat?.path).toBe(
      "/v1/text/chatcompletion_v2",
    );
    expect(getProviderPreset("groq")?.config.endpoints.chat?.path).toBe(
      "/openai/v1/chat/completions",
    );
    expect(getProviderPreset("fireworks")?.config.endpoints.chat?.path).toBe(
      "/inference/v1/chat/completions",
    );
    expect(getProviderPreset("cohere")?.config.endpoints.rerank?.path).toBe("/v2/rerank");
    expect(getProviderPreset("perplexity")?.config.endpoints.chat?.path).toBe("/chat/completions");
    expect(getProviderPreset("openai")?.config.endpoints.batches?.path).toBe("/v1/batches");
    expect(getProviderPreset("openai")?.config.endpoints.files?.path).toBe("/v1/files");
    expect(getProviderPreset("openai_compatible")?.config.endpoints.batches?.path).toBe(
      "/v1/batches",
    );
    expect(getProviderPreset("openai_compatible")?.config.endpoints.files?.path).toBe("/v1/files");
  });

  test("resolveProvider round-trips all 28 presets through @gateway/ai prepareUpstreamRequest", async () => {
    const controller = new AbortController();
    for (const preset of PROVIDER_PRESETS) {
      const resolved = resolveChannelProvider(preset.key, {
        extra_headers: { "x-channel-tag": "canary" },
      });
      expect(resolved, preset.key).not.toBeNull();
      const binding = compileProviderBinding(resolved!.provider, {
        baseUrl: resolved!.baseUrl,
        upstreamModel: "test-model-v1",
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy: undefined,
      });
      const prepared = await prepareUpstreamRequest({
        binding,
        signer: testSigner,
        operation: "chat",
        clientBody: {
          model: "test-model-v1",
          messages: [{ role: "user", content: "hello" }],
          max_tokens: 64,
        },
        isStream: false,
        signal: controller.signal,
      });
      expect(prepared.url.origin, preset.key).toBe(new URL(preset.default_base_url).origin);
      const headerValue =
        prepared.headers instanceof Headers
          ? prepared.headers.get("x-channel-tag")
          : prepared.headers["x-channel-tag"];
      expect(headerValue, preset.key).toBe("canary");
      const rawBody =
        typeof prepared.body === "string" ? prepared.body : new TextDecoder().decode(prepared.body);
      expect(() => JSON.parse(rawBody), preset.key).not.toThrow();
    }

    expect(resolveProvider("nonexistent_vendor")).toBeNull();
    expect(resolveProvider("openai-compatible")?.name).toBe("openai_compatible");
  });
});
