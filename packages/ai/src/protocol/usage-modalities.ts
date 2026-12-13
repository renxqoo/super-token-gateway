import { ModelError, optionalObject } from "../values/errors.ts";
import { agree, quantity } from "./usage-quantities.ts";
import type { Usage, UsageDialect } from "../values/vocabulary.ts";

export function geminiMediaKind(part: Record<string, unknown>) {
  const raw = part.inlineData ?? part.inline_data ?? part.fileData ?? part.file_data;
  if (raw === undefined) return undefined;
  const media = optionalObject(raw);
  const payload = media.data ?? media.fileUri ?? media.file_uri;
  if (typeof payload !== "string" || payload.length === 0) return undefined;
  const mime = media.mimeType ?? media.mime_type;
  if (typeof mime === "string") {
    if (mime.startsWith("audio/")) return "audio";
    if (mime.startsWith("image/")) return "image";
  }
  return "other";
}

export function hasMediaUsage(kind: "image" | "audio" | "other", usage?: Usage): boolean {
  if (kind === "image") return Number(usage?.image_output_tokens) > 0 || Number(usage?.images) > 0;
  if (kind === "audio")
    return (
      Number(usage?.audio_output_tokens) > 0 ||
      Number(usage?.audio_ms) > 0 ||
      Number(usage?.audio_seconds) > 0
    );
  return false;
}

const inputMedia = ["image_input_tokens", "audio_input_tokens", "video_input_tokens"] as const;
const outputMedia = ["image_output_tokens", "audio_output_tokens"] as const;
type InputMedia = (typeof inputMedia)[number];
type OutputMedia = (typeof outputMedia)[number];
export type NativeMedia = {
  input?: ReadonlySet<InputMedia>;
  output?: ReadonlySet<OutputMedia>;
  geminiPromptDetails?: ReadonlyMap<string, string>;
  transcriptionInputDetailTotal?: bigint;
  geminiCandidateDetails?: ReadonlyMap<string, string>;
};

function geminiModalityCounts(
  raw: Record<string, unknown>,
  field: string,
  total: string | undefined,
  previous: ReadonlyMap<string, string> | undefined,
) {
  const details = raw[field];
  if (details === undefined || details === null) return undefined;
  if (!Array.isArray(details) || details.length > 64)
    throw new ModelError(502, "invalid_upstream_usage", `Invalid ${field}`);
  const counts = new Map<string, string>();
  const accumulated = new Map(previous);
  for (const value of details) {
    const entry = optionalObject(value);
    const modality = entry.modality;
    if (typeof modality !== "string" || counts.has(modality))
      throw new ModelError(502, "invalid_upstream_usage", `Invalid modality in ${field}`);
    const tokens = quantity(entry, "tokenCount");
    if (tokens === undefined)
      throw new ModelError(502, "invalid_upstream_usage", `Missing token count in ${field}`);
    const prior = accumulated.get(modality);
    if (prior !== undefined && BigInt(tokens) < BigInt(prior))
      throw new ModelError(
        502,
        "usage_alias_conflict",
        "Gemini cumulative modality usage regressed",
      );
    counts.set(modality, tokens);
    accumulated.set(modality, tokens);
  }
  if (accumulated.size > 64)
    throw new ModelError(502, "invalid_upstream_usage", `Too many modalities in ${field}`);
  if (total !== undefined && modalityTotal(accumulated) > BigInt(total))
    throw new ModelError(502, "usage_alias_conflict", "Gemini modality usage exceeds its total");
  return { counts, accumulated };
}

function openAIModalityCount(
  raw: Record<string, unknown>,
  direction: "input" | "output",
  modality: string,
) {
  const field = `${modality}_tokens`;
  const fallback = direction === "input" ? "prompt_tokens_details" : "completion_tokens_details";
  const tokens = agree(
    quantity(optionalObject(raw[`${direction}_tokens_details`]), field),
    quantity(optionalObject(raw[fallback]), field),
  );
  return raw.type === "tokens" && direction === "input" && modality === "audio"
    ? agree(tokens, quantity(optionalObject(raw.input_token_details), field))
    : tokens;
}

