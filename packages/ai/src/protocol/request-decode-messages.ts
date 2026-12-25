import { object, text } from "../values/errors.ts";
import { numberLiteral } from "./json.ts";
import { isValidToolResultImageUrl } from "./request-openai-content.ts";
import {
  messageEnvelopeFields,
  type DecodeRequestOptions,
  type NormalRequest,
  type Part,
  type ToolResultBlock,
} from "./request-policy.ts";
import {
  anthropicTextHistoryMetadata,
  validateTextHistoryMetadata,
} from "./request-text-history.ts";
import { jsonArguments, type RequestDecodeContext } from "./request-decode-chat.ts";

export function decodeAnthropicThinking(
  body: Record<string, unknown>,
  result: NormalRequest,
  options: DecodeRequestOptions,
  ctx: Pick<RequestDecodeContext, "mode" | "recordDrop" | "unsupported" | "onlyKeys">,
): void {
  const { mode, recordDrop, unsupported, onlyKeys } = ctx;
  if (body.output_config !== undefined && body.output_config !== null) {
    const outputConfig = object(body.output_config);
    if (outputConfig.effort !== undefined && outputConfig.effort !== null) {
      if (typeof outputConfig.effort !== "string" || outputConfig.effort.trim().length === 0) {
        unsupported("output_config.effort");
      }
      result.reasoningEffort = outputConfig.effort as string;
      result.reasoningEffortField = "output_config.effort";
    }
  }
  if (body.thinking === undefined || body.thinking === null) return;
  const thinking = object(body.thinking);
  if (thinking.type === "disabled") {
    onlyKeys(thinking, ["type"], "thinking");
    if (result.reasoningEffort !== undefined && result.reasoningEffort !== "none") {
      unsupported("thinking");
    }
    result.reasoningEffort = "none";
    result.reasoningEffortField = "thinking";
  } else if (thinking.type === "adaptive" || thinking.type === "enabled") {
    onlyKeys(
      thinking,
      thinking.type === "enabled" ? ["type", "budget_tokens", "display"] : ["type", "display"],
      "thinking",
    );
    if (result.reasoningEffort === "none") {
      unsupported("thinking");
    }
    const display = thinking.display;
    if (display === "summarized" || display === "omitted") {
      result.thinkingDisplay = display;
    } else if (display !== undefined && display !== null) {
      unsupported("thinking.display");
    }
    const budget = thinking.budget_tokens;
    if (thinking.type === "enabled") {
      if (
        options.thinkingWithEffort &&
        budget === undefined &&
        display === undefined &&
        result.reasoningEffort !== undefined
      ) {
        if (options.thinkingWithEffort.prefixReasoningHistory) result.prefixReasoningHistory = true;
      } else {
        if (
          typeof budget !== "number" ||
          !Number.isSafeInteger(budget) ||
          budget <= 0 ||
          numberLiteral(thinking, "budget_tokens") !== undefined
        ) {
          unsupported("thinking.budget_tokens");
        }
        if (mode !== "compat") unsupported("thinking.budget_tokens");
        recordDrop("thinking.budget_tokens");
      }
    } else if (budget !== undefined) {
      unsupported("thinking.budget_tokens");
    }
    if (thinking.type === "adaptive") {
      result.adaptiveThinking = true;
    } else if (result.reasoningEffort === undefined) {
      const numericBudget = budget as number;
      result.reasoningEffort =
        numericBudget <= 2048 ? "low" : numericBudget <= 8192 ? "medium" : "high";
      result.reasoningEffortField = "thinking";
    }
  } else {
    unsupported("thinking");
  }
}

