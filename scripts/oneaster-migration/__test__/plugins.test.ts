import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import {
  bindingPartitionsCacheWrites,
  compileProviderBinding,
  evaluateErrorRules,
  planDeclarativeRequest,
  type DeclarativeProviderConfig,
  type ProviderAdapterOverrides,
} from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import { completeDeclarativeProviderConfigSchema } from "@gateway/contracts";
import {
  calculateCompiledCostAtoms,
  getCompiledPricing,
  quoteReservation,
  reservationTextTokens,
} from "@gateway/kernel";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import {
  classifyOneAsterChannel,
  deterministicUuid,
  modelContextSpec,
  parseOneAsterTextBillingExpr,
} from "../lib.ts";

function loadPluginConfig(relativePath: string): {
  name: string;
  version: string;
  config: DeclarativeProviderConfig;
} {
  const raw = JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8")) as {
    name: string;
    version: string;
    provider_config: unknown;
  };
  return {
    name: raw.name,
    version: raw.version,
    config: completeDeclarativeProviderConfigSchema.parse(
      raw.provider_config,
    ) as DeclarativeProviderConfig,
  };
}

function planDeclarativeWithPlugin(
  relativePath: string,
  baseUrl: string,
  upstreamModel: string,
  clientBody: Record<string, unknown>,
  options?: {
    operation?: Operation;
    isStream?: boolean;
    outputBound?: number;
    estimateInputTokens?: boolean;
    channelAdapterConfig?: ProviderAdapterOverrides;
  },
) {
  const { name, version, config } = loadPluginConfig(relativePath);
  const id = deterministicUuid(`test-plugin:${name}:${version}`);
  const resolved = resolvePinnedProviderPlugin(id, {
    plugins: new Map([
      [
        id,
        {
          id,
          name,
          version,
          capability: "PROVIDER",
          kind: "DECLARATIVE",
          provider_config: config,
          digest: "test",
          enabled: true,
          wasm_bytes: null,
          signature: null,
          signing_key_id: null,
          webhook_config: null,
          manifest: {},
        },
      ],
    ]),
  });
  if (!resolved) throw new Error(`Failed to resolve ${name}`);
  const binding = compileProviderBinding(resolved, {
    baseUrl,
    upstreamModel,
    channelAdapterConfig: options?.channelAdapterConfig ?? {},
    routeAdapterOverrides: {},
    requestPolicy: {},
  });
  const plan = planDeclarativeRequest({
    binding,
    signer: {
      staticHeader: (auth) => ({
        name: auth.scheme === "bearer" ? "authorization" : auth.header_name,
        value: auth.scheme === "bearer" ? "Bearer test-key" : "test-key",
        valid: true,
      }),
      async sign() {},
    },
    operation: options?.operation ?? "chat",
    clientBody,
    outputBound: options?.outputBound ?? 64,
    isStream: options?.isStream ?? false,
    ...(options?.estimateInputTokens !== undefined
      ? { estimateInputTokens: options.estimateInputTokens }
      : {}),
    tenantId: "tenant-test",
  });
  if (!plan || !("body" in plan)) throw new Error(`Failed to plan ${name}`);
  return plan;
}

function planWithPlugin(
  relativePath: string,
  baseUrl: string,
  upstreamModel: string,
  clientBody: Record<string, unknown>,
  options?: {
    operation?: Operation;
    isStream?: boolean;
    channelAdapterConfig?: ProviderAdapterOverrides;
  },
): Record<string, unknown> {
  const plan = planDeclarativeWithPlugin(relativePath, baseUrl, upstreamModel, clientBody, options);
  const bodyText = typeof plan.body === "string" ? plan.body : new TextDecoder().decode(plan.body);
  return JSON.parse(bodyText) as Record<string, unknown>;
}

