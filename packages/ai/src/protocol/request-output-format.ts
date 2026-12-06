import { optionalObject } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import type { NormalRequest } from "./request-policy.ts";
import { decodeGeminiOutputFormat } from "./request-gemini.ts";

export function decodeOutputFormat(
  body: Record<string, unknown>,
  source: Protocol,
  config: Record<string, unknown>,
  unsupported: (field: string) => never,
  onlyKeys: (value: Record<string, unknown>, allowed: readonly string[], path: string) => void,
): NormalRequest["outputFormat"] {
  if (source === "gemini") return decodeGeminiOutputFormat(config, unsupported, onlyKeys);
  const raw =
    source === "responses"
      ? optionalObject(body.text).format
      : source === "messages"
        ? optionalObject(body.output_config).format
        : body.response_format;
  if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw)))
    return unsupported("response_format");
  const format = optionalObject(raw);
  if (!Object.keys(format).length) return undefined;
  if (format.type !== "json_schema") {
    onlyKeys(format, ["type"], "format");
    if (format.type === "json_object") return { type: "json_object" };
    if (format.type === "text") return undefined;
    return unsupported("response_format");
  }
  onlyKeys(
    format,
    source === "chat"
      ? ["type", "json_schema"]
      : ["type", "name", "description", "schema", "strict"],
    "format",
  );
  if (
    source === "chat" &&
    (!format.json_schema ||
      typeof format.json_schema !== "object" ||
      Array.isArray(format.json_schema))
  )
    return unsupported("format.json_schema");
  const details = source === "chat" ? optionalObject(format.json_schema) : format;
  if (source === "chat")
    onlyKeys(details, ["name", "description", "schema", "strict"], "format.json_schema");
  const { schema, name, description, strict } = details;
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    return unsupported("format.schema");
  if (name !== null && name !== undefined && (typeof name !== "string" || !name))
    return unsupported("format.name");
  if (description !== null && description !== undefined && typeof description !== "string")
    return unsupported("format.description");
  if (strict !== null && strict !== undefined && typeof strict !== "boolean")
    return unsupported("format.strict");
  return {
    type: "json_schema",
    schema: schema as Record<string, unknown>,
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof description === "string" ? { description } : {}),
    ...(typeof strict === "boolean" ? { strict } : {}),
  };
}
