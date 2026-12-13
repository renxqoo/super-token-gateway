import { ModelError } from "../values/errors.ts";
import type { Usage } from "../values/vocabulary.ts";
import { agree, quantity } from "./usage-quantities.ts";
import { hasExactLiterals, numberLiteral, normalizedProviderNumber } from "./json.ts";

export function seconds(
  source: Record<string, unknown>,
  key: string,
  exact: boolean,
): string | undefined {
  const raw = source[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" && typeof raw !== "string")
    throw new ModelError(
      502,
      "invalid_upstream_usage",
      "Duration must be an exact nonnegative quantity",
    );
  return decimalDuration((exact ? numberLiteral(source, key) : undefined) ?? String(raw));
}

function decimalDuration(literal: string): string {
  const value = normalizedProviderNumber(literal);
  if (value.negative || value.exponent < -18 || value.digits.length + value.exponent > 38)
    throw new ModelError(502, "invalid_upstream_usage", "Duration exceeds precision budget");
  if (value.exponent >= 0) return value.digits + "0".repeat(value.exponent);
  const digits = value.digits.padStart(1 - value.exponent, "0");
  return `${digits.slice(0, value.exponent)}.${digits.slice(value.exponent)}`;
}

function readDuration(
  source: Record<string, unknown>,
  secondsKey: "audio_seconds" | "video_seconds",
  millisecondsKey: "audio_ms" | "video_ms",
  allowBareSeconds: boolean,
) {
  const exact = hasExactLiterals(source);
  const hasBare = allowBareSeconds && source.type === "duration" && source.seconds !== undefined;
  if (source[secondsKey] === undefined && source[millisecondsKey] === undefined && !hasBare) {
    return undefined;
  }
  const reported = seconds(source, secondsKey, exact);
  const alias = hasBare ? seconds(source, "seconds", exact) : undefined;
  const milliseconds = quantity(source, millisecondsKey, exact);
  const fromMilliseconds =
    milliseconds === undefined ? undefined : decimalDuration(`${milliseconds}e-3`);
  const duration = reported ?? alias ?? fromMilliseconds;
  if (duration === undefined) return undefined;
  if (
    (alias !== undefined && alias !== duration) ||
    (fromMilliseconds !== undefined && fromMilliseconds !== duration)
  )
    throw new ModelError(502, "usage_alias_conflict", "Provider duration usage aliases disagree");

  return duration;
}

export function measureDuration(
  usage: Usage,
  source: Record<string, unknown>,
  secondsKey: "audio_seconds" | "video_seconds",
  millisecondsKey: "audio_ms" | "video_ms",
  allowBareSeconds: boolean,
  envelope?: Record<string, unknown>,
): boolean {
  const duration = agree(
    readDuration(source, secondsKey, millisecondsKey, allowBareSeconds),
    envelope && readDuration(envelope, secondsKey, millisecondsKey, allowBareSeconds),
  );
  if (duration === undefined) return false;
  usage[secondsKey] = duration;
  const scaled = normalizedProviderNumber(`${duration}e3`);
  if (scaled.exponent >= 0 && scaled.digits.length + scaled.exponent <= 38)
    usage[millisecondsKey] = scaled.digits + "0".repeat(scaled.exponent);
  else delete usage[millisecondsKey];
  return true;
}