test("symptom: HTTP 400 non-default temperature rejection on Claude 5/5.5 and gpt-6-sol is handled inside KIE and NewAPI provider plugins without route overrides", () => {
  const allManifests = [
    "../../../plugins/kie/kie-claude.plugin.json",
    "../../../plugins/kie/kie-responses.plugin.json",
    "../../../plugins/kie/kie-openai.plugin.json",
    "../../../plugins/new-api/new-api-anthropic.plugin.json",
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "../../../plugins/new-api/new-api-gemini.plugin.json",
  ];
  for (const path of allManifests) {
    expect(loadPluginConfig(path).config.base_dialect).toBeTruthy();
  }

  const chatInput = {
    model: "claude-haiku-5-5",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 64,
    temperature: 0.7,
    top_p: 0.9,
  };
  for (const pluginPath of [
    "../../../plugins/new-api/new-api-anthropic.plugin.json",
    "../../../plugins/kie/kie-claude.plugin.json",
  ]) {
    for (const model of [
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-opus-5",
    ]) {
      const outbound = planWithPlugin(pluginPath, "https://upstream.example.test", model, {
        ...chatInput,
        model,
      });
      expect(outbound.temperature).toBeUndefined();
      expect(outbound.top_p).toBeUndefined();
      expect(outbound.top_k).toBeUndefined();
    }
  }

  for (const pluginPath of [
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "../../../plugins/kie/kie-responses.plugin.json",
  ]) {
    const solOutbound = planWithPlugin(pluginPath, "https://upstream.example.test", "gpt-6-sol", {
      ...chatInput,
      model: "gpt-6-sol",
    });
    expect(solOutbound.temperature).toBeUndefined();
    expect(solOutbound.top_p).toBeUndefined();

    const sol61Outbound = planWithPlugin(
      pluginPath,
      "https://upstream.example.test",
      "gpt-6.1-sol",
      { ...chatInput, model: "gpt-6.1-sol" },
    );
    expect(sol61Outbound.temperature).toBe(0.7);
  }

  const kieOpenai = loadPluginConfig("../../../plugins/kie/kie-openai.plugin.json").config;
  const authMatch = evaluateErrorRules(
    200,
    { code: 401, msg: "ip rejected" },
    kieOpenai.error_rules ?? [],
  );
  expect(authMatch?.retry_kind).toBe("auth_error");
});

