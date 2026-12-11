import { ModelError, optionalObject } from "../values/errors.ts";
import type { Operation, Protocol } from "../values/vocabulary.ts";

const MINIMAX_VOICE_MAP: Record<string, string> = {
  alloy: "male-qn-qingse",
  echo: "male-qn-jingying",
  fable: "female-yujie",
  onyx: "male-qn-badao",
  nova: "female-shaonv",
  shimmer: "female-tianmei",
  ash: "male-qn-qingse",
  coral: "female-shaonv",
  sage: "female-yujie",
};

const MINIMAX_AUDIO_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  pcm: "audio/pcm",
};

function minimaxSpeechFormat(value: unknown): string {
  const format =
    value === undefined ? "mp3" : typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!Object.hasOwn(MINIMAX_AUDIO_MIME, format))
    throw new ModelError(
      422,
      "unsupported_capability",
      "MiniMax does not support this speech response format",
    );
  return format;
}

const MINIMAX_SIZE_TO_RATIO: Record<string, string> = {
  "1280x720": "16:9",
  "1920x1080": "16:9",
  "1792x1024": "16:9",
  "720x1280": "9:16",
  "1080x1920": "9:16",
  "1024x1792": "9:16",
  "1024x1024": "1:1",
  "512x512": "1:1",
  "1024x768": "4:3",
  "768x1024": "3:4",
  "1680x720": "21:9",
};

export function backfillMissingReasoningOnToolTurns(
  payload: Record<string, unknown>,
  upstreamProtocol: Protocol | null,
  reasoningField = "reasoning_content",
): void {
  if (!Array.isArray(payload.messages)) return;
  if (optionalObject(payload.thinking).type === "disabled") return;
  if (payload.reasoning_effort === "none") return;

  if (upstreamProtocol === "chat") {
    const field = !reasoningField.includes(".") ? reasoningField : "reasoning_content";
    let changed = false;
    const next = payload.messages.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
      const msg = raw as Record<string, unknown>;
      if (
        msg.role === "assistant" &&
        Array.isArray(msg.tool_calls) &&
        msg.tool_calls.length > 0 &&
        typeof msg[field] !== "string"
      ) {
        changed = true;
        return { ...msg, [field]: "" };
      }
      return raw;
    });
    if (changed) payload.messages = next;
    return;
  }

  if (upstreamProtocol === "messages") {
    let changed = false;
    const next = payload.messages.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
      const msg = raw as Record<string, unknown>;
      if (msg.role !== "assistant" || !Array.isArray(msg.content)) return raw;
      const hasToolUse = msg.content.some(
        (block) =>
          block &&
          typeof block === "object" &&
          (block as Record<string, unknown>).type === "tool_use",
      );
      if (!hasToolUse) return raw;
      const hasThinking = msg.content.some((block) => {
        if (!block || typeof block !== "object") return false;
        const t = (block as Record<string, unknown>).type;
        return t === "thinking" || t === "redacted_thinking";
      });
      if (hasThinking) return raw;
      changed = true;
      return {
        ...msg,
        content: [{ type: "thinking", thinking: "" }, ...msg.content],
      };
    });
    if (changed) payload.messages = next;
  }
}

export function stripCustomToolType(
  payload: Record<string, unknown>,
  upstreamProtocol: Protocol | null,
): void {
  if (upstreamProtocol !== "messages" || !Array.isArray(payload.tools)) return;
  let changed = false;
  const next = payload.tools.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const tool = raw as Record<string, unknown>;
    if (tool.type === "custom") {
      changed = true;
      const copy = { ...tool };
      delete copy.type;
      return copy;
    }
    return raw;
  });
  if (changed) payload.tools = next;
}