export function readModalityUsage(
  raw: Record<string, unknown>,
  dialect: UsageDialect,
  prompt: string | undefined,
  candidates: string | undefined,
  previous: NativeMedia | undefined,
  envelope?: Record<string, unknown>,
): { usage: Usage; native: NativeMedia | undefined; geminiBreakdown: boolean } {
  const geminiInput =
    dialect === "gemini"
      ? geminiModalityCounts(raw, "promptTokensDetails", prompt, previous?.geminiPromptDetails)
      : undefined;
  const geminiOutput =
    dialect === "gemini"
      ? geminiModalityCounts(
          raw,
          "candidatesTokensDetails",
          candidates,
          previous?.geminiCandidateDetails,
        )
      : undefined;
  function transcriptionTextCount(source: Record<string, unknown>) {
    return dialect === "openai" && source.type === "tokens"
      ? quantity(optionalObject(source.input_token_details), "text_tokens")
      : undefined;
  }
  const transcriptionText = agree(
    transcriptionTextCount(raw),
    envelope && transcriptionTextCount(envelope),
  );
  function modalityCount(direction: "input" | "output", modality: string) {
    return agree(
      openAIModalityCount(raw, direction, modality),
      envelope && openAIModalityCount(envelope, direction, modality),
    );
  }
  function reported(dimension: InputMedia | OutputMedia) {
    return agree(quantity(raw, dimension), envelope && quantity(envelope, dimension));
  }
  const usage: Usage = {};
  let nativeInput: Set<InputMedia> | undefined;
  let nativeOutput: Set<OutputMedia> | undefined;
  for (const dimension of inputMedia) {
    const modality = dimension.split("_", 1)[0]!;
    const value =
      dialect === "openai" && modality !== "video"
        ? modalityCount("input", modality)
        : geminiInput?.counts.get(modality.toUpperCase());
    if (value !== undefined) (nativeInput ??= new Set(previous?.input)).add(dimension);
    const tokens = agree(reported(dimension), value);
    if (tokens !== undefined) usage[dimension] = tokens;
  }
  for (const dimension of outputMedia) {
    const modality = dimension.split("_", 1)[0]!;
    const value =
      dialect === "openai"
        ? modalityCount("output", modality)
        : geminiOutput?.counts.get(modality.toUpperCase());
    if (value !== undefined) (nativeOutput ??= new Set(previous?.output)).add(dimension);
    const tokens = agree(reported(dimension), value);
    if (tokens !== undefined) usage[dimension] = tokens;
  }
  return {
    usage,
    geminiBreakdown: geminiInput !== undefined || geminiOutput !== undefined,
    native:
      nativeInput || nativeOutput || geminiInput || geminiOutput || transcriptionText !== undefined
        ? {
            ...previous,
            ...(nativeInput && { input: nativeInput }),
            ...(nativeOutput && { output: nativeOutput }),
            ...(geminiInput && { geminiPromptDetails: geminiInput.accumulated }),
            ...(transcriptionText !== undefined && {
              transcriptionInputDetailTotal:
                BigInt(transcriptionText) + BigInt(usage.audio_input_tokens ?? "0"),
            }),
            ...(geminiOutput && { geminiCandidateDetails: geminiOutput.accumulated }),
          }
        : previous,
  };
}

function modalityTotal(counts: ReadonlyMap<string, string> | undefined): bigint {
  let total = 0n;
  if (counts) for (const tokens of counts.values()) total += BigInt(tokens);
  return total;
}

function mediaSum(usage: Usage, dimensions: ReadonlySet<InputMedia | OutputMedia>): bigint {
  let total = 0n;
  for (const dimension of dimensions) total += BigInt(usage[dimension] ?? "0");
  return total;
}

export function minimumOrdinaryMediaInput(
  usage: Usage,
  native: NativeMedia,
  writes: bigint,
): bigint {
  const input = max(
    native.geminiPromptDetails
      ? modalityTotal(native.geminiPromptDetails)
      : (native.transcriptionInputDetailTotal ?? 0n),
    native.input ? mediaSum(usage, native.input) : 0n,
  );
  const uncached = input - BigInt(usage.cached_input_tokens ?? "0") - writes;
  return uncached > 0n ? uncached : 0n;
}

function max(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

export function minimumMediaOutput(
  usage: Usage,
  native: NativeMedia | undefined,
  gemini: boolean,
): bigint {
  const reasoning = BigInt(usage.reasoning_tokens ?? "0");
  const media = native?.output ? mediaSum(usage, native.output) : 0n;
  return gemini
    ? max(media, modalityTotal(native?.geminiCandidateDetails)) + reasoning
    : max(media, reasoning);
}

export function modalityUsageConflicts(
  usage: Usage,
  native: NativeMedia | undefined,
  prompt: bigint | undefined,
  gemini: boolean,
): boolean {
  const output =
    usage.output_tokens === undefined
      ? undefined
      : BigInt(usage.output_tokens) - (gemini ? BigInt(usage.reasoning_tokens ?? "0") : 0n);
  return Boolean(
    (prompt !== undefined &&
      ((native?.geminiPromptDetails
        ? modalityTotal(native.geminiPromptDetails)
        : (native?.transcriptionInputDetailTotal ?? 0n)) > prompt ||
        (native?.input && mediaSum(usage, native.input) > prompt))) ||
    (output !== undefined &&
      (modalityTotal(native?.geminiCandidateDetails) > output ||
        (native?.output && mediaSum(usage, native.output) > output))),
  );
}