test("symptom: 1M context windows, Claude 1h cache write rates, NewAPI model_not_found route isolation, thinking alias, and OpenAI cache-write partitioning", () => {
  expect(modelContextSpec("claude-opus-5-5").contextLength).toBe(1_000_000);
  expect(modelContextSpec("claude-haiku-5-5").contextLength).toBe(1_000_000);
  expect(modelContextSpec("gpt-6.2-sol").contextLength).toBe(1_000_000);
  expect(modelContextSpec("gpt-6.1-terra").contextLength).toBe(1_000_000);
  expect(modelContextSpec("gpt-5.6").contextLength).toBe(1_000_000);

  const claudeOpus = parseOneAsterTextBillingExpr(
    'tier("base", p * 2.88 + c * 14.4 + cr * 0.144 + cc * 3.6)',
    1_000_000,
    64_000,
    { splitAnthropicCacheWriteTtl: true },
  );
  expect(claudeOpus.rates.cache_write_tokens).toBeUndefined();
  expect(claudeOpus.rates.cache_write_5m_tokens).toEqual({
    numerator: "3600000000000",
    denominator: "1",
  });
  expect(claudeOpus.rates.cache_write_1h_tokens).toEqual({
    numerator: "5760000000000",
    denominator: "1",
  });
  expect(claudeOpus.ceilings.cache_write_5m_tokens).toBe("1000000");
  expect(claudeOpus.ceilings.cache_write_1h_tokens).toBe("1000000");
  const opus1hUsdAtoms = calculateCompiledCostAtoms(
    {
      input_tokens: "2",
      output_tokens: "546",
      cached_input_tokens: "330223",
      cache_write_5m_tokens: "0",
      cache_write_1h_tokens: "2769",
    },
    getCompiledPricing({ currency: "USD", rates: claudeOpus.rates }),
  );
  expect(opus1hUsdAtoms).toBe(71_369_712_000_000_000n);

  const claudeHaiku = parseOneAsterTextBillingExpr(
    'len <= 100000 ? tier("base", p * 0.072 + c * 0.36 + cr * 0.0072 + cc * 0.09) : tier("context_over_100000", p * 0.36 + c * 1.8 + cr * 0.036 + cc * 0.45)',
    1_000_000,
    64_000,
    { splitAnthropicCacheWriteTtl: true },
  );
  expect(claudeHaiku.pricing_spec?.cliff?.driver).toEqual([
    "input_tokens",
    "cached_input_tokens",
    "cache_write_5m_tokens",
    "cache_write_1h_tokens",
  ]);
  expect(claudeHaiku.pricing_spec?.cliff?.tiers[1]?.rates.cache_write_1h_tokens).toEqual({
    numerator: "720000000000",
    denominator: "1",
  });

  for (const path of [
    "../../../plugins/new-api/new-api-anthropic.plugin.json",
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "../../../plugins/new-api/new-api-gemini.plugin.json",
  ]) {
    const cfg = loadPluginConfig(path).config;
    const match = evaluateErrorRules(
      503,
      { error: { code: "model_not_found", message: "No available channel" } },
      cfg.error_rules ?? [],
    );
    expect(match?.retry_kind).toBe("model_unavailable");
    expect(match?.health_scope).toBe("route");
  }

  for (const path of [
    "../../../plugins/new-api/new-api-anthropic.plugin.json",
    "../../../plugins/kie/kie-claude.plugin.json",
  ]) {
    const outbound = planWithPlugin(path, "https://upstream.example.test", "claude-haiku-5-5", {
      model: "claude-haiku-5-5",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 64,
      thinking: { type: "disabled" },
    });
    expect(outbound.thinking).toEqual({ type: "disabled" });
  }

  for (const path of [
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "../../../plugins/kie/kie-responses.plugin.json",
  ]) {
    const { name, version, config } = loadPluginConfig(path);
    const id = deterministicUuid(`partition-test:${name}:${version}`);
    const resolved = resolvePinnedProviderPlugin(id, {
      plugins: new Map([
        [
          id,
          {
            id,
            name,
            version,
            capability: "PROVIDER",
            kind: "DECLARATIVE",
            provider_config: config,
            digest: "test",
            enabled: true,
            wasm_bytes: null,
            signature: null,
            signing_key_id: null,
            webhook_config: null,
            manifest: {},
          },
        ],
      ]),
    });
    const binding = compileProviderBinding(resolved!, {
      baseUrl: "https://upstream.example.test",
      upstreamModel: "gpt-6.3-astra",
      channelAdapterConfig: {},
      routeAdapterOverrides: {},
      requestPolicy: {},
    });
    expect(bindingPartitionsCacheWrites(binding)).toBe(true);
  }
});