export function decodeAnthropicMessages(
  body: Record<string, unknown>,
  ctx: RequestDecodeContext,
): void {
  const { mode, recordDrop, unsupported, list, onlyKeys, onlyMessageKeys, imageFromData, add } =
    ctx;
  const decodeAnthropicImage = (
    rawSource: unknown,
  ): Extract<ToolResultBlock, { type: "image" }> => {
    const sourceObj = object(rawSource);
    onlyKeys(sourceObj, ["type", "data", "media_type", "url"], "image.source");
    if (sourceObj.type === "base64") {
      return imageFromData(sourceObj.data, sourceObj.media_type);
    }
    if (sourceObj.type === "url") {
      const url = typeof sourceObj.url === "string" ? sourceObj.url : "";
      if (!url) return unsupported("image source");
      return { type: "image", url, mime: "image/jpeg" };
    }
    return unsupported("image source");
  };
  const anthropicTextFields = [
    "type",
    "text",
    "cache_control",
    ...(mode === "compat" ? anthropicTextHistoryMetadata : []),
  ];
  const readAnthropicText = (part: Record<string, unknown>): string => {
    onlyKeys(part, anthropicTextFields, "content");
    validateTextHistoryMetadata(
      part,
      anthropicTextHistoryMetadata,
      "content",
      mode,
      recordDrop,
      unsupported,
    );
    return text(part.text);
  };
  const anthropicParts = (content: unknown): Part[] => {
    if (typeof content === "string") return [{ type: "text", text: content }];
    const parts: Part[] = [];
    for (const entry of list(content)) {
      const part = object(entry);
      if (part.cache_control !== undefined) {
        if (mode === "compat") recordDrop("content.cache_control");
        else unsupported("cache_control");
      }
      const fields: Record<string, string[]> = {
        thinking: ["type", "thinking", "signature"],
        redacted_thinking: ["type", "data"],
        image: ["type", "source", "cache_control"],
        tool_use: ["type", "id", "name", "input", "cache_control"],
        tool_result: ["type", "tool_use_id", "is_error", "content", "cache_control"],
      };
      if (part.type !== "text") onlyKeys(part, fields[text(part.type)] ?? ["type"], "content");
      switch (part.type) {
        case "text":
          parts.push({ type: "text", text: readAnthropicText(part) });
          break;
        case "thinking":
          parts.push({
            type: "reasoning",
            text: text(part.thinking),
            ...(typeof part.signature === "string" ? { signature: part.signature } : {}),
          });
          break;
        case "redacted_thinking":
          if (mode === "compat") recordDrop("content.redacted_thinking");
          else unsupported("content type redacted_thinking");
          break;
        case "image":
          parts.push(decodeAnthropicImage(part.source));
          break;
        case "tool_use":
          parts.push({
            type: "call",
            id: text(part.id),
            name: text(part.name),
            arguments: jsonArguments(part.input),
          });
          break;
        case "tool_result": {
          if (part.is_error !== undefined && typeof part.is_error !== "boolean") {
            unsupported("error or structured tool result");
          }
          if (part.is_error === true) {
            if (mode === "compat") recordDrop("tool_result.is_error");
            else unsupported("error or structured tool result");
          }
          let resultContent = "";
          let resultBlocks: ToolResultBlock[] | undefined;
          if (typeof part.content === "string") {
            resultContent = part.content;
          } else if (part.content === undefined) {
            resultContent = "";
          } else if (Array.isArray(part.content)) {
            const parsedBlocks: ToolResultBlock[] = [];
            let hasImage = false;
            for (const subEntry of part.content) {
              const sub = object(subEntry);
              if (sub.cache_control !== undefined) {
                if (mode === "compat") recordDrop("content.cache_control");
                else unsupported("cache_control");
              }
              if (sub.type === "text" && typeof sub.text === "string") {
                parsedBlocks.push({ type: "text", text: readAnthropicText(sub) });
              } else if (sub.type === "image") {
                onlyKeys(sub, ["type", "source", "cache_control"], "content");
                const img = decodeAnthropicImage(sub.source);
                if (!isValidToolResultImageUrl(img.url)) unsupported("tool result image source");
                hasImage = true;
                parsedBlocks.push(img);
              } else {
                unsupported("error or structured tool result");
              }
            }
            if (hasImage) resultBlocks = parsedBlocks;
            else
              resultContent = parsedBlocks
                .map((block) => (block.type === "text" ? block.text : ""))
                .join("\n");
          } else {
            unsupported("error or structured tool result");
          }
          parts.push({
            type: "result",
            id: text(part.tool_use_id),
            name: "",
            ...(resultBlocks ? { blocks: resultBlocks } : { content: resultContent }),
          });
          break;
        }
        default:
          unsupported(`content type ${text(part.type)}`);
      }
    }
    return parts;
  };
  if (body.system) add("system", anthropicParts(body.system));
  for (const raw of list(body.messages)) {
    const message = object(raw);
    onlyMessageKeys(message, messageEnvelopeFields("messages", message)!, "message");
    add(message.role, anthropicParts(message.content));
  }
}
