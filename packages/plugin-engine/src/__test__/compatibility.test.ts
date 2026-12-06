import { expect, test } from "bun:test";
import { getBuiltinProvider, resolveProviderPlugin } from "../index.ts";
import {
  adaptMinimaxMediaRequest,
  adaptMinimaxSpeechResponse,
  backfillMissingReasoningOnToolTurns,
  countImageArtifacts,
  interpretAsyncTaskPoll,
  mergeAdapterOverrides,
  prepareProviderPayload,
  stripCustomToolType,
} from "@gateway/ai";

test("symptom: mid-session switch from MiniMax to DeepSeek fails with 400 when assistant tool turn omits reasoning_content", () => {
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

test("MiniMax media adapters translate OpenAI TTS, Video, and Image payloads and hex speech audio", () => {
  const ttsPayload: Record<string, unknown> = {
    model: "Speech-2.8-HD",
    input: "你好，世界",
    voice: "nova",
    response_format: "mp3",
    speed: 1.2,
  };
  adaptMinimaxMediaRequest("speech", ttsPayload);
  expect(ttsPayload).toEqual({
    model: "Speech-2.8-HD",
    text: "你好，世界",
    voice_setting: { voice_id: "female-shaonv", speed: 1.2, vol: 1, pitch: 0 },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
    output_format: "hex",
  });

  const decoded = adaptMinimaxSpeechResponse(
    { model: "Speech-2.8-HD", input: "你好", response_format: "mp3" },
    { data: { audio: "49443303" }, extra_info: { usage_characters: 4 } },
  );
  expect(decoded?.contentType).toBe("audio/mpeg");
  expect(Array.from(decoded?.bytes ?? [])).toEqual([0x49, 0x44, 0x33, 0x03]);
  expect(
    adaptMinimaxSpeechResponse({ text: "native" }, { data: { audio: "49443303" } }),
  ).toBeNull();

  const videoPayload: Record<string, unknown> = {
    model: "MiniMax-H3",
    prompt: "A golden retriever running on a beach",
    size: "1280x720",
    seconds: "4",
  };
  adaptMinimaxMediaRequest("videos", videoPayload);
  expect(videoPayload).toEqual({
    model: "MiniMax-H3",
    content: [{ type: "text", text: "A golden retriever running on a beach" }],
    duration: 4,
    ratio: "16:9",
    resolution: "768P",
  });

  expect(
    countImageArtifacts(["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]),
  ).toBe(2);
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
  expect(getBuiltinProvider("deepseek")?.version).toBe("1.3.0");
});
