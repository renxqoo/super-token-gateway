import { isPlainObject, ModelError } from "../values/errors.ts";
import type { Operation } from "../values/vocabulary.ts";
import { numberLiteral } from "./json.ts";

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasNonEmptyStringOrArray(value: unknown): boolean {
  return (
    (typeof value === "string" && value.length > 0) || (Array.isArray(value) && value.length > 0)
  );
}

function hasValidResponsesInput(value: unknown): boolean {
  return hasNonEmptyStringOrArray(value);
}

function hasValidResponsesPrompt(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return false;
}

export function validateProtocolRequest(operation: Operation, body: Record<string, unknown>): void {
  switch (operation) {
    case "chat":
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        throw new ModelError(400, "invalid_request", "messages must be a non-empty array");
      }
      return;
    case "responses":
      if (!hasValidResponsesPrompt(body.prompt) && !hasValidResponsesInput(body.input)) {
        throw new ModelError(400, "invalid_request", "input is required and must not be empty");
      }
      return;
    case "messages":
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        throw new ModelError(400, "invalid_request", "messages must be a non-empty array");
      }
      if (body.max_tokens === undefined || body.max_tokens === null) {
        throw new ModelError(400, "invalid_request", "Missing required field: max_tokens");
      }
      if (
        typeof body.max_tokens !== "number" ||
        !Number.isSafeInteger(body.max_tokens) ||
        body.max_tokens <= 0 ||
        numberLiteral(body, "max_tokens") !== undefined
      ) {
        throw new ModelError(400, "invalid_request", "max_tokens must be a positive integer");
      }
      return;
    case "gemini":
      if (!Array.isArray(body.contents) || body.contents.length === 0) {
        throw new ModelError(400, "invalid_request", "contents must be a non-empty array");
      }
      return;
    case "completions":
      if (!hasNonEmptyStringOrArray(body.prompt)) {
        throw new ModelError(
          400,
          "invalid_request",
          "prompt is required and must be a non-empty string or array",
        );
      }
      return;
    case "embeddings":
    case "moderations":
      if (!hasNonEmptyStringOrArray(body.input)) {
        throw new ModelError(
          400,
          "invalid_request",
          "input is required and must be a non-empty string or array",
        );
      }
      return;
    case "images":
    case "videos":
    case "music":
      if (!hasNonEmptyString(body.prompt)) {
        throw new ModelError(
          400,
          "invalid_request",
          "prompt is required and must be a non-empty string",
        );
      }
      return;
    case "speech":
      if (!hasNonEmptyString(body.input)) {
        throw new ModelError(
          400,
          "invalid_request",
          "input is required and must be a non-empty string",
        );
      }
      return;
    case "rerank":
      if (!hasNonEmptyString(body.query)) {
        throw new ModelError(
          400,
          "invalid_request",
          "query is required and must be a non-empty string",
        );
      }
      if (!Array.isArray(body.documents) || body.documents.length === 0) {
        throw new ModelError(400, "invalid_request", "documents must be a non-empty array");
      }
      return;
    default:
      return;
  }
}
