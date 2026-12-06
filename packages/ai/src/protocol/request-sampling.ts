import type { Protocol } from "../values/vocabulary.ts";
import { numberLiteral, setExactProperty, trackExactChild } from "./json.ts";
import type { ConversionMode, NormalRequest } from "./request-policy.ts";

const decimalFields = [
  { normal: "temperature", gemini: "temperature", other: "temperature" },
  { normal: "topP", gemini: "topP", other: "top_p" },
] as const;

export function decodeSamplingParameters(
  config: Record<string, unknown>,
  request: NormalRequest,
  unsupported: (field: string) => never,
  list: (value: unknown) => unknown[],
): void {
  for (const { normal, gemini, other } of decimalFields) {
    const key = config[gemini] !== undefined && config[gemini] !== null ? gemini : other;
    const value = config[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) unsupported(other);
    request[normal] = value;
    const literal = numberLiteral(config, key);
    if (literal !== undefined) setExactProperty(request, normal, literal);
  }
  const topKKey = config.topK === undefined || config.topK === null ? "top_k" : "topK";
  const topK = config[topKKey];
  if (topK !== undefined && topK !== null) {
    if (
      typeof topK !== "number" ||
      !Number.isSafeInteger(topK) ||
      topK <= 0 ||
      numberLiteral(config, topKKey) !== undefined
    ) {
      unsupported("top_k");
    }
    request.topK = topK;
  }
  const stop = config.stopSequences ?? config.stop_sequences ?? config.stop;
  if (stop !== undefined && stop !== null) {
    request.stop =
      typeof stop === "string"
        ? [stop]
        : list(stop).map((value) => {
            if (typeof value !== "string") return unsupported("stop");
            return value;
          });
  }
}

export function encodeSamplingParameters(
  request: NormalRequest,
  target: Protocol,
  body: Record<string, unknown>,
  config: Record<string, unknown>,
  mode: ConversionMode,
  recordDrop: (field: string) => void,
  unsupported: (field: string) => never,
): void {
  for (const { normal, gemini, other } of decimalFields) {
    const value = request[normal];
    if (value === undefined) continue;
    const key = target === "gemini" ? gemini : other;
    config[key] = value;
    const literal = numberLiteral(request, normal);
    if (literal !== undefined) setExactProperty(config, key, literal);
  }
  if (target === "gemini") trackExactChild(body, config);
  if (request.topK !== undefined) {
    if (target === "gemini") config.topK = request.topK;
    else if (target === "messages") config.top_k = request.topK;
    else if (mode === "compat") recordDrop("top_k");
    else unsupported("top_k");
  }
  if (request.stop === undefined) return;
  if (target === "gemini") config.stopSequences = request.stop;
  else if (target === "messages") config.stop_sequences = request.stop;
  else if (target === "chat") config.stop = request.stop;
  else if (request.stop.length > 0) {
    if (mode === "compat") recordDrop("stop");
    else unsupported("stop");
  }
}