test("symptom: HTTP 402 full-context ceiling hold on inline image upload drops to wire_with_images across KIE and NewAPI provider plugins", () => {
  const tinyPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";
  const inlineDataUrl = `data:image/png;base64,${tinyPngBase64}`;

  const astraChatBody = {
    model: "gpt-6.3-astra",
    stream: true,
    max_tokens: 65_536,
    reasoning_effort: "medium",
    stream_options: { include_usage: true },
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "What is in this screenshot?" },
          { type: "image_url", image_url: { url: inlineDataUrl } },
        ],
      },
    ],
  };

  const astraPlan = planDeclarativeWithPlugin(
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "https://mi.oneaster.ai",
    "gpt-6.3-astra",
    astraChatBody,
    { operation: "chat", isStream: true, outputBound: 65_536, estimateInputTokens: true },
  );
  expect(astraPlan.inputMeasurement?.reservationBasis).toBe("wire_with_images");
  expect(astraPlan.inputMeasurement?.mediaEstimateTokens).toBe(36_000);

  const estimatedInputTokens = reservationTextTokens(astraPlan.inputMeasurement);
  expect(estimatedInputTokens).toBeDefined();
  expect(estimatedInputTokens!).toBeGreaterThan(36_000);
  expect(estimatedInputTokens!).toBeLessThan(37_000);

  const astraCard = parseOneAsterTextBillingExpr(
    'len <= 272000 ? tier("openai-standard", p * 8 + c * 40 + cr * 0.4 + cc * 10 + cc12h * 20) : tier("openai-long-context", p * 16 + c * 60 + cr * 0.8 + cc * 20 + cc12h * 40)',
    1_000_000,
    128_000,
  );
  const pointsRates = Object.fromEntries(
    Object.entries(astraCard.rates).map(([k, r]) => [
      k,
      { numerator: (BigInt(r.numerator) * 100n).toString(), denominator: r.denominator },
    ]),
  );
  const quote = quoteReservation(
    [
      {
        id: "astra-points",
        provider_id: "mi-oneaster",
        currency: "POINTS",
        basis: "PROVIDER_USAGE",
        rates: pointsRates,
        ceilings: astraCard.ceilings,
      },
    ],
    "POINTS",
    {
      estimatedInputTokens,
      visibleInputTokens: astraPlan.inputMeasurement?.visibleTokens,
    },
    65_536,
  );
  expect(quote.text_input_source).toBe("wire");
  expect(BigInt(quote.amount_atoms)).toBeLessThan(350_000_000_000_000_000_000n);

  const remoteImagePlan = planDeclarativeWithPlugin(
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "https://mi.oneaster.ai",
    "gpt-6.3-astra",
    {
      ...astraChatBody,
      messages: [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
        },
      ],
    },
    { operation: "chat", isStream: true, outputBound: 65_536, estimateInputTokens: true },
  );
  expect(remoteImagePlan.inputMeasurement?.reservationBasis).toBe("ceiling");

  const responsesImageBody = {
    model: "gpt-6-astra",
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "describe" },
          { type: "input_image", image_url: inlineDataUrl },
        ],
      },
    ],
  };
  for (const [pluginPath, baseUrl] of [
    ["../../../plugins/new-api/new-api-openai.plugin.json", "https://mi.oneaster.ai"],
    ["../../../plugins/kie/kie-responses.plugin.json", "https://api.kie.ai/codex"],
  ] as const) {
    const respPlan = planDeclarativeWithPlugin(
      pluginPath,
      baseUrl,
      "gpt-6-astra",
      responsesImageBody,
      { operation: "responses", isStream: true, outputBound: 4096, estimateInputTokens: true },
    );
    expect(respPlan.inputMeasurement?.reservationBasis).toBe("wire_with_images");
    expect(respPlan.inputMeasurement?.mediaEstimateTokens).toBe(36_000);
  }

  const claudeImageBody = {
    model: "claude-opus-5-5",
    max_tokens: 1024,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "describe" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: tinyPngBase64 },
          },
        ],
      },
    ],
  };
  for (const [pluginPath, baseUrl] of [
    ["../../../plugins/new-api/new-api-anthropic.plugin.json", "https://ai.tianshuapi.com"],
    ["../../../plugins/kie/kie-claude.plugin.json", "https://api.kie.ai/claude"],
  ] as const) {
    const claudePlan = planDeclarativeWithPlugin(
      pluginPath,
      baseUrl,
      "claude-opus-5-5",
      claudeImageBody,
      { operation: "messages", isStream: true, outputBound: 1024, estimateInputTokens: true },
    );
    expect(claudePlan.inputMeasurement?.reservationBasis).toBe("wire_with_images");
    expect(claudePlan.inputMeasurement?.mediaEstimateTokens).toBe(4_787);
  }

  const geminiNativePlan = planDeclarativeWithPlugin(
    "../../../plugins/new-api/new-api-gemini.plugin.json",
    "https://mi.oneaster.ai",
    "gemini-4-hydrogen",
    {
      contents: [
        {
          role: "user",
          parts: [
            { text: "describe" },
            { inlineData: { mimeType: "image/png", data: tinyPngBase64 } },
          ],
        },
      ],
    },
    { operation: "gemini", isStream: true, outputBound: 1024, estimateInputTokens: true },
  );
  expect(geminiNativePlan.inputMeasurement?.reservationBasis).toBe("wire_with_images");
  expect(geminiNativePlan.inputMeasurement?.mediaEstimateTokens).toBe(3_354);

  const kieGeminiPlan = planDeclarativeWithPlugin(
    "../../../plugins/kie/kie-openai.plugin.json",
    "https://api.kie.ai/gemini-4-carbon-openai",
    "gemini-4-carbon",
    {
      model: "gemini-4-carbon",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "describe" },
            { type: "image_url", image_url: { url: inlineDataUrl } },
          ],
        },
      ],
    },
    { operation: "chat", isStream: true, outputBound: 1024, estimateInputTokens: true },
  );
  expect(kieGeminiPlan.inputMeasurement?.reservationBasis).toBe("wire_with_images");
  expect(kieGeminiPlan.inputMeasurement?.mediaEstimateTokens).toBe(3_354);
});