export function adaptMinimaxMediaRequest(
  operation: Operation,
  payload: Record<string, unknown>,
): void {
  if (operation === "speech") {
    if (typeof payload.input === "string" && payload.text === undefined) {
      const rawVoice = typeof payload.voice === "string" ? payload.voice.trim() : "alloy";
      const voiceId = Object.hasOwn(MINIMAX_VOICE_MAP, rawVoice.toLowerCase())
        ? MINIMAX_VOICE_MAP[rawVoice.toLowerCase()]
        : rawVoice || "male-qn-qingse";
      const rawSpeed =
        typeof payload.speed === "number" && Number.isFinite(payload.speed)
          ? Math.min(2, Math.max(0.5, payload.speed))
          : 1;
      const format = minimaxSpeechFormat(payload.response_format);
      const audio = optionalObject(payload.audio_setting);
      if (
        (audio.format !== undefined && audio.format !== format) ||
        (payload.output_format !== undefined && payload.output_format !== "hex")
      ) {
        throw new ModelError(
          422,
          "unsupported_capability",
          "MiniMax speech settings conflict with the requested audio format",
        );
      }
      payload.text = payload.input;
      if (!payload.voice_setting) {
        payload.voice_setting = {
          voice_id: voiceId,
          speed: rawSpeed,
          vol: 1,
          pitch: 0,
        };
      }
      payload.audio_setting = { sample_rate: 32000, bitrate: 128000, channel: 1, ...audio, format };
      payload.output_format = "hex";
      delete payload.input;
      delete payload.voice;
      delete payload.response_format;
      delete payload.speed;
      delete payload.instructions;
    }
    return;
  }

  if (operation === "videos") {
    if (typeof payload.prompt === "string" && !Array.isArray(payload.content)) {
      const content: Record<string, unknown>[] = [{ type: "text", text: payload.prompt }];
      if (typeof payload.input_reference === "string" && payload.input_reference.trim()) {
        content.push({
          type: "image_url",
          image_url: { url: payload.input_reference.trim() },
        });
      }
      payload.content = content;
      delete payload.prompt;
      delete payload.input_reference;
    }
    if (payload.duration === undefined && payload.seconds !== undefined) {
      const parsed =
        typeof payload.seconds === "number" ? payload.seconds : Number(payload.seconds);
      if (Number.isFinite(parsed) && parsed > 0) {
        payload.duration = Math.round(parsed);
      }
      delete payload.seconds;
    }
    if (payload.ratio === undefined) {
      const size = typeof payload.size === "string" ? payload.size.trim().toLowerCase() : "";
      const mapped = MINIMAX_SIZE_TO_RATIO[size];
      if (mapped) {
        payload.ratio = mapped;
      } else {
        const hasMediaFrame =
          Array.isArray(payload.content) &&
          payload.content.some(
            (item) =>
              item && typeof item === "object" && (item as Record<string, unknown>).type !== "text",
          );
        if (!hasMediaFrame) payload.ratio = "16:9";
      }
    }
    if (payload.size !== undefined) delete payload.size;
    if (payload.resolution === undefined) payload.resolution = "768P";
    return;
  }

  if (operation === "images") {
    if (typeof payload.size === "string" && payload.aspect_ratio === undefined) {
      const mapped = MINIMAX_SIZE_TO_RATIO[payload.size.trim().toLowerCase()];
      if (mapped) payload.aspect_ratio = mapped;
    }
  }
}

export function projectMinimaxMediaPricing(
  operation: Operation,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (operation === "speech")
    return {
      ...payload,
      voice: optionalObject(payload.voice_setting).voice_id,
      response_format: optionalObject(payload.audio_setting).format,
    };
  if (operation === "videos")
    return { ...payload, aspect_ratio: payload.ratio ?? payload.aspect_ratio };
  return payload;
}

export function adaptMinimaxSpeechResponse(
  clientBody: Record<string, unknown>,
  responseJson: Record<string, unknown>,
): { bytes: Uint8Array; contentType: string } | null {
  if (typeof clientBody.input !== "string" || clientBody.text !== undefined) return null;
  const data = optionalObject(responseJson.data);
  const hex = typeof data.audio === "string" ? data.audio.trim() : "";
  const format = minimaxSpeechFormat(clientBody.response_format);
  const reportedFormat = optionalObject(responseJson.extra_info).audio_format;
  if (
    !hex ||
    hex.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(hex) ||
    (typeof reportedFormat === "string" && reportedFormat.toLowerCase() !== format)
  ) {
    throw new ModelError(
      502,
      "invalid_upstream",
      "MiniMax returned invalid or mismatched speech audio",
    );
  }
  return { bytes: Buffer.from(hex, "hex"), contentType: MINIMAX_AUDIO_MIME[format]! };
}
