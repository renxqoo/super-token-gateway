import { completeDeclarativeProviderConfigSchema } from "@gateway/contracts";
import { expect, test } from "bun:test";
import minimaxOpenai from "../../../../plugins/minimax/minimax-openai.plugin.json";
import { getBuiltinProvider, resolveProviderPlugin } from "../index.ts";
import {
  backfillMissingReasoningOnToolTurns,
  countImageArtifacts,
  compileProviderBinding,
  createProviderUnaryBody,
  prepareUpstreamRequest,
  evaluateErrorRules,
  interpretAsyncTaskPoll,
  mergeAdapterOverrides,
  mergeOverridesForResolved,
  observeProviderResponse,
  prepareProviderPayload,
  providerTaskQueryError,
  stripCustomToolType,
  type DeclarativeProvider,
  type DeclarativeProviderConfig,
} from "@gateway/ai";

test("symptom: mid-session switch from MiniMax to DeepSeek fails with 400 when assistant tool turn omits reasoning_content", () => {
  expect(getBuiltinProvider("deepseek")?.version).toBe("1.6.0");
  const deepseek = resolveProviderPlugin("deepseek", null, null)!;
  if (deepseek.kind !== "DECLARATIVE") throw new Error("Expected declarative deepseek");
  const merged = mergeAdapterOverrides(deepseek.config);
  const clientBody = {
    model: "deepseek-flash",
    messages: [
      { role: "user", content: "Read file A" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "read", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "ok" },
      {
        role: "assistant",
        reasoning_content: "existing reasoning",
        content: null,
        tool_calls: [
          { id: "call_2", type: "function", function: { name: "read", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "call_2", content: "done" },
    ],
  };
  const { payload } = prepareProviderPayload({
    resolved: deepseek,
    merged,
    operation: "chat",
    upstreamProtocol: "chat",
    upstreamModel: "deepseek-flash",
    clientBody,
    isStream: false,
  });
  const messages = payload.messages as Record<string, unknown>[];
  expect(messages[1]?.reasoning_content).toBe("");
  expect(messages[3]?.reasoning_content).toBe("existing reasoning");
  expect((clientBody.messages[1] as Record<string, unknown>).reasoning_content).toBeUndefined();
});

test("symptom: mid-session switch to DeepSeek Anthropic fails when tool_use turn omits thinking block", () => {
  const payload: Record<string, unknown> = {
    model: "deepseek-flash",
    messages: [
      { role: "user", content: [{ type: "text", text: "Check tests" }] },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "bash", input: { cmd: "ls" } }],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }],
      },
    ],
  };
  backfillMissingReasoningOnToolTurns(payload, "messages");
  const assistant = (payload.messages as Record<string, unknown>[])[1]!;
  expect(assistant.content).toEqual([
    { type: "thinking", thinking: "" },
    { type: "tool_use", id: "toolu_1", name: "bash", input: { cmd: "ls" } },
  ]);

  const disabledPayload: Record<string, unknown> = {
    model: "deepseek-flash",
    thinking: { type: "disabled" },
    messages: [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "bash", input: {} }],
      },
    ],
  };
  backfillMissingReasoningOnToolTurns(disabledPayload, "messages");
  expect(
    ((disabledPayload.messages as Record<string, unknown>[])[0]!.content as unknown[]).length,
  ).toBe(1);
});

