import { ModelError, object, optionalObject, text } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { numberLiteral, stringifyExact } from "./json.ts";
import { decodeSamplingParameters } from "./request-sampling.ts";
import { decodeOutputFormat } from "./request-output-format.ts";
import { isUrlCitation } from "./response-citations.ts";
import {
  decodeGeminiMessages,
  decodeGeminiThinking,
  decodeGeminiTools,
  extractGeminiGenerationConfig,
  extractGeminiToolChoice,
} from "./request-gemini.ts";
import {
  type DecodeRequestOptions,
  type NormalRequest,
  type ConversionMode,
  type Part,
  type ToolResultBlock,
  COMPAT_DROP_TOP_LEVEL,
  DSH_PLUGIN_PACKAGES_FIELD,
  requestFields,
  type Message,
} from "./request-policy.ts";
export type {
  ConversionMode,
  DecodeRequestOptions,
  EncodeRequestOptions,
  ThinkingDisplay,
  Part,
  Message,
  Tool,
  NormalRequest,
} from "./request-policy.ts";
export { encodeRequest } from "./request-encode.ts";

const jsonArguments = (value: unknown): string =>
  typeof value === "string" ? value : stringifyExact(value ?? {});

function isDshPluginInventory(value: unknown): boolean {
  const { version, packages, ...extra } = optionalObject(value);
  return (
    version === 1 &&
    Object.keys(extra).length === 0 &&
    Array.isArray(packages) &&
    packages.every((value) => {
      const { name, version, ...extra } = optionalObject(value);
      return (
        typeof name === "string" &&
        name.trim().length > 0 &&
        (version === undefined || (typeof version === "string" && version.trim().length > 0)) &&
        Object.keys(extra).length === 0
      );
    })
  );
}