test("symptom: HTTP 400 reasoning_effort=none on MI GPT-6.3 Astra channel is stripped via channel adapter_config without targeting model names in plugin", () => {
  const astraChannel = classifyOneAsterChannel({
    id: 25,
    type: 60,
    status: 1,
    name: "MI GPT-6.3 Astra 2026-12-14",
    base_url: "https://mi.oneaster.ai",
    models: "gpt-6.3-astra",
    settings: null,
  });
  expect(astraChannel.adapterConfig).toEqual({
    request_transforms: [
      { op: "delete_if_equals", path: "reasoning_effort", value: "none" },
      { op: "delete_if_equals", path: "reasoning.effort", value: "none" },
    ],
  });

  const generalGptChannel = classifyOneAsterChannel({
    id: 22,
    type: 1,
    status: 1,
    name: "mi-oneaster-gpt",
    base_url: "https://mi.oneaster.ai",
    models: "gpt-6.1-sol,gpt-6-sol",
    settings: null,
  });
  expect(generalGptChannel.adapterConfig).toEqual({});

  const chatNoneBody = planWithPlugin(
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "https://mi.oneaster.ai",
    "gpt-6.3-astra",
    {
      model: "gpt-6.3-astra",
      stream: true,
      reasoning_effort: "none",
      messages: [{ role: "user", content: "hi" }],
    },
    { operation: "chat", isStream: true, channelAdapterConfig: astraChannel.adapterConfig },
  );
  expect(chatNoneBody.reasoning_effort).toBeUndefined();

  const chatMediumBody = planWithPlugin(
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "https://mi.oneaster.ai",
    "gpt-6.3-astra",
    {
      model: "gpt-6.3-astra",
      stream: true,
      reasoning_effort: "medium",
      messages: [{ role: "user", content: "hi" }],
    },
    { operation: "chat", isStream: true, channelAdapterConfig: astraChannel.adapterConfig },
  );
  expect(chatMediumBody.reasoning_effort).toBe("medium");

  const responsesNoneBody = planWithPlugin(
    "../../../plugins/new-api/new-api-openai.plugin.json",
    "https://mi.oneaster.ai",
    "gpt-6.3-astra",
    {
      model: "gpt-6.3-astra",
      stream: true,
      reasoning: { effort: "none" },
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
    },
    { operation: "responses", isStream: true, channelAdapterConfig: astraChannel.adapterConfig },
  ) as { reasoning?: { effort?: string } };
  expect(responsesNoneBody.reasoning?.effort).toBeUndefined();
});