test("cross-protocol Messages to DeepSeek Chat preserves reasoning_content when reasoning_field is configured", () => {
  const deepseek = resolveProviderPlugin("deepseek", null, null)!;
  if (deepseek.kind !== "DECLARATIVE") throw new Error("Expected declarative deepseek");
  const merged = mergeAdapterOverrides(deepseek.config);
  const { payload } = prepareProviderPayload({
    resolved: deepseek,
    merged,
    operation: "messages",
    upstreamProtocol: "chat",
    upstreamModel: "deepseek-flash",
    clientBody: {
      model: "deepseek-flash",
      max_tokens: 256,
      messages: [
        { role: "user", content: "Check weather" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Need to query weather API", signature: "sig_1" },
            { type: "tool_use", id: "toolu_w", name: "weather", input: { city: "SH" } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_w", content: "Sunny 24C" }],
        },
      ],
    },
    isStream: false,
    conversionMode: "compat",
  });
  const messages = payload.messages as Record<string, unknown>[];
  expect(messages[1]).toMatchObject({
    role: "assistant",
    reasoning_content: "Need to query weather API",
  });
});

test("stripCustomToolType removes Anthropic type=custom without mutating other tool types", () => {
  const payload: Record<string, unknown> = {
    tools: [
      { type: "custom", name: "read", input_schema: { type: "object" } },
      { type: "web_search_20250305", name: "web_search" },
    ],
  };
  stripCustomToolType(payload, "messages");
  expect(payload.tools).toEqual([
    { name: "read", input_schema: { type: "object" } },
    { type: "web_search_20250305", name: "web_search" },
  ]);
});

async function renderSpeech(
  provider: DeclarativeProvider,
  upstreamModel: string,
  clientBody: Record<string, unknown>,
  response: Record<string, unknown>,
) {
  const binding = compileProviderBinding(provider, {
    upstreamModel,
    baseUrl: "https://provider.example",
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  const request = await prepareUpstreamRequest({
    binding,
    operation: "speech",
    clientBody,
    isStream: false,
    signer: { staticHeader: () => null, async sign() {} },
    signal: new AbortController().signal,
  });
  const unary = createProviderUnaryBody(request, response, clientBody);
  return unary.render("speech", upstreamModel, unary.readUsage()).binaryResponse;
}

test("declarative MiniMax plugin translates OpenAI TTS, Video, and Image payloads, pricing attributes, and hex speech audio", async () => {
  const provider: DeclarativeProvider = {
    source: "db_pinned",
    plugin_id: "00000000-0000-0000-0000-000000000001",
    name: minimaxOpenai.name,
    version: minimaxOpenai.version,
    kind: "DECLARATIVE",
    config: parsedProviderConfig(minimaxOpenai.provider_config),
  };
  const merged = mergeOverridesForResolved(provider, "Speech-2.8-HD");

  const ttsClientBody: Record<string, unknown> = {
    model: "Speech-2.8-HD",
    input: "你好，世界",
    voice: "nova",
    response_format: "mp3",
    speed: 1.2,
  };
  const ttsPrepared = prepareProviderPayload({
    resolved: provider,
    merged,
    operation: "speech",
    upstreamProtocol: null,
    upstreamModel: "Speech-2.8-HD",
    clientBody: ttsClientBody,
    isStream: false,
    projectPricingInput: true,
  });
  expect(ttsPrepared.payload).toEqual({
    model: "Speech-2.8-HD",
    text: "你好，世界",
    voice_setting: { voice_id: "female-shaonv", speed: 1.2, vol: 1, pitch: 0 },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
    output_format: "hex",
  });
  expect(ttsPrepared.pricingInput).toMatchObject({
    voice: "female-shaonv",
    response_format: "mp3",
  });

  const decoded = await renderSpeech(
    provider,
    "Speech-2.8-HD",
    { model: "Speech-2.8-HD", input: "你好", response_format: "mp3" },
    { data: { audio: "49443303" }, extra_info: { usage_characters: 4 } },
  );
  expect(decoded?.contentType).toBe("audio/mpeg");
  expect(Array.from(decoded?.bytes ?? [])).toEqual([0x49, 0x44, 0x33, 0x03]);
  expect(
    await renderSpeech(
      provider,
      "Speech-2.8-HD",
      { text: "native" },
      { data: { audio: "49443303" } },
    ),
  ).toBeNull();

  const videoPrepared = prepareProviderPayload({
    resolved: provider,
    merged: mergeOverridesForResolved(provider, "MiniMax-H3"),
    operation: "videos",
    upstreamProtocol: null,
    upstreamModel: "MiniMax-H3",
    clientBody: {
      model: "MiniMax-H3",
      prompt: "A golden retriever running on a beach",
      size: "1280x720",
      seconds: "4",
    },
    isStream: false,
    projectPricingInput: true,
  });
  expect(videoPrepared.payload).toEqual({
    model: "MiniMax-H3",
    content: [{ type: "text", text: "A golden retriever running on a beach" }],
    duration: 4,
    ratio: "16:9",
    resolution: "768P",
  });
  expect(videoPrepared.pricingInput).toMatchObject({ aspect_ratio: "16:9" });

  const imagePrepared = prepareProviderPayload({
    resolved: provider,
    merged: mergeOverridesForResolved(provider, "MiniMax-H3-Image"),
    operation: "images",
    upstreamProtocol: null,
    upstreamModel: "MiniMax-H3-Image",
    clientBody: {
      model: "MiniMax-H3-Image",
      prompt: "orange cat",
      size: "1280x720",
    },
    isStream: false,
  });
  expect(imagePrepared.payload).toMatchObject({ aspect_ratio: "16:9" });

  expect(
    countImageArtifacts(["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]),
  ).toBe(2);

  const nullVoicePrepared = prepareProviderPayload({
    resolved: provider,
    merged,
    operation: "speech",
    upstreamProtocol: null,
    upstreamModel: "Speech-2.8-HD",
    clientBody: {
      model: "Speech-2.8-HD",
      input: "hello",
      voice: "alloy",
      voice_setting: null,
    },
    isStream: false,
  });
  expect(nullVoicePrepared.payload.voice_setting).toEqual({
    voice_id: "male-qn-qingse",
    speed: 1,
    vol: 1,
    pitch: 0,
  });

  const nonStringPrompt = prepareProviderPayload({
    resolved: provider,
    merged: mergeOverridesForResolved(provider, "MiniMax-H3"),
    operation: "videos",
    upstreamProtocol: null,
    upstreamModel: "MiniMax-H3",
    clientBody: {
      model: "MiniMax-H3",
      prompt: 123,
    },
    isStream: false,
  });
  expect(nonStringPrompt.payload.prompt).toBe(123);
  expect(nonStringPrompt.payload.content).toBeUndefined();

  const imageToVideo = prepareProviderPayload({
    resolved: provider,
    merged: mergeOverridesForResolved(provider, "MiniMax-H3"),
    operation: "videos",
    upstreamProtocol: null,
    upstreamModel: "MiniMax-H3",
    clientBody: {
      model: "MiniMax-H3",
      prompt: "animate this",
      input_reference: "https://cdn.example.com/frame.png",
    },
    isStream: false,
  });
  expect(imageToVideo.payload.content).toEqual([
    { type: "text", text: "animate this" },
    { type: "image_url", image_url: { url: "https://cdn.example.com/frame.png" } },
  ]);
  expect(imageToVideo.payload.ratio).toBeUndefined();

  const nullTargetsSpeech = prepareProviderPayload({
    resolved: provider,
    merged,
    operation: "speech",
    upstreamProtocol: null,
    upstreamModel: "Speech-2.8-HD",
    clientBody: {
      model: "Speech-2.8-HD",
      input: "preserve me",
      text: null,
    },
    isStream: false,
  });
  expect(nullTargetsSpeech.payload.text).toBe("preserve me");
  expect(nullTargetsSpeech.payload.input).toBeUndefined();

  const nullTargetsVideo = prepareProviderPayload({
    resolved: provider,
    merged: mergeOverridesForResolved(provider, "MiniMax-H3"),
    operation: "videos",
    upstreamProtocol: null,
    upstreamModel: "MiniMax-H3",
    clientBody: {
      model: "MiniMax-H3",
      prompt: "a dog",
      content: null,
      ratio: null,
    },
    isStream: false,
  });
  expect(nullTargetsVideo.payload.content).toEqual([{ type: "text", text: "a dog" }]);
  expect(nullTargetsVideo.payload.ratio).toBe("16:9");

  const nullTargetImage = prepareProviderPayload({
    resolved: provider,
    merged: mergeOverridesForResolved(provider, "MiniMax-H3-Image"),
    operation: "images",
    upstreamProtocol: null,
    upstreamModel: "MiniMax-H3-Image",
    clientBody: {
      model: "MiniMax-H3-Image",
      prompt: "cat",
      size: "1280x720",
      aspect_ratio: null,
    },
    isStream: false,
  });
  expect(nullTargetImage.payload.aspect_ratio).toBe("16:9");
});

test("declarative messages_compat, error_diagnostics.ok_values, and binary_response work generically for any custom provider", async () => {
  const customProvider: DeclarativeProvider = {
    source: "db_pinned",
    plugin_id: "00000000-0000-0000-0000-000000000002",
    name: "acme-custom",
    version: "1.0.0",
    kind: "DECLARATIVE",
    config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      reasoning_field: "thoughts",
      messages_compat: {
        envelope_field: "acme_client_packages",
        effort_values: ["medium", "high"],
        prefix_reasoning_history: true,
      },
      error_diagnostics: {
        code_path: "meta.ret_code",
        ok_values: [200, "OK"],
      },
      binary_response: {
        operation: "speech",
        when_request_present: ["input"],
        data_path: "result.audio_b64",
        encoding: "base64",
        request_format_path: "response_format",
        default_format: "wav",
        formats: { wav: "audio/wav" },
      },
      endpoints: {
        chat: { path: "/v1/chat/completions" },
        speech: { path: "/v1/speech" },
      },
    },
  };
  const merged = mergeOverridesForResolved(customProvider, "acme-model");
  const prepared = prepareProviderPayload({
    resolved: customProvider,
    merged,
    operation: "messages",
    upstreamProtocol: "chat",
    upstreamModel: "acme-model",
    clientBody: {
      model: "acme-model",
      max_tokens: 64,
      acme_client_packages: { version: 1, packages: [{ name: "acme-cli" }] },
      thinking: { type: "enabled" },
      output_config: { effort: "medium" },
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Step one" },
            { type: "text", text: "Done" },
          ],
        },
        { role: "user", content: "Next" },
      ],
    },
    isStream: false,
  });
  expect(prepared.droppedFields).toEqual(["acme_client_packages"]);
  expect(prepared.payload.reasoning_effort).toBe("medium");
  expect((prepared.payload.messages as Record<string, unknown>[])[1]).toMatchObject({
    role: "assistant",
    thoughts: "Step one",
  });

  expect(
    evaluateErrorRules(200, { meta: { ret_code: 42901 } }, [
      { path: "meta.ret_code", not_equals: 200, retry_kind: "rate_limit" },
    ]),
  ).toEqual({ code: 42901, retry_kind: "rate_limit", rule_index: 0 });
  expect(
    providerTaskQueryError({ status: "Processing", meta: { ret_code: 200 } }, "error_code", {
      code_path: "meta.ret_code",
      ok_values: [200, "OK"],
    }),
  ).toBeUndefined();
  expect(
    providerTaskQueryError({ status: "Processing", meta: { ret_code: 5003 } }, "error_code", {
      code_path: "meta.ret_code",
      ok_values: [200, "OK"],
    }),
  ).toEqual({ code: "5003" });
  expect(
    observeProviderResponse(
      "chat",
      { meta: { ret_code: 5003 } },
      undefined,
      merged.error_diagnostics,
    ),
  ).toMatchObject({
    upstream_business_code: "5003",
    provider_error: { code: "5003", source: "body" },
  });

  const decoded = await renderSpeech(
    customProvider,
    "acme-model",
    { input: "hi" },
    { result: { audio_b64: Buffer.from("RIFF").toString("base64") } },
  );
  expect(decoded?.contentType).toBe("audio/wav");
  expect(Buffer.from(decoded!.bytes).toString("utf8")).toBe("RIFF");
});

test("symptom: MiniMax async video status=cancelled hangs indefinitely in PROCESSING", () => {
  const res = interpretAsyncTaskPoll(
    { task: { status: "cancelled" }, base_resp: { status_code: 1000 } },
    {
      query_path: "/v2/query/video_generation/${task_id}",
      status_path: "task.status",
      error_code_path: "base_resp.status_code",
      refundable_system_error_codes: [1000],
    },
  );
  expect(res).toEqual({ status: "FAILED", evidence: "system_error", code: "1000" });
});

function parsedProviderConfig(value: unknown) {
  return completeDeclarativeProviderConfigSchema.parse(value) as DeclarativeProviderConfig;
}

test("registered and builtin MiniMax success codes must never match an error rule", () => {
  for (const provider of [minimaxOpenai, getBuiltinProvider("minimax")!]) {
    const config = parsedProviderConfig(provider.provider_config);
    const accepted = config.error_diagnostics?.ok_values;
    expect(accepted).toContain(0);
    for (const code of [...accepted!, null]) {
      expect(
        evaluateErrorRules(200, { base_resp: { status_code: code } }, config.error_rules ?? []),
        String(code),
      ).toBeNull();
    }
    expect(
      evaluateErrorRules(200, { base_resp: { status_code: 1002 } }, config.error_rules ?? [])
        ?.retry_kind,
    ).toBe("rate_limit");
  }
});

test("registered video defaults select a landscape ratio only without image input", () => {
  const resolved: DeclarativeProvider = {
    source: "db_pinned",
    plugin_id: "minimax-test",
    name: minimaxOpenai.name,
    version: minimaxOpenai.version,
    kind: "DECLARATIVE",
    config: parsedProviderConfig(minimaxOpenai.provider_config),
  };
  const binding = compileProviderBinding(resolved, {
    baseUrl: "https://provider.example",
    upstreamModel: "video-1",
    channelAdapterConfig: undefined,
    routeAdapterOverrides: undefined,
    requestPolicy: undefined,
  });
  for (const request of [
    {},
    { prompt: "sunset" },
    { prompt: "animate", input_reference: "https://img.example/a.png" },
  ]) {
    const { payload } = prepareProviderPayload({
      resolved,
      merged: binding.overrides,
      operation: "videos",
      upstreamProtocol: null,
      upstreamModel: "video-1",
      clientBody: { model: "video-1", ...request },
      isStream: false,
    });
    expect(payload.ratio).toBe(request.input_reference ? undefined : "16:9");
  }
});
