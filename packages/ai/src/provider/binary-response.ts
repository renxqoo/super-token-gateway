import { ModelError, isPlainObject } from "../values/errors.ts";
import { isAudioResponse, type Operation } from "../values/vocabulary.ts";
import type { BinaryResponseConfig } from "./config.ts";
import { getAtPath, setAtPath } from "./declarative.ts";
import { assertSafeFieldPath } from "./guards.ts";

function pathsOverlap(a?: string, b?: string): boolean {
  return !!a && !!b && (a === b || a.startsWith(b + ".") || b.startsWith(a + "."));
}

export function isCompatibleBinaryResponse(config: BinaryResponseConfig): boolean {
  return (
    !pathsOverlap(config.upstream_format_path, config.upstream_encoding_path) &&
    !pathsOverlap(config.data_path, config.reported_format_path) &&
    Object.values(config.formats).every((mime) => isAudioResponse(config.operation, mime))
  );
}

function matchesRequestCondition(
  payload: Record<string, unknown>,
  config: BinaryResponseConfig,
): boolean {
  for (const path of config.when_request_present ?? []) {
    const value = getAtPath(payload, assertSafeFieldPath(path));
    if (value === undefined || value === null) return false;
  }
  for (const path of config.when_request_strings ?? []) {
    const value = getAtPath(payload, assertSafeFieldPath(path));
    if (typeof value !== "string") return false;
  }
  for (const path of config.when_request_absent ?? []) {
    const value = getAtPath(payload, assertSafeFieldPath(path));
    if (value !== undefined && value !== null) return false;
  }
  return true;
}

function resolveRequestedFormat(
  payload: Record<string, unknown>,
  config: BinaryResponseConfig,
): string {
  const raw = config.request_format_path
    ? getAtPath(payload, assertSafeFieldPath(config.request_format_path))
    : undefined;
  const format =
    raw === undefined
      ? config.default_format.trim().toLowerCase()
      : typeof raw === "string"
        ? raw.trim().toLowerCase()
        : "";
  if (!format || !Object.hasOwn(config.formats, format)) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Provider does not support this binary response format",
    );
  }
  return format;
}

function decodeEncodedBytes(raw: string, encoding: "hex" | "base64"): Uint8Array | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (encoding === "hex") {
    if (trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(trimmed)) return null;
    return Buffer.from(trimmed, "hex");
  }
  if (trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  const bytes = Buffer.from(trimmed, "base64");
  return bytes.byteLength > 0 ? bytes : null;
}

function matchesNormalizedSetting(existing: unknown, expected: string): boolean {
  return typeof existing === "string" && existing.trim().toLowerCase() === expected;
}

function setBinarySetting(
  payload: Record<string, unknown>,
  path: string,
  expected: string,
  setting: "format" | "encoding",
) {
  const parts = assertSafeFieldPath(path);
  let parent = payload;
  for (const [index, part] of parts.entries()) {
    if (!Object.hasOwn(parent, part)) break;
    const value = parent[part];
    if (index === parts.length - 1 && matchesNormalizedSetting(value, expected)) break;
    if (index === parts.length - 1 || !isPlainObject(value))
      throw new ModelError(
        422,
        "unsupported_capability",
        setting === "format"
          ? "Provider response format settings conflict with the requested format"
          : "Provider response encoding settings conflict with the required encoding",
      );
    parent = value;
  }
  setAtPath(payload, parts, expected);
}

export function prepareProviderBinaryRequest(
  config: BinaryResponseConfig,
  operation: Operation,
  clientBody: Record<string, unknown>,
  payload: Record<string, unknown> = clientBody,
): void {
  if (operation !== config.operation) return;
  if (!matchesRequestCondition(clientBody, config)) return;
  const format = resolveRequestedFormat(clientBody, config);
  if (config.upstream_format_path)
    setBinarySetting(payload, config.upstream_format_path, format, "format");
  if (config.upstream_encoding_path)
    setBinarySetting(payload, config.upstream_encoding_path, config.encoding, "encoding");
}

export function decodeProviderBinaryResponse(
  config: BinaryResponseConfig | undefined,
  operation: Operation,
  clientBody: Record<string, unknown>,
  responseJson: Record<string, unknown>,
): { bytes: Uint8Array; contentType: string } | null {
  if (!config || operation !== config.operation) return null;
  if (!matchesRequestCondition(clientBody, config)) return null;
  const format = resolveRequestedFormat(clientBody, config);
  const raw = getAtPath(responseJson, assertSafeFieldPath(config.data_path));
  const bytes = typeof raw === "string" ? decodeEncodedBytes(raw, config.encoding) : null;
  const reportedFormat = config.reported_format_path
    ? getAtPath(responseJson, assertSafeFieldPath(config.reported_format_path))
    : undefined;
  const mismatchedFormat =
    reportedFormat !== undefined &&
    reportedFormat !== null &&
    !matchesNormalizedSetting(reportedFormat, format);
  if (!bytes || mismatchedFormat) {
    throw new ModelError(
      502,
      "invalid_upstream",
      "Upstream returned invalid or mismatched binary response",
    );
  }
  return { bytes, contentType: config.formats[format]! };
}