export function decodeRequest(
  body: Record<string, unknown>,
  source: Protocol,
  options: DecodeRequestOptions = {},
): NormalRequest {
  const mode: ConversionMode = options.mode ?? "strict";
  const deepSeekMessages =
    source === "messages" &&
    options.deepSeekMessages &&
    isDshPluginInventory(body[DSH_PLUGIN_PACKAGES_FIELD]);
  let dropped: Set<string> | undefined;
  const recordDrop = (field: string) => {
    if (!dropped?.has(field)) {
      (dropped ??= new Set()).add(field);
      options.onFieldDropped?.(field);
    }
  };
  const unsupported = (field: string): never => {
    options.onFieldRejected?.(field);
    throw new ModelError(
      422,
      "conversion_loss",
      `Cross-protocol conversion cannot preserve ${field}`,
    );
  };
  const list = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) return unsupported("non-array content");
    return value;
  };
  const onlyKeys = (value: Record<string, unknown>, allowed: readonly string[], path: string) => {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) unsupported(`${path}.${key}`);
    }
  };
  const imageMime = (mime: unknown): string => {
    if (typeof mime !== "string" || !/^image\/(?:png|jpeg|gif|webp)$/.test(mime))
      return unsupported("image media type");
    return mime;
  };
  const imageFromData = (
    data: unknown,
    mime: unknown,
  ): Extract<ToolResultBlock, { type: "image" }> => {
    if (typeof data !== "string" || typeof mime !== "string") return unsupported("image source");
    return { type: "image", url: `data:${imageMime(mime)};base64,${data}`, mime };
  };
  const openaiParts = (content: unknown, preserveImageDetail = false): ToolResultBlock[] => {
    if (content === null || content === undefined) return [];
    if (typeof content === "string") return [{ type: "text", text: content }];
    return list(content).map((entry): ToolResultBlock => {
      const part = object(entry);
      const allowedKeys = ["type", "text", "image_url", "detail"];
      if (
        source === "responses" &&
        part.type === "output_text" &&
        Array.isArray(part.annotations) &&
        part.annotations.length === 0
      ) {
        allowedKeys.push("annotations");
      }
      onlyKeys(part, allowedKeys, "content");
      if (["text", "input_text", "output_text"].includes(text(part.type)))
        return { type: "text", text: text(part.text) };
      if (["image_url", "input_image"].includes(text(part.type))) {
        const image = optionalObject(part.image_url);
        onlyKeys(image, ["url", "detail"], "image_url");
        const url = text(image.url ?? part.image_url);
        const detail = image.detail || part.detail;
        const explicitDetail = detail === "low" || detail === "high";
        if (
          !url ||
          (image.detail && part.detail && image.detail !== part.detail) ||
          (detail && detail !== "auto" && !(preserveImageDetail && explicitDetail))
        )
          return unsupported("image detail/source");
        return {
          type: "image",
          url,
          mime: /^data:([^;]+)/.exec(url)?.[1] ?? "image/jpeg",
          ...(explicitDetail ? { detail } : {}),
        };
      }
      return unsupported(`content type ${text(part.type)}`);
    });
  };
  const openaiMessageParts = (content: unknown, role: unknown): Part[] => {
    if (role !== "assistant" || !Array.isArray(content)) return openaiParts(content);
    const result: Part[] = [];
    for (const entry of content) {
      const part = object(entry);
      if (part.type === "refusal") {
        onlyKeys(part, ["type", "refusal"], "content");
        if (typeof part.refusal !== "string") return unsupported("content.refusal");
        result.push({ type: "refusal", text: part.refusal });
      } else if (source === "responses" && part.type === "output_text") {
        onlyKeys(part, ["type", "text", "annotations", "logprobs"], "content");
        if (
          part.annotations !== undefined &&
          (!Array.isArray(part.annotations) || !part.annotations.every(isUrlCitation))
        )
          return unsupported("content.annotations");
        if (part.logprobs !== undefined && !Array.isArray(part.logprobs))
          return unsupported("content.logprobs");
        result.push({ type: "text", text: text(part.text) });
      } else {
        result.push(...openaiParts([part]));
      }
    }
    return result;
  };
  const isValidToolResultImageUrl = (url: string): boolean =>
    /^https?:\/\/[^\s/]+(?:[/?#][^\s]*)?$/i.test(url) ||
    /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url);
  const toolResultContent = (output: unknown) => {
    if (!Array.isArray(output)) return { content: output };
    const blocks = openaiParts(output, true);
    if (blocks.some((part) => part.type === "image")) {
      for (const part of blocks) {
        if (part.type === "image" && !isValidToolResultImageUrl(part.url))
          unsupported("tool result image source");
      }
      return { blocks };
    }
    return { content: blocks.map((part) => (part.type === "text" ? part.text : "")).join("\n") };
  };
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
        text: ["type", "text", "cache_control"],
        thinking: ["type", "thinking", "signature"],
        redacted_thinking: ["type", "data"],
        image: ["type", "source", "cache_control"],
        tool_use: ["type", "id", "name", "input", "cache_control"],
        tool_result: ["type", "tool_use_id", "is_error", "content", "cache_control"],
      };
      onlyKeys(part, fields[text(part.type)] ?? ["type"], "content");
      switch (part.type) {
        case "text":
          parts.push({ type: "text", text: text(part.text) });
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
        case "image": {
          parts.push(decodeAnthropicImage(part.source));
          break;
        }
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
                onlyKeys(sub, ["type", "text", "cache_control"], "content");
                parsedBlocks.push({ type: "text", text: sub.text });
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

  for (const key of Object.keys(body)) {
    if (requestFields[source].has(key)) continue;
    if (deepSeekMessages && key === DSH_PLUGIN_PACKAGES_FIELD) {
      recordDrop(key);
      continue;
    }
    if (mode === "compat" && COMPAT_DROP_TOP_LEVEL[source].has(key)) {
      recordDrop(key);
      continue;
    }
    unsupported(key);
  }
  if (body.output_config)
    onlyKeys(object(body.output_config), ["format", "effort"], "output_config");
  if (body.text) onlyKeys(object(body.text), ["format"], "text");
  if (body.stream_options)
    onlyKeys(object(body.stream_options), ["include_usage"], "stream_options");
  if (body.n !== undefined && body.n !== null && body.n !== 1) unsupported("n > 1");
  if (body.store !== undefined && body.store !== null) {
    if (body.store === true) unsupported("stored response continuation");
    if (body.store !== false) unsupported("store");
  }

  const result: NormalRequest = { messages: [], tools: [], stream: body.stream === true };
  if (body.prompt_cache_key !== undefined) {
    if (typeof body.prompt_cache_key !== "string" && body.prompt_cache_key !== null)
      unsupported("prompt_cache_key");
    result.promptCacheKey = body.prompt_cache_key as string | null;
  }
  if (body.parallel_tool_calls !== undefined && body.parallel_tool_calls !== null) {
    if (typeof body.parallel_tool_calls !== "boolean") unsupported("parallel_tool_calls");
    result.parallelToolCalls = body.parallel_tool_calls as boolean;
  }
  if (source === "chat" && body.reasoning_effort !== undefined && body.reasoning_effort !== null) {
    if (typeof body.reasoning_effort !== "string" || body.reasoning_effort.trim().length === 0) {
      unsupported("reasoning_effort");
    }
    result.reasoningEffort = body.reasoning_effort as string;
    result.reasoningEffortField = "reasoning_effort";
  }
  if (source === "responses" && body.reasoning !== undefined && body.reasoning !== null) {
    if (typeof body.reasoning !== "object" || Array.isArray(body.reasoning)) {
      unsupported("reasoning");
    }
    const reasoning = body.reasoning as Record<string, unknown>;
    if (reasoning.summary !== undefined && reasoning.summary !== null) {
      if (mode === "compat") {
        if (typeof reasoning.summary !== "string") unsupported("reasoning.summary");
        recordDrop("reasoning.summary");
      } else {
        unsupported("reasoning.summary");
      }
    }
    onlyKeys(reasoning, ["effort", "summary"], "reasoning");
    if (reasoning.effort !== undefined && reasoning.effort !== null) {
      if (typeof reasoning.effort !== "string" || reasoning.effort.trim().length === 0) {
        unsupported("reasoning.effort");
      }
      result.reasoningEffort = reasoning.effort as string;
      result.reasoningEffortField = "reasoning_effort";
    }
  }
  if (source === "messages" && body.output_config !== undefined && body.output_config !== null) {
    const outputConfig = object(body.output_config);
    if (outputConfig.effort !== undefined && outputConfig.effort !== null) {
      if (typeof outputConfig.effort !== "string" || outputConfig.effort.trim().length === 0) {
        unsupported("output_config.effort");
      }
      result.reasoningEffort = outputConfig.effort as string;
      result.reasoningEffortField = "output_config.effort";
    }
  }
  if (source === "messages" && body.thinking !== undefined && body.thinking !== null) {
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
        const effort = result.reasoningEffort;
        if (
          deepSeekMessages &&
          budget === undefined &&
          display === undefined &&
          (effort === "low" || effort === "high" || effort === "max")
        ) {
          result.deepSeekReasoningHistory = true;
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

  const calls = new Map<string, string>();
  const add = (role: unknown, parts: Part[], coalesceMode?: "assistant" | "tool_results") => {
    if (!["user", "assistant", "system", "developer", "model", "tool"].includes(text(role)))
      unsupported("message role");
    const normalized = (
      role === "model" ? "assistant" : role === "tool" ? "user" : role
    ) as Message["role"];
    for (const part of parts) {
      if (part.type === "call") calls.set(part.id, part.name);
      if (part.type === "result" && !part.name && part.id) {
        part.name = calls.get(part.id) ?? "";
      }
    }
    const last = result.messages.at(-1);
    if (
      coalesceMode === "assistant" &&
      last &&
      last.role === "assistant" &&
      normalized === "assistant"
    ) {
      last.parts.push(...parts);
      return;
    }
    if (
      coalesceMode === "tool_results" &&
      last &&
      last.role === "user" &&
      normalized === "user" &&
      last.parts.length > 0 &&
      last.parts.every((p) => p.type === "result") &&
      parts.every((p) => p.type === "result")
    ) {
      last.parts.push(...parts);
      return;
    }
    result.messages.push({ role: normalized, parts });
  };

  if (source === "chat") {
    for (const entry of list(body.messages)) {
      const message = object(entry);
      const keys = ["role", "content", "tool_calls", "tool_call_id", "name", "reasoning_content"];
      if (message.role === "assistant") keys.push("refusal", "annotations");
      onlyKeys(message, keys, "message");
      if (
        message.annotations !== undefined &&
        (!Array.isArray(message.annotations) ||
          message.annotations.some((raw) => {
            const annotation = optionalObject(raw);
            return !isUrlCitation({
              ...optionalObject(annotation.url_citation),
              type: annotation.type,
            });
          }))
      )
        unsupported("message.annotations");
      if (message.name && message.role !== "tool") unsupported("message.name");
      const parts: Part[] = [];
      const reasoningRaw = message.reasoning_content;
      if (reasoningRaw !== undefined && reasoningRaw !== null) {
        if (typeof reasoningRaw !== "string") unsupported("message.reasoning_content");
        if ((reasoningRaw as string).length > 0) {
          parts.push({ type: "reasoning", text: reasoningRaw as string });
        }
      }
      if (message.role === "tool") {
        parts.push({
          type: "result",
          id: text(message.tool_call_id),
          name: calls.get(text(message.tool_call_id)) ?? text(message.name),
          ...toolResultContent(message.content ?? ""),
        });
      } else {
        parts.push(...openaiMessageParts(message.content, message.role));
        const refusal = message.refusal;
        if (refusal !== undefined && refusal !== null) {
          if (typeof refusal !== "string") unsupported("message.refusal");
          else if (refusal) parts.push({ type: "refusal", text: refusal });
        }
      }
      if (message.tool_calls)
        for (const raw of list(message.tool_calls)) {
          const call = object(raw);
          const fn = object(call.function);
          onlyKeys(call, ["id", "type", "function"], "tool_call");
          onlyKeys(fn, ["name", "arguments"], "tool_call.function");
          if (call.type !== "function") unsupported("non-function tool");
          parts.push({
            type: "call",
            id: text(call.id),
            name: text(fn.name),
            arguments: jsonArguments(fn.arguments),
          });
        }
      add(message.role, parts, message.role === "tool" ? "tool_results" : undefined);
    }
  } else if (source === "responses") {
    if (body.instructions) add("system", [{ type: "text", text: text(body.instructions) }]);
    if (typeof body.input === "string") add("user", [{ type: "text", text: body.input }]);
    else
      for (const raw of list(body.input)) {
        const item = object(raw);
        onlyKeys(
          item,
          item.type === "function_call"
            ? ["type", "id", "call_id", "name", "arguments", "status"]
            : item.type === "function_call_output"
              ? ["type", "id", "call_id", "output", "status"]
              : item.type === "reasoning"
                ? ["type", "id", "summary", "content", "status", "encrypted_content"]
                : item.role === "assistant"
                  ? ["type", "id", "role", "content", "status", "phase"]
                  : ["type", "id", "role", "content", "status"],
          "input",
        );
        if (item.type === "function_call")
          add(
            "assistant",
            [
              {
                type: "call",
                id: text(item.call_id),
                name: text(item.name),
                arguments: jsonArguments(item.arguments),
              },
            ],
            "assistant",
          );
        else if (item.type === "function_call_output") {
          const id = text(item.call_id);
          if (!id.trim()) unsupported("tool result without call ID");
          if (item.output === undefined) unsupported("function_call_output.output");
          const content = toolResultContent(item.output);
          add(
            "user",
            [
              {
                type: "result",
                id,
                name: calls.get(id) ?? "",
                ...content,
              },
            ],
            "tool_results",
          );
        } else if (item.type === "reasoning") {
          const texts: string[] = [];
          for (const segments of [item.summary, item.content]) {
            if (!Array.isArray(segments)) continue;
            for (const entry of segments) {
              const segment = optionalObject(entry);
              if (typeof segment.text === "string" && segment.text.length > 0)
                texts.push(segment.text);
            }
            if (texts.length > 0) break;
          }
          if (texts.length > 0) {
            add("assistant", [{ type: "reasoning", text: texts.join("") }], "assistant");
          }
        } else if (!item.type || item.type === "message") {
          const phase = item.phase;
          if (
            phase !== undefined &&
            phase !== null &&
            phase !== "commentary" &&
            phase !== "final_answer"
          )
            unsupported("input.phase");
          add(
            item.role,
            openaiMessageParts(item.content, item.role),
            item.role === "assistant" ? "assistant" : undefined,
          );
        } else unsupported(`input type ${text(item.type)}`);
      }
  } else if (source === "messages") {
    if (body.system) add("system", anthropicParts(body.system));
    for (const raw of list(body.messages)) {
      const message = object(raw);
      onlyKeys(message, ["role", "content"], "message");
      add(message.role, anthropicParts(message.content));
    }
  } else {
    decodeGeminiMessages(body, {
      mode,
      recordDrop,
      unsupported,
      list,
      onlyKeys,
      imageMime,
      imageFromData,
      add,
    });
  }

  const config =
    source === "gemini" ? extractGeminiGenerationConfig(body, mode, recordDrop, unsupported) : body;
  if (source === "gemini") {
    const thinking = decodeGeminiThinking(config, unsupported, onlyKeys);
    if (thinking !== undefined) {
      result.geminiThinking = thinking;
      if (thinking.includeThoughts === false) result.thinkingDisplay = "omitted";
    }
  }
  if (
    source === "chat" &&
    config.max_tokens !== undefined &&
    config.max_tokens !== null &&
    config.max_completion_tokens !== undefined &&
    config.max_completion_tokens !== null
  ) {
    unsupported("conflicting output token limits");
  }
  const max =
    config.maxOutputTokens ??
    config.max_completion_tokens ??
    config.max_tokens ??
    config.max_output_tokens;
  if (max !== undefined && max !== null) {
    if (!Number.isSafeInteger(max) || Number(max) <= 0) unsupported("output token limit");
    result.maxTokens = Number(max);
  }
  decodeSamplingParameters(config, result, unsupported, list);
  if (body.tools) {
    if (source === "gemini") {
      result.tools.push(...decodeGeminiTools(body.tools, { list, onlyKeys, unsupported }));
    } else {
      for (const value of list(body.tools)) {
        const tool = object(value);
        const fn = source === "chat" ? object(tool.function) : tool;
        if (source === "chat") onlyKeys(tool, ["type", "function"], "tool");
        if (source === "messages" && fn.cache_control !== undefined) {
          if (mode === "compat") recordDrop("tools.cache_control");
          else unsupported("tool.cache_control");
        }
        onlyKeys(
          fn,
          [
            "type",
            "name",
            "description",
            "parameters",
            "input_schema",
            "strict",
            ...(source === "messages" ? ["eager_input_streaming"] : []),
            ...(source === "messages" && mode === "compat" ? ["cache_control"] : []),
          ],
          "tool",
        );
        if ((source === "chat" || source === "responses") && tool.type !== "function")
          unsupported("hosted tools");
        if (source === "messages" && tool.type !== undefined && tool.type !== "custom")
          unsupported("versioned tool");
        const eager = fn.eager_input_streaming;
        if (eager !== undefined && typeof eager !== "boolean")
          unsupported("tool.eager_input_streaming");
        const strict = fn.strict ?? (source === "chat" ? false : undefined);
        if (strict !== undefined && typeof strict !== "boolean") unsupported("tool.strict");
        if (strict === true && source === "messages") unsupported("strict tool validation");
        const schema = fn.parameters ?? fn.input_schema;
        if (
          strict === true &&
          schema !== undefined &&
          schema !== null &&
          (typeof schema !== "object" || Array.isArray(schema))
        )
          unsupported("tool.parameters");
        result.tools.push({
          name: text(fn.name),
          description: text(fn.description),
          schema:
            strict === true && (schema === undefined || schema === null)
              ? { type: "object", properties: {}, required: [], additionalProperties: false }
              : optionalObject(schema),
          ...(typeof strict === "boolean" ? { strict } : {}),
          ...(typeof eager === "boolean" ? { eagerInputStreaming: eager } : {}),
        });
      }
    }
  }
  const choice =
    source === "gemini" ? extractGeminiToolChoice(body, onlyKeys, unsupported) : body.tool_choice;
  if (typeof choice === "string") {
    if (!["auto", "none", "required"].includes(choice)) unsupported("tool_choice");
    result.toolChoice = choice as "auto" | "none" | "required";
  } else if (choice !== undefined && choice !== null) {
    if (typeof choice !== "object" || Array.isArray(choice) || !Object.keys(choice).length)
      unsupported("tool_choice");
    const c = object(choice);
    onlyKeys(
      c,
      [
        "type",
        "mode",
        "name",
        "function",
        "allowedFunctionNames",
        "allowed_function_names",
        "disable_parallel_tool_use",
      ],
      "tool_choice",
    );
    if (c.function) onlyKeys(object(c.function), ["name"], "tool_choice.function");
    if (c.disable_parallel_tool_use !== undefined) {
      if (typeof c.disable_parallel_tool_use !== "boolean")
        unsupported("disable_parallel_tool_use");
      result.parallelToolCalls = !(c.disable_parallel_tool_use as boolean);
    }
    if (c.type !== undefined && c.mode !== undefined) unsupported("tool_choice");
    const hasFn = c.function !== undefined && c.function !== null;
    const name = text(c.name ?? optionalObject(c.function).name);
    if (c.type === "none" || c.mode === "NONE") {
      if (name || hasFn) unsupported("tool_choice");
      result.toolChoice = "none";
    } else if (c.type === "auto" || c.mode === "AUTO") {
      if (name || hasFn) unsupported("tool_choice");
      result.toolChoice = "auto";
    } else if (c.type === "any" || c.mode === "ANY") {
      if (name || hasFn) unsupported("tool_choice");
      result.toolChoice = "required";
    } else if (c.type === "function" || c.type === "tool") {
      if (!name) unsupported("tool_choice");
      result.toolChoice = { name };
    } else {
      unsupported("tool_choice");
    }
    if (
      c.allowedFunctionNames !== undefined &&
      c.allowedFunctionNames !== null &&
      c.allowed_function_names !== undefined &&
      c.allowed_function_names !== null
    ) {
      unsupported("allowedFunctionNames");
    }
    const allowedNames = c.allowedFunctionNames ?? c.allowed_function_names;
    if (source === "gemini" && allowedNames !== undefined && allowedNames !== null) {
      const names = list(allowedNames);
      if (
        c.mode !== "ANY" ||
        !names.length ||
        names.some(
          (name) => typeof name !== "string" || !result.tools.some((tool) => tool.name === name),
        )
      )
        unsupported("allowedFunctionNames");
      result.tools = result.tools.filter((tool) => names.includes(tool.name));
      if (names.length === 1) result.toolChoice = { name: String(names[0]) };
    }
  }
  const outputFormat = decodeOutputFormat(body, source, config, unsupported, onlyKeys);
  if (outputFormat) result.outputFormat = outputFormat;
  if (dropped) result.droppedFields = [...dropped];
  return result;
}
