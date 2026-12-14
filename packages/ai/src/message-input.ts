import { numberLiteral } from "./protocol/json.ts";
import {
  isKnownRequestParameter,
  isMessageExtension,
  messageEnvelopeFields,
} from "./protocol/request-policy.ts";
import type { Protocol } from "./values/vocabulary.ts";
import { isPlainObject } from "./values/errors.ts";

const resourceField =
  /(?:^|_)(?:context|file|memory|prompt|conversation|session|container|attachment|document|image|video|audio|media|asset|resource|thread|store|response|item|cache|cached_content|source|data|reference)s?$/;
const referenceSuffix = /_(?:uuid|id|ref|key|handle|path)s?$/;
const linkField = /(?:^|_)(?:url|uri|href|ref)s?$/;
const tokenCounter = /(?:Tokens|_tokens)$/;
const tokenDetails = /(?:TokensDetails|_tokens_details)$/;

function isCount(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    numberLiteral(record, key) === undefined
  );
}

function isTokenDetail(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.keys(value).every((key) => tokenCounter.test(key) && isCount(value, key))
  );
}

function isHistoricalUsage(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  for (const key in value) {
    if ((key === "requests" || tokenCounter.test(key)) && isCount(value, key)) continue;
    const detail = value[key];
    if (
      tokenDetails.test(key) &&
      (Array.isArray(detail) ? detail.every(isTokenDetail) : isTokenDetail(detail))
    )
      continue;
    return false;
  }
  return true;
}

function isInlineExtension(message: Record<string, unknown>, field: string): boolean {
  const value = message[field];
  if (field === "reasoning")
    return (
      message.role === "assistant" &&
      typeof value === "string" &&
      value === message.reasoning_content
    );
  if (field === "model") return typeof value === "string";
  if (field === "usage" || field.endsWith("Usage") || field.endsWith("_usage"))
    return message.role === "assistant" && isHistoricalUsage(value);
  if (typeof value !== "string" && typeof value !== "boolean" && !isCount(message, field))
    return false;
  const normalized = field
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[./-]/g, "_")
    .toLowerCase();
  return (
    isMessageExtension(normalized, []) &&
    !isKnownRequestParameter(field) &&
    !isKnownRequestParameter(normalized) &&
    !linkField.test(normalized) &&
    !resourceField.test(normalized.replace(referenceSuffix, ""))
  );
}

export function hasInlineMessageFields(
  protocol: Protocol,
  message: Record<string, unknown>,
): boolean {
  const envelope = messageEnvelopeFields(protocol, message);
  if (!envelope) return false;
  for (const key in message) {
    if (envelope.includes(key)) {
      if (key === "annotations" || key === "logprobs" || key === "refusal" || key === "phase")
        return false;
      continue;
    }
    if (protocol === "chat" && key === "function_call") continue;
    if (key !== "reasoning" && !isMessageExtension(key, envelope)) return false;
    if (!isInlineExtension(message, key)) return false;
  }
  return true;
}
